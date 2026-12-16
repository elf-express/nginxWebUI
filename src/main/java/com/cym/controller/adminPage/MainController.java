package com.cym.controller.adminPage;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ModelAndView;
import org.noear.solon.core.handle.UploadedFile;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.ConfExt;
import com.cym.model.Http;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.service.ConfService;
import com.cym.service.SettingService;
import com.cym.service.UploadTicketService;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.bean.Sort.Direction;
import com.cym.utils.BaseController;
import com.cym.utils.ConfValueUtils;
import com.cym.utils.JarUtil;
import com.cym.utils.JsonResult;
import com.cym.utils.RawBlockRenderer;
import com.cym.utils.ToolUtils;
import com.cym.utils.UpdateUtils;
import com.github.odiszapc.nginxparser.NgxBlock;
import com.github.odiszapc.nginxparser.NgxConfig;
import com.github.odiszapc.nginxparser.NgxDumper;
import com.github.odiszapc.nginxparser.NgxParam;

import cn.hutool.http.HttpUtil;

@Mapping("")
@Controller
public class MainController extends BaseController {
	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	UpdateUtils updateUtils;
	@Inject
	SettingService settingService;
	@Inject
	ConfService confService;
	@Inject
	UploadTicketService uploadTicketService;

	private static final Logger LOG = LoggerFactory.getLogger(MainController.class);

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, String keywords) {
		modelAndView.view("/adminPage/index.html");
		return modelAndView;
	}

	@Mapping("doc.html")
	public void doc(Context context) {
		context.redirect("doc/api.html");
	}

	@Mapping("/adminPage/main/upload")
	public JsonResult upload(Context context, UploadedFile file) {
		try {
			// E-562 UT-1：<tmpDir>/<隨機 UUID>/<原檔名>，代號不可預測、同名重傳不共用路徑
			File temp = uploadTicketService.allocate(file.getName());
			file.transferTo(temp);

			String p = temp.getPath().replace("\\", "/");
			// E-546 D-S5：www/addOver 只接受這裡發出的路徑
			uploadTicketService.issue(p);
			return renderSuccess(p);
		} catch (IllegalStateException | IOException e) {
			logger.error(e.getMessage(), e);
		}

		return renderError();
	}

	@Mapping("/adminPage/main/autoUpdate")
	public JsonResult autoUpdate(String url) {
		File jar = JarUtil.getCurrentFile();
		String path = jar.getParent();
		LOG.info("download:" + path);
		HttpUtil.downloadFile(url, path);

		String fileName = url.split("/")[url.split("/").length - 1];
		updateUtils.run(path + File.separator + fileName);
		return renderSuccess();
	}

	@Mapping("/adminPage/main/preview")
	public JsonResult preview(String id, String type) {
		ConfExt confExt = new ConfExt();
		confExt.setFileList(new ArrayList<>());

		NgxBlock ngxBlock = null;
		Map<String, String> rawMaps = new LinkedHashMap<>();
		if (type.equals("server")) {
			Server server = sqlHelper.findById(id, Server.class);
			if (server == null) {
				return renderError(m.get("commonStr.errorInfo"));
			}
			if (!confService.listenValid(server)) {
				return renderError(m.get("serverStr.listenInvalid"));
			}
			try {
				ngxBlock = confService.bulidBlockServer(server, confExt);
			} catch (Exception e) {
				return renderError(m.get("commonStr.errorInfo"));
			}
		} else if (type.equals("upstream")) {
			Upstream upstream = sqlHelper.findById(id, Upstream.class);
			return renderSuccess(confService.previewUpstream(upstream));
		} else if (type.equals("http")) {
			List<Http> httpList = sqlHelper.findAll(new Sort("seq", Direction.ASC), Http.class);
			ngxBlock = new NgxBlock();
			ngxBlock.addValue("http");
			for (Http http : httpList) {
				if (http.getEnable() == null || !http.getEnable()) {
					continue;
				}

				NgxParam ngxParam = new NgxParam();
				if (http.isBlockMode()) {
					String rendered = RawBlockRenderer.render(http.getName(), http.getRawContent(), "http-map");
					String marker;
					boolean collision;
					do {
						marker = "__NWU_HTTP_MAP_" + UUID.randomUUID().toString().replace("-", "") + "__";
						collision = rendered.contains(marker) || rawMaps.containsKey(marker);
						for (String raw : rawMaps.values()) {
							collision |= raw.contains(marker);
						}
					} while (collision);
					rawMaps.put(marker, rendered);
					ngxParam.addValue(marker);
				} else {
					ngxParam.addValue(ConfValueUtils.buildParamLine(http.getName(), http.getValue()));
				}
				ngxBlock.addEntry(ngxParam);
			}

			confService.buildDenyAllow(ngxBlock, "http", confExt);
		} else if (type.equals("stream")) {
			return renderSuccess(confService.previewStream());
		}
		NgxConfig ngxConfig = new NgxConfig();
		ngxConfig.addEntry(ngxBlock);

		String conf = ToolUtils.formatConf(ToolUtils.handleConf(new NgxDumper(ngxConfig).dump()));
		for (Map.Entry<String, String> raw : rawMaps.entrySet()) {
			int at = conf.indexOf(raw.getKey() + ";");
			if (at < 0) {
				continue;
			}
			int lineStart = conf.lastIndexOf('\n', at) + 1;
			String indent = conf.substring(lineStart, at);
			String block = indent + raw.getValue().replace("\n", "\n" + indent);
			conf = conf.substring(0, lineStart) + block + conf.substring(at + raw.getKey().length() + 1);
		}

		return renderSuccess(conf);
	}

}
