package com.cym.controller.adminPage;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.ConfPayload;
import com.cym.model.Admin;
import com.cym.service.ai.AiException;
import com.cym.service.ai.AiFixService;
import com.cym.service.ai.AiMessages;
import com.cym.service.ai.ConfSourceService;
import com.cym.service.ai.ConfSourceService.Candidate;
import com.cym.service.ai.FixOutcome;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;

/** AI 修正設定（E-383）。切到遠端節點時照常轉發，由該節點用它自己的 AI 設定 */
@Controller
@Mapping("/adminPage/ai")
public class AiFixController extends BaseController {
	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	AiFixService aiFixService;
	@Inject
	ConfSourceService confSourceService;

	@Mapping("status")
	public JsonResult status() {
		return renderSuccess(Map.of("configured", aiFixService.configured()));
	}

	@Mapping("fixConf")
	public JsonResult fixConf(String json, Boolean editMode) {
		ConfPayload payload;
		try {
			payload = ConfPayload.parse(json);
		} catch (RuntimeException e) {
			logger.warn("fixConf 收到無法解析的設定內容");
			return renderError(m.get("commonStr.errorInfo"));
		}
		Map<String, Object> map = new LinkedHashMap<>();
		try {
			FixOutcome o = aiFixService.fix(payload, Boolean.TRUE.equals(editMode));
			if (o.passed()) {
				map.put("status", "passed");
				return renderSuccess(map);
			}
			map.put("status", "fix");
			map.put("explanation", o.explanation());
			map.put("main", o.main());
			map.put("file", o.file());
			map.put("line", o.line());
			map.put("original", o.original());
			map.put("replacement", o.replacement());
			map.put("source", o.source() == null ? null : candidateMap(o.source()));
			List<Map<String, Object>> list = new ArrayList<>();
			for (Candidate c : o.candidates()) {
				list.add(candidateMap(c));
			}
			map.put("candidates", list);
		} catch (ConfPayload.Invalid e) {
			return renderError(m.get("commonStr.errorInfo"));
		} catch (AiException e) {
			map.put("status", "error");
			map.put("code", e.code().name());
			map.put("message", AiMessages.of(m, e));
			map.put("detail", e.detail());
		}
		return renderSuccess(map);
	}

	@Mapping("applyFix")
	public JsonResult applyFix(String type, String id, String original, String replacement) {
		try {
			if (!aiFixService.configured()) {
				throw new AiException(AiException.Code.NOT_CONFIGURED);
			}
			Admin admin = getAdmin();
			confSourceService.apply(type, id, original, replacement, admin == null ? null : admin.getName());
			return renderSuccess();
		} catch (AiException e) {
			return renderError(AiMessages.of(m, e));
		}
	}

	static Map<String, Object> candidateMap(Candidate c) {
		Map<String, Object> map = new LinkedHashMap<>();
		map.put("type", c.type());
		map.put("id", c.id());
		map.put("line", c.line());
		map.put("scope", c.scope());
		map.put("page", c.page());
		map.put("writable", c.writable());
		return map;
	}
}
