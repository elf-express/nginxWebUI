package com.cym.controller.adminPage;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.ext.UpstreamExt;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.service.ParamService;
import com.cym.service.ConfService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.sqlhelper.bean.Page;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.MonitorSettingCheck;
import com.cym.utils.SnowFlakeUtils;
import com.cym.utils.StreamUpstreamLock;
import com.cym.utils.UpstreamInputValidator;
import com.cym.utils.NginxBlockCodec;
import com.cym.ext.NginxBlockDraft;

import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;
import java.text.MessageFormat;

@Controller
@Mapping("/adminPage/upstream")
public class UpstreamController extends BaseController {
	@Inject
	UpstreamService upstreamService;
	@Inject
	ParamService paramService;
	@Inject
	SettingService settingService;
	@Inject
	ConfService confService;

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, Page page, String keywords, String legacy) {
		// E-561：預設回 Vue 殼（資料由 pageData 取），legacy=1 才回舊頁
		if (!"1".equals(legacy)) {
			modelAndView.view("/adminPage/upstream/spa.html");
			return modelAndView;
		}
		setPage(page);
		page = upstreamService.search(page, keywords);

		List<UpstreamExt> list = new ArrayList<UpstreamExt>();
		for (Upstream upstream : (List<Upstream>) page.getRecords()) {
			UpstreamExt upstreamExt = new UpstreamExt();
			upstreamExt.setUpstream(upstream);

			List<String> str = new ArrayList<String>();
			List<UpstreamServer> servers = upstreamService.getUpstreamServers(upstream.getId());
			for (UpstreamServer upstreamServer : servers) {
				str.add(buildStr(upstreamServer, upstream.getProxyType()));
			}

			// 描述回车转<br>
			if (StrUtil.isNotEmpty(upstream.getDescr())) {
				upstream.setDescr(upstream.getDescr().replace("\n", "<br>"));
			}

			upstreamExt.setServerStr(StrUtil.join("", str));
			list.add(upstreamExt);
		}
		page.setRecords(list);

		modelAndView.put("page", page);
		modelAndView.put("keywords", keywords);

		modelAndView.put("upstreamMonitor", settingService.get("upstreamMonitor"));
		modelAndView.view("/adminPage/upstream/index.html");
		return modelAndView;
	}

	/** E-561：Vue 頁的資料；形狀相容 PageResult，server 為結構化欄位（不回 HTML）。 */
	@Mapping("pageData")
	public JsonResult pageData(Page page, String keywords) {
		setPage(page);
		page = upstreamService.search(page, keywords);

		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("records", toRows((List<Upstream>) page.getRecords()));
		obj.put("count", page.getCount());
		obj.put("curr", page.getCurr());
		obj.put("limit", page.getLimit());
		obj.put("superAdmin", RemoteService.isSuperAdmin(getAdmin()));
		obj.put("upstreamMonitor", "true".equals(settingService.get("upstreamMonitor")));
		return renderSuccess(obj);
	}

	/** 每筆欄位逐鍵 put（可為 null，不能用 Map.of）；descr 保持原文、server 不加 []。 */
	List<Map<String, Object>> toRows(List<Upstream> upstreams) {
		List<Map<String, Object>> rows = new ArrayList<>();
		for (Upstream upstream : upstreams) {
			List<Map<String, Object>> serverRows = new ArrayList<>();
			for (UpstreamServer server : upstreamService.getUpstreamServers(upstream.getId())) {
				Map<String, Object> s = new LinkedHashMap<>();
				s.put("server", server.getServer());
				s.put("port", server.getPort());
				s.put("weight", server.getWeight());
				s.put("failTimeout", server.getFailTimeout());
				s.put("maxFails", server.getMaxFails());
				s.put("maxConns", server.getMaxConns());
				s.put("status", server.getStatus());
				s.put("param", server.getParam());
				s.put("monitorStatus", server.getMonitorStatus());
				serverRows.add(s);
			}
			Map<String, Object> row = new LinkedHashMap<>();
			row.put("id", upstream.getId());
			row.put("name", upstream.getName());
			row.put("descr", upstream.getDescr());
			row.put("proxyType", upstream.getProxyType());
			row.put("tactics", upstream.getTactics());
			row.put("monitor", upstream.getMonitor());
			row.put("configMode", upstream.getConfigMode());
			row.put("servers", serverRows);
			rows.add(row);
		}
		return rows;
	}

	public String buildStr(UpstreamServer upstreamServer, Integer proxyType) {
		String status = m.get("upstreamStr.noStatus");
		if (!"none".equals(upstreamServer.getStatus())) {
			status = upstreamServer.getStatus();
		}

		String monitorStatus = "";

		String upstreamMonitor = settingService.get("upstreamMonitor");
		if ("true".equals(upstreamMonitor)) {
			monitorStatus += "<td class='short50'>";
			if (upstreamServer.getMonitorStatus() == -1) {
				monitorStatus += "<span class='gray'>" + m.get("upstreamStr.gray") + "</span>";
			} else if (upstreamServer.getMonitorStatus() == 1) {
				monitorStatus += "<span class='green'>" + m.get("upstreamStr.green") + "</span>";
			} else {
				monitorStatus += "<span class='red'>" + m.get("upstreamStr.red") + "</span>";
			}
			monitorStatus += "</td>";
		}

		if (upstreamServer.getServer().contains(":")) {
			upstreamServer.setServer("[" + upstreamServer.getServer() + "]");
		}

		String html = "<tr><td class='short100'>" + upstreamServer.getServer() + ":" + upstreamServer.getPort() + "</td><td>";

		if (upstreamServer.getWeight() != null) {
			html += "weight=" + upstreamServer.getWeight() + " ";
		}
		if (upstreamServer.getFailTimeout() != null) {
			html += "fail_timeout=" + upstreamServer.getFailTimeout() + "s ";
		}
		if (upstreamServer.getMaxFails() != null) {
			html += "max_fails=" + upstreamServer.getMaxFails() + " ";
		}
		if (upstreamServer.getMaxConns() != null) {
			html += "max_conns=" + upstreamServer.getMaxConns() + " ";
		}
		if (!"none".equals(upstreamServer.getStatus())) {
			html += upstreamServer.getStatus() + " ";
		}
		if (upstreamServer.getParam() != null) {
			html += upstreamServer.getParam() + " ";
		}

		html += "</td>" + monitorStatus + "</tr>";
		return html;
	}

	@Mapping("addOver")
	public JsonResult addOver(String upstreamJson, String upstreamParamJson, String upstreamServerJson) {
		// E-530：檢查與寫入在同一把鎖內完成（見 StreamUpstreamLock）
		synchronized (StreamUpstreamLock.LOCK) {
			return saveUpstream(upstreamJson, upstreamParamJson, upstreamServerJson);
		}
	}

	private JsonResult saveUpstream(String upstreamJson, String upstreamParamJson, String upstreamServerJson) {
		Upstream upstream = JSONUtil.toBean(upstreamJson, Upstream.class);
		if (StrUtil.isNotEmpty(upstream.getId())) {
			Upstream existing = sqlHelper.findById(upstream.getId(), Upstream.class);
			if (existing != null && existing.isBlockMode()) {
				return renderError(m.get("blockEditorStr.legacyOverwriteBlocked"));
			}
		}
		// E-529：後台表單一定會帶 proxyType，只接受 0（HTTP）、1（TCP/UDP）
		if (upstream.getProxyType() == null || !upstreamService.isValidProxyType(upstream.getProxyType())) {
			return renderError(m.get("upstreamStr.invalidProxyType"));
		}
		// E-586：name、tactics、descr 會原樣進 nginx.conf；先正規化（只去 U+0020，不用 trim()）再以白名單檢查
		UpstreamInputValidator.normalize(upstream);
		String invalidText = UpstreamInputValidator.firstInvalidTextField(upstream, false);
		if (invalidText != null) {
			return renderError(m.get("upstreamStr.invalidServerField") + " " + invalidText);
		}
		// E-529：仍被 TCP/UDP 反向代理引用時不可改成 HTTP 類型
		List<String> inUse = upstreamService.describeStreamServersBlockingTypeChange(upstream.getId(), upstream.getProxyType());
		if (!inUse.isEmpty()) {
			return renderError(m.get("upstreamStr.inUseTypeChange") + " " + StrUtil.join(", ", inUse));
		}
		// E-581：hutool 轉型會把 "80abc" 靜默轉成 80、把 "abc" 轉成 null，必須在 toList 之前檢查原始 JSON
		if (StrUtil.isNotEmpty(upstreamServerJson)) {
			for (Object rawServer : JSONUtil.parseArray(upstreamServerJson)) {
				String invalid = rawServer instanceof JSONObject
						? UpstreamInputValidator.firstInvalidNumericField((JSONObject) rawServer)
						: "port";
				if (invalid != null) {
					return renderError(m.get("upstreamStr.invalidServerField") + " " + invalid);
				}
			}
		}
		List<UpstreamServer> upstreamServers = JSONUtil.toList(JSONUtil.parseArray(upstreamServerJson), UpstreamServer.class);
		// E-586：server、status、param 同樣原樣進 nginx.conf
		for (UpstreamServer upstreamServer : upstreamServers) {
			UpstreamInputValidator.normalize(upstreamServer);
			String invalid = UpstreamInputValidator.firstInvalidTextField(upstreamServer);
			if (invalid != null) {
				return renderError(m.get("upstreamStr.invalidServerField") + " " + invalid);
			}
		}

		if (StrUtil.isEmpty(upstream.getId())) {
			upstream.setSeq(SnowFlakeUtils.getId());
		}

		if (StrUtil.isEmpty(upstream.getId())) {
			Long count = upstreamService.getCountByName(upstream.getName());
			if (count > 0) {
				return renderError(m.get("upstreamStr.sameName"));
			}
		} else {
			Long count = upstreamService.getCountByNameWithOutId(upstream.getName(), upstream.getId());
			if (count > 0) {
				return renderError(m.get("upstreamStr.sameName"));
			}
		}

		upstreamService.addOver(upstream, upstreamServers, upstreamParamJson);

		return renderSuccess();
	}

	@Mapping("parseBlock")
	public JsonResult parseBlock(String text, String context) {
		try {
			NginxBlockDraft draft = NginxBlockCodec.parseSingleBlock(text, context);
			return renderSuccess(draft);
		} catch (NginxBlockCodec.BlockException ex) {
			return blockError(ex);
		}
	}

	@Mapping("saveBlock")
	public JsonResult saveBlock(String id, String name, Integer proxyType, String rawContent, Boolean convertLegacy) {
		// E-530：檢查與寫入在同一把鎖內完成（見 StreamUpstreamLock）
		synchronized (StreamUpstreamLock.LOCK) {
			return saveUpstreamBlock(id, name, proxyType, rawContent, convertLegacy);
		}
	}

	private JsonResult saveUpstreamBlock(String id, String name, Integer proxyType, String rawContent, Boolean convertLegacy) {
		try {
			Upstream upstream = upstreamService.saveBlock(id, name, proxyType, rawContent, Boolean.TRUE.equals(convertLegacy));
			return renderSuccess(upstream);
		} catch (NginxBlockCodec.BlockException ex) {
			return blockError(ex);
		} catch (UpstreamService.UpstreamInUseException ex) {
			return renderError(m.get("upstreamStr.inUseTypeChange") + " " + StrUtil.join(", ", ex.getNames()));
		} catch (IllegalStateException ex) {
			return renderError(m.get("blockEditorStr.conversionRequired"));
		} catch (IllegalArgumentException ex) {
			if ("duplicate_upstream_name".equals(ex.getMessage())) return renderError(m.get("upstreamStr.sameName"));
			return renderError(m.get("blockEditorStr.saveInvalid"));
		}
	}

	@Mapping("blockPreview")
	public JsonResult blockPreview(String id) {
		Upstream upstream = sqlHelper.findById(id, Upstream.class);
		if (upstream == null) return renderError(m.get("blockEditorStr.saveInvalid"));
		try {
			if (upstream.isBlockMode()) {
				return renderSuccess(new NginxBlockDraft("upstream " + upstream.getName(), upstream.getRawContent()));
			}
			String text = confService.previewUpstream(upstream);
			String context = Integer.valueOf(1).equals(upstream.getProxyType()) ? "stream-upstream" : "http-upstream";
			NginxBlockDraft draft = NginxBlockCodec.parseSingleBlock(text, context);
			return renderSuccess(draft);
		} catch (NginxBlockCodec.BlockException ex) {
			return blockError(ex);
		}
	}

	/** E-561：訊息文字不變，另在 obj 帶錯誤行列，讓區塊編輯器把游標移過去 */
	@SuppressWarnings({ "unchecked", "rawtypes" })
	private JsonResult blockError(NginxBlockCodec.BlockException ex) {
		JsonResult r = renderError(invalidBlockMessage(ex));
		r.setObj(Map.of("line", ex.getLine(), "column", ex.getColumn()));
		return r;
	}

	private String invalidBlockMessage(NginxBlockCodec.BlockException ex) {
		return MessageFormat.format(m.get("blockEditorStr.invalidBlock"), ex.getLine(), ex.getColumn());
	}

	@Mapping("detail")
	public JsonResult detail(String id) {
		Upstream upstream = sqlHelper.findById(id, Upstream.class);
		if (upstream == null) {
			return renderError(m.get("commonStr.errorInfo"));
		}

		UpstreamExt upstreamExt = new UpstreamExt();
		upstreamExt.setUpstream(upstream);
		upstreamExt.setUpstreamServerList(upstreamService.getUpstreamServers(id));

		upstreamExt.setParamJson(paramService.getJsonByTypeId(upstream.getId(), "upstream"));

		return renderSuccess(upstreamExt);
	}

	@Mapping("del")
	public JsonResult del(String id) {
		// E-530：檢查與寫入在同一把鎖內完成（見 StreamUpstreamLock）
		synchronized (StreamUpstreamLock.LOCK) {
			return deleteUpstream(id);
		}
	}

	private JsonResult deleteUpstream(String id) {
		// E-527：仍被 TCP/UDP 反向代理引用時拒絕刪除，否則該 stream server 會沒有 proxy_pass
		List<String> names = upstreamService.describeStreamServersUsing(id);
		if (!names.isEmpty()) {
			return renderError(m.get("upstreamStr.inUse") + " " + StrUtil.join(", ", names));
		}

		upstreamService.deleteById(id);

		return renderSuccess();
	}

	@Mapping("setMonitor")
	public JsonResult setMonitor(String id, Integer monitor) {
		// E-612：monitor 只接受 0（關）、1（開）；其他值存進去等同關閉，呼叫端卻以為設定成功
		if (!Integer.valueOf(0).equals(monitor) && !Integer.valueOf(1).equals(monitor)) {
			return renderError(m.get("upstreamStr.invalidServerField") + " monitor");
		}
		Upstream existing = sqlHelper.findById(id, Upstream.class);
		if (existing != null && existing.isBlockMode() && Integer.valueOf(1).equals(monitor)) {
			return renderError(m.get("blockEditorStr.monitorUnsupported"));
		}
		if (existing != null) {
			existing.setMonitor(monitor);
			sqlHelper.updateById(existing);
		}

		return renderSuccess();
	}

	@Mapping("upstreamStatus")
	public JsonResult upstreamStatus() {
		if (!RemoteService.isSuperAdmin(getAdmin())) {
			return renderError(m.get("loginStr.notPermission"));
		}
		Map<String, String> map = new HashMap<>();
		map.put("mail", settingService.get("mail"));

		String upstreamMonitor = settingService.get("upstreamMonitor");
		map.put("upstreamMonitor", upstreamMonitor != null ? upstreamMonitor : "false");

		return renderSuccess(map);
	}

	@Mapping("upstreamOver")
	public JsonResult upstreamOver(String mail, String upstreamMonitor) {
		if (!RemoteService.isSuperAdmin(getAdmin())) {
			return renderError(m.get("loginStr.notPermission"));
		}
		String errorKey = MonitorSettingCheck.errorKey(mail, upstreamMonitor);
		if (errorKey != null) {
			return renderError(m.get(errorKey));
		}
		settingService.set("mail", MonitorSettingCheck.normalize(mail));
		settingService.set("upstreamMonitor", upstreamMonitor);

		if (upstreamMonitor.equals("true")) {
			upstreamService.resetMonitorStatus();
		}

		return renderSuccess();
	}

	@Mapping("setOrder")
	public JsonResult setOrder(String id, Integer count) {
		if (count == null) {
			return renderError("count" + m.get("apiStr.notFill"));
		}
		Upstream upstream = sqlHelper.findById(id, Upstream.class);
		if (upstream == null) {
			return renderError(m.get("commonStr.errorInfo"));
		}

		upstreamService.setSeq(id, count);
		return renderSuccess();
	}

	@Mapping("getDescr")
	public JsonResult getDescr(String id) {
		Upstream upstream = sqlHelper.findById(id, Upstream.class);
		if (upstream == null) {
			return renderError(m.get("commonStr.errorInfo"));
		}

		return renderSuccess(upstream.getDescr());
	}

	@Mapping("editDescr")
	public JsonResult editDescr(String id, String descr) {
		// E-586：descr 逐行寫成 nginx.conf 的註解；\r 等控制字元會拆開註解行
		String normalized = UpstreamInputValidator.normalizeDescr(descr);
		if (!UpstreamInputValidator.isValidDescr(normalized)) {
			return renderError(m.get("upstreamStr.invalidServerField") + " descr");
		}
		// E-657：查無 id 時 updateById 會新增一筆沒有名稱的資料
		Upstream existing = sqlHelper.findById(id, Upstream.class);
		if (existing == null) {
			return renderError(m.get("commonStr.errorInfo"));
		}
		Upstream upstream = new Upstream();
		upstream.setId(id);
		upstream.setDescr(normalized);
		sqlHelper.updateById(upstream);

		return renderSuccess();
	}
}
