package com.cym.controller.adminPage;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.service.BakService;
import com.cym.service.SettingService;
import com.cym.sqlhelper.bean.Page;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.NginxPathGuard;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.StrUtil;

@Controller
@Mapping("/adminPage/bak")
public class BakController extends BaseController {
	@Inject
	SettingService settingService;
	@Inject
	BakService bakService;

	@Mapping("pageData")
	public JsonResult pageData(Page page) {
		setPage(page);
		Page<Bak> result = bakService.getList(page);
		// 備份內容只由 content 端點提供。
		List<Map<String, Object>> records = new ArrayList<>();
		for (Bak bak : (List<Bak>) result.getRecords()) {
			Map<String, Object> record = new LinkedHashMap<>();
			record.put("id", bak.getId());
			record.put("time", bak.getTime());
			records.add(record);
		}
		Map<String, Object> data = new LinkedHashMap<>();
		data.put("records", records);
		data.put("count", result.getCount());
		data.put("curr", result.getCurr());
		data.put("limit", result.getLimit());
		return renderSuccess(data);
	}

	@Mapping("")
	public ModelAndView index( ModelAndView modelAndView, Page page) {
		setPage(page);
		page = bakService.getList(page);

		modelAndView.put("page", page);
		modelAndView.view("/adminPage/bak/index.html");
		return modelAndView;
	}

	@Mapping("getCompare")
	public JsonResult getCompare(String id) {
		Bak bak = sqlHelper.findById(id, Bak.class);

		Bak pre = bakService.getPre(id);
		if (pre == null) {
			return renderError("没有更早的备份文件");
		}

		Map map = new HashMap<>();
		map.put("bak", bak);
		map.put("pre", pre);

		return renderSuccess(map);
	}

	@Mapping("content")
	public JsonResult content(String id) {
		Bak bak = sqlHelper.findById(id, Bak.class);
		return renderSuccess(bak);
	}

	@Mapping("replace")
	public JsonResult replace(String id) {
		Bak bak = sqlHelper.findById(id, Bak.class);

		String nginxPath = settingService.get("nginxPath");

		if (StrUtil.isNotEmpty(nginxPath)) {
			nginxPath = NginxPathGuard.check(NginxPathGuard.Kind.CONF, nginxPath).orElse(null);
			if (nginxPath == null || FileUtil.isDirectory(nginxPath)) {
				return renderError(m.get("confStr.nginxPathInvalid"));
			}
			File pathFile = new File(nginxPath);
			List<BakSub> subList = bakService.getSubList(bak.getId());
			for (BakSub sub : subList) {
				if (!NginxPathGuard.isConfdChild(pathFile.getParent(), sub.getName())) {
					return renderError(m.get("confStr.subNameInvalid"));
				}
			}
			// 写入主文件
			FileUtil.writeString(bak.getContent(), pathFile, StandardCharsets.UTF_8);

			// 写入子文件
			String confd = pathFile.getParent() + File.separator + "conf.d" + File.separator;
			FileUtil.del(confd);
			FileUtil.mkdir(confd);

			for (BakSub bakSub : subList) {
				FileUtil.writeString(bakSub.getContent(), confd + bakSub.getName(), StandardCharsets.UTF_8);
			}
			return renderSuccess();
		} else {
			return renderError(m.get("bakStr.pathNotice"));
		}

	}

	
	@Mapping("del")
	public JsonResult del(String id) {
		bakService.del(id);
		return renderSuccess();
	}

	@Mapping("delAll")
	public JsonResult delAll() {
		bakService.delAll();

		return renderSuccess();
	}

}
