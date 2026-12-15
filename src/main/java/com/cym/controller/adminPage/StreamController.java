package com.cym.controller.adminPage;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.model.Stream;
import com.cym.service.ConfService;
import com.cym.service.SettingService;
import com.cym.service.StreamService;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.SnowFlakeUtils;
import com.cym.utils.NginxBlockCodec;

import cn.hutool.core.util.StrUtil;

@Controller
@Mapping("/adminPage/stream")
public class StreamController extends BaseController {
	@Inject
	StreamService streamService;
	@Inject
	ConfService confService;
	@Inject
	SettingService settingService;

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, String legacy) {
		// E-562：預設回 Vue 殼（資料由 pageData 取），legacy=1 才回舊頁
		if (!"1".equals(legacy)) {
			modelAndView.view("/adminPage/stream/spa.html");
			return modelAndView;
		}
		List<Stream> streamList = streamService.findAll();

		modelAndView.put("streamList", streamList);

		modelAndView.view("/adminPage/stream/index.html");
		return modelAndView;
	}

	/** E-562：給 Vue 頁讀整份清單；順序同舊頁（seq 升冪，由 service 排） */
	@Mapping("pageData")
	public JsonResult pageData() {
		return renderSuccess(streamService.findAll());
	}

	/** E-562：訊息文字不變，另在 obj 帶錯誤行列，讓區塊編輯器把游標移過去 */
	@SuppressWarnings({ "unchecked", "rawtypes" })
	private JsonResult blockError(NginxBlockCodec.BlockException ex) {
		JsonResult r = renderError(java.text.MessageFormat.format(m.get("blockEditorStr.invalidBlock"), ex.getLine(), ex.getColumn()));
		r.setObj(Map.of("line", ex.getLine(), "column", ex.getColumn()));
		return r;
	}

	@Mapping("addOver")
	public JsonResult addOver(Stream stream) {
		if (StrUtil.isNotEmpty(stream.getId())) {
			Stream existing = sqlHelper.findById(stream.getId(), Stream.class);
			if (existing != null && existing.isBlockMode()) {
				return renderError(m.get("blockEditorStr.legacyOverwriteBlocked"));
			}
		}
		if (StrUtil.isEmpty(stream.getId())) {
			stream.setSeq(SnowFlakeUtils.getId());
		}
		stream.setConfigMode("legacy");
		stream.setRawContent(null);
		sqlHelper.insertOrUpdate(stream);

		return renderSuccess();
	}

	@Mapping("parseBlock")
	public JsonResult parseBlock(String text, String context) {
		try {
			return renderSuccess(NginxBlockCodec.parseSingleBlock(text, context));
		} catch (NginxBlockCodec.BlockException ex) {
			return blockError(ex);
		}
	}

	@Mapping("saveBlock")
	public JsonResult saveBlock(String id, String header, String rawContent) {
		try {
			return renderSuccess(streamService.saveBlock(id, header, rawContent));
		} catch (NginxBlockCodec.BlockException ex) {
			return blockError(ex);
		} catch (IllegalArgumentException ex) {
			return renderError(m.get("blockEditorStr.saveInvalid"));
		}
	}

	@Mapping("previewBlock")
	public JsonResult previewBlock(String id, String header, String rawContent) {
		try {
			return renderSuccess(confService.previewStreamBlock(id, header, rawContent));
		} catch (NginxBlockCodec.BlockException ex) {
			return blockError(ex);
		} catch (IllegalArgumentException ex) {
			return renderError(m.get("blockEditorStr.saveInvalid"));
		} catch (IllegalStateException ex) {
			return renderError(m.get("blockEditorStr.saveInvalid"));
		}
	}

	@Mapping("addTemplate")
	public JsonResult addTemplate(String templateId) {
		streamService.addTemplate(templateId);

		return renderSuccess();
	}

	@Mapping("detail")
	public JsonResult detail(String id) {
		return renderSuccess(sqlHelper.findById(id, Stream.class));
	}

	@Mapping("del")
	public JsonResult del(String id) {
		String[] ids = id.split(",");
		sqlHelper.deleteByIds(ids, Stream.class);

		return renderSuccess();
	}

	@Mapping("setOrder")
	public JsonResult setOrder(String id, Integer count) {
		streamService.setSeq(id, count);

		return renderSuccess();
	}

	@Mapping("addGiudeOver")
	public JsonResult addGiudeOver(Boolean logStatus) {
		List<Stream> streams = new ArrayList<Stream>();
		if (logStatus) {

			Stream stream = new Stream();
			stream.setName("log_format basic");
			stream.setValue(
					"'$remote_addr [$time_local] $protocol $status $bytes_sent $bytes_received $session_time \"$upstream_addr\" \"$upstream_bytes_sent\" \"$upstream_bytes_received\" \"$upstream_connect_time\"'");
			stream.setSeq(SnowFlakeUtils.getId());
			streams.add(stream);

			stream = new Stream();
			stream.setName("access_log");
			stream.setValue(homeConfig.home + "log/stream_access.log basic");
			stream.setSeq(SnowFlakeUtils.getId());
			streams.add(stream);

			stream = new Stream();
			stream.setName("open_log_file_cache");
			stream.setValue("off");
			stream.setSeq(SnowFlakeUtils.getId());
			streams.add(stream);
		}

		streamService.setAll(streams);

		return renderSuccess();
	}

}
