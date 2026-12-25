package com.cym.controller.adminPage;

import java.text.MessageFormat;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.ext.HttpGroupExt;
import com.cym.model.Http;
import com.cym.service.ConfService;
import com.cym.service.HttpService;
import com.cym.service.NginxService;
import com.cym.utils.SystemTool;
import com.cym.service.SettingService;
import com.cym.utils.BaseController;
import com.cym.utils.CmdOutputHtml;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.NginxBlockCodec;
import com.cym.utils.SnowFlakeUtils;

import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONUtil;

@Controller
@Mapping("/adminPage/http")
public class HttpController extends BaseController {
	@Inject
	HttpService httpService;
	@Inject
	SettingService settingService;
	@Inject
	MessageUtils m;
	@Inject
	ConfService confService;
	@Inject
	NginxService nginxService;

	// 分組定義：groupName → { i18n displayName key, i18n description key, module note key }
	private static final String[][] GROUP_DEFS = {
		{ "base",    "httpGroup.base",    "httpGroup.baseDesc",    "" },
		{ "realip",  "httpGroup.realip",  "httpGroup.realipDesc",  "" },
		{ "geoip",   "httpGroup.geoip",   "httpGroup.geoipDesc",   "httpGroup.moduleGeoip2" },
		{ "gzip",    "httpGroup.gzip",    "httpGroup.gzipDesc",    "" },
		{ "brotli",  "httpGroup.brotli",  "httpGroup.brotliDesc",  "httpGroup.moduleBrotli" },
		{ "headers", "httpGroup.headers", "httpGroup.headersDesc", "" },
		{ "proxy",   "httpGroup.proxy",   "httpGroup.proxyDesc",   "" },
		{ "logging", "httpGroup.logging", "httpGroup.loggingDesc", "" },
	};

	/** 三態 mode:核心不可關(後端 enforce enable=true)。 */
	public static final Set<String> LOCKED_GROUPS = Set.of("base", "realip");
	/** 三態 mode:建議互斥(前端存檔時 warn,不強制)。 */
	public static final Set<String> MUTEX_GROUPS = Set.of("geoip");

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, String legacy) {
		if (!"1".equals(legacy)) {
			modelAndView.view("/adminPage/http/spa.html");
			return modelAndView;
		}
		List<Http> httpList = httpService.findAll();

		// map 區的列另外顯示，不放進參數分組與啟用面板
		List<Http> mapList = new ArrayList<>();
		List<Http> paramList = new ArrayList<>();
		for (Http http : httpList) {
			if (http.isMapEntry()) {
				mapList.add(http);
			} else {
				paramList.add(http);
			}
		}

		List<HttpGroupExt> groupList = buildGroups(paramList);
		modelAndView.put("httpList", paramList);
		modelAndView.put("groupList", groupList);
		modelAndView.put("mapList", mapList);
		Map<String, String> mapHeaders = new HashMap<>();
		for (Http http : mapList) {
			mapHeaders.put(http.getId(), mapHeader(http));
		}
		modelAndView.put("mapHeaders", mapHeaders);

		// 參數啟用面板(自 server 編輯視窗移入:全域設定歸全域頁,精靈只留逐站步驟)
		modelAndView.put("lockedGroups", new ArrayList<>(LOCKED_GROUPS));
		modelAndView.put("mutexGroups", new ArrayList<>(MUTEX_GROUPS));

		modelAndView.put("isLinux", linux());
		modelAndView.put("missingRequiredModules", missingModules());
		modelAndView.view("/adminPage/http/index.html");
		return modelAndView;
	}

	List<HttpGroupExt> buildGroups(List<Http> paramList) {
		// 按 groupName 分組，保持 seq 順序
		LinkedHashMap<String, List<Http>> groupMap = new LinkedHashMap<>();
		// 先按預定義順序建立空列表
		for (String[] def : GROUP_DEFS) {
			groupMap.put(def[0], new ArrayList<>());
		}
		// 自訂組
		String customKey = "_custom";
		groupMap.put(customKey, new ArrayList<>());

		for (Http http : paramList) {
			String gn = http.getGroupName();
			if (StrUtil.isBlank(gn)) {
				groupMap.get(customKey).add(http);
			} else if (groupMap.containsKey(gn)) {
				groupMap.get(gn).add(http);
			} else {
				// 來自模板的動態組
				if (!groupMap.containsKey(gn)) {
					groupMap.put(gn, new ArrayList<>());
				}
				groupMap.get(gn).add(http);
			}
		}

		// 建構 HttpGroupExt 列表
		List<HttpGroupExt> groupList = new ArrayList<>();
		for (Map.Entry<String, List<Http>> entry : groupMap.entrySet()) {
			if (entry.getValue().isEmpty()) continue;

			HttpGroupExt ext = new HttpGroupExt();
			ext.setGroupName(entry.getKey());
			ext.setHttpList(entry.getValue());

			// 查找預定義分組的 i18n
			boolean found = false;
			for (String[] def : GROUP_DEFS) {
				if (def[0].equals(entry.getKey())) {
					ext.setDisplayName(m.get(def[1]));
					ext.setDescription(m.get(def[2]));
					ext.setModuleNote(StrUtil.isNotEmpty(def[3]) ? m.get(def[3]) : null);
					found = true;
					break;
				}
			}
			if (!found) {
				if (customKey.equals(entry.getKey())) {
					ext.setDisplayName(m.get("httpGroup.custom"));
					ext.setDescription(m.get("httpGroup.customDesc"));
				} else {
					// 來自模板的動態組，直接用 groupName 顯示
					ext.setDisplayName(entry.getKey());
					ext.setDescription("");
				}
			}

			groupList.add(ext);
		}

		return groupList;
	}

	boolean linux() {
		return SystemTool.isLinux();
	}

	// 非 Linux 環境不檢查 nginx 模組，避免誤報
	List<String> missingModules() {
		List<String> missingRequiredModules = new ArrayList<>();
		if (linux()) {
			if (!nginxService.hasGeoIp2Module()) {
				missingRequiredModules.add("geoip");
			}
			if (!nginxService.hasBrotliModule()) {
				missingRequiredModules.add("brotli");
			}
		}
		missingRequiredModules.sort(String::compareTo);
		return missingRequiredModules;
	}

	@Mapping("pageData")
	public JsonResult pageData() {
		List<Http> params = new ArrayList<>();
		List<Map<String, Object>> maps = new ArrayList<>();
		for (Http http : httpService.findAll()) {
			if (!http.isMapEntry()) {
				params.add(http);
				continue;
			}
			boolean block = http.isBlockMode();
			Map<String, Object> row = new LinkedHashMap<>();
			row.put("id", http.getId());
			row.put("header", mapHeader(http));
			row.put("body", StrUtil.nullToEmpty(block ? http.getRawContent() : http.getValue()));
			row.put("legacy", !block);
			row.put("enable", !Boolean.FALSE.equals(http.getEnable()));
			maps.add(row);
		}

		Map<String, Object> data = new LinkedHashMap<>();
		data.put("groups", buildGroups(params).stream().map(this::groupData).toList());
		data.put("maps", maps);
		data.put("lockedGroups", LOCKED_GROUPS.stream().sorted().toList());
		data.put("mutexGroups", MUTEX_GROUPS.stream().sorted().toList());
		data.put("isLinux", linux());
		data.put("missingRequiredModules", missingModules());
		return renderSuccess(data);
	}

	private String mapHeader(Http http) {
		return http.isBlockMode() ? http.getName() : HttpService.legacyMapHeader(http.getValue());
	}

	private Map<String, Object> groupData(HttpGroupExt group) {
		Map<String, Object> data = new LinkedHashMap<>();
		data.put("groupName", group.getGroupName());
		data.put("displayName", group.getDisplayName());
		data.put("description", group.getDescription());
		if (group.getModuleNote() != null) {
			data.put("moduleNote", group.getModuleNote());
		}
		List<Map<String, Object>> items = new ArrayList<>();
		for (Http http : group.getHttpList()) {
			Map<String, Object> item = new LinkedHashMap<>();
			item.put("id", http.getId());
			item.put("name", http.getName());
			item.put("value", http.getValue());
			item.put("enable", !Boolean.FALSE.equals(http.getEnable()));
			items.add(item);
		}
		data.put("items", items);
		return data;
	}

	@Mapping("addOver")
	public JsonResult addOver(Http http) {
		boolean editing = StrUtil.isNotEmpty(http.getId());
		if (editing) {
			Http existing = sqlHelper.findById(http.getId(), Http.class);
			if (existing == null) {
				return renderError(m.get("httpStr.paramNotExist"));
			}
			if (existing.isBlockMode()) {
				return renderError(m.get("blockEditorStr.legacyOverwriteBlocked"));
			}
		}
		// 欄位白名單：只收 name、value。分組、排序、啟用、單位與區塊欄位不由請求決定；
		// 編輯時其餘欄位留 null，SqlHelper.insertOrUpdate 更新時只寫非 null 欄位，原值因此保留
		Http saved = new Http();
		saved.setName(http.getName());
		saved.setValue(http.getValue());
		if (editing) {
			saved.setId(http.getId());
		} else {
			saved.setSeq(SnowFlakeUtils.getId());
			saved.setEnable(true);
		}
		sqlHelper.insertOrUpdate(saved);

		return renderSuccess();
	}

	/** map 區編輯用：區塊模式直接回傳標題與內文；舊的 name=map 列從值切出標題與大括號內文。 */
	@Mapping("mapDetail")
	public JsonResult mapDetail(String id) {
		Http http = sqlHelper.findById(id, Http.class);
		if (http == null || !http.isMapEntry()) {
			return renderError(m.get("blockEditorStr.saveInvalid"));
		}
		Map<String, Object> detail = new HashMap<>();
		detail.put("id", http.getId());
		if (http.isBlockMode()) {
			detail.put("header", http.getName());
			detail.put("body", http.getRawContent() == null ? "" : http.getRawContent());
			detail.put("legacy", false);
		} else {
			String value = http.getValue() == null ? "" : http.getValue();
			int open = value.indexOf('{');
			int close = value.lastIndexOf('}');
			com.cym.ext.NginxBlockDraft parsed = null;
			try {
				parsed = NginxBlockCodec.parseSingleBlock("map " + value, "http-map");
			} catch (NginxBlockCodec.BlockException ex) {
				// 無法解析時退回以大括號切分，讓使用者在編輯器中修正
			}
			if (parsed != null) {
				detail.put("header", parsed.getHeader());
				detail.put("body", parsed.getBody());
			} else if (open >= 0 && close > open) {
				detail.put("header", ("map " + value.substring(0, open)).trim());
				detail.put("body", value.substring(open + 1, close));
			} else {
				detail.put("header", ("map " + value).trim());
				detail.put("body", "");
			}
			detail.put("legacy", true);
		}
		return renderSuccess(detail);
	}

	@SuppressWarnings({ "unchecked", "rawtypes" })
	private JsonResult blockError(NginxBlockCodec.BlockException ex) {
		JsonResult result = renderError(MessageFormat.format(m.get("blockEditorStr.invalidBlock"), ex.getLine(), ex.getColumn()));
		result.setObj(Map.of("line", ex.getLine(), "column", ex.getColumn()));
		return result;
	}

	@Mapping("parseBlock")
	public JsonResult parseBlock(String text) {
		try {
			return renderSuccess(NginxBlockCodec.parseSingleBlock(text, "http-map"));
		} catch (NginxBlockCodec.BlockException ex) {
			return blockError(ex);
		}
	}

	@Mapping("saveBlock")
	public JsonResult saveBlock(String id, String header, String rawContent) {
		try {
			return renderSuccess(httpService.saveMap(id, header, rawContent));
		} catch (NginxBlockCodec.BlockException ex) {
			return blockError(ex);
		} catch (HttpService.MapConflictException ex) {
			String key = "reserved".equals(ex.getKind()) ? "httpMapStr.reservedVariable" : "httpMapStr.duplicateVariable";
			return renderError(MessageFormat.format(m.get(key), "$" + ex.getVariable()));
		} catch (IllegalArgumentException ex) {
			return renderError(m.get("blockEditorStr.saveInvalid"));
		}
	}

	@Mapping("detail")
	public JsonResult detail(String id) {
		Http http = StrUtil.isEmpty(id) ? null : sqlHelper.findById(id, Http.class);
		if (http == null) {
			return renderError(m.get("httpStr.paramNotExist"));
		}
		return renderSuccess(http);
	}

	@Mapping("del")
	public JsonResult del(String id) {
		String[] ids = id.split(",");
		sqlHelper.deleteByIds(ids, Http.class);

		return renderSuccess();
	}

	@Mapping("addGiudeOver")
	public JsonResult addGiudeOver(String json, Boolean logStatus, Boolean webSocket, Boolean mimeTypes) {
		if (StrUtil.isEmpty(json)) {
			return renderError(m.get("commonStr.IncompleteEntry"));
		}
		List<Http> https = JSONUtil.toList(JSONUtil.parseArray(json), Http.class);

		for (Http http : https) {
			if (StrUtil.isBlank(http.getName()) || http.getValue() == null) {
				return renderError(m.get("commonStr.IncompleteEntry"));
			}
		}

		if (Boolean.TRUE.equals(mimeTypes)) {
			Http http = new Http();
			http.setName("include");
			http.setValue("mime.types");
			http.setUnit("");
			https.add(http);

			http = new Http();
			http.setName("default_type");
			http.setValue("application/octet-stream");
			http.setUnit("");
			https.add(http);
		}

		if (Boolean.TRUE.equals(logStatus)) {
			Http http = new Http();
			http.setName("access_log");
			http.setValue(homeConfig.home + "log/access.log");
			http.setUnit("");
			https.add(http);

			http = new Http();
			http.setName("error_log");
			http.setValue(homeConfig.home + "log/error.log");
			http.setUnit("");
			https.add(http);
		}

		httpService.setAll(https);

		// WebSocket：已有 $connection_upgrade 的 map 就不動，否則另外新增一筆，不覆蓋使用者的 map
		if (Boolean.TRUE.equals(webSocket)) {
			httpService.ensureConnectionUpgradeMap();
		}

		return renderSuccess();
	}

	@Mapping("setOrder")
	public JsonResult setOrder(String id, Integer count) {
		httpService.setSeq(id, count);
		return renderSuccess();
	}

	@Mapping("setEnable")
	public JsonResult setEnable(String id, String enable) {
		Http http = sqlHelper.findById(id, Http.class);
		if (http == null) {
			return renderError(m.get("blockEditorStr.saveInvalid"));
		}
		http.setEnable("1".equals(enable) || "true".equalsIgnoreCase(enable));
		sqlHelper.updateById(http);
		return renderSuccess();
	}

	/**
	 * http 參數 panel 存檔:全域 update Http.enable（勾選=true，未勾=false），
	 * 存檔前跑 nginx -t 預檢，失敗則 rollback。不自動 reload。
	 */
	@Mapping("saveEnable")
	public synchronized JsonResult saveEnable(String checkedIds) {
		Set<String> checked = new HashSet<>();
		if (StrUtil.isNotEmpty(checkedIds)) {
			for (String id : checkedIds.split(",")) {
				if (StrUtil.isNotBlank(id)) {
					checked.add(id.trim());
				}
			}
		}

		List<Http> httpList = new ArrayList<>(sqlHelper.findAll(Http.class));
		Map<String, Boolean> oldEnable = new HashMap<>();
		for (Http http : httpList) {
			oldEnable.put(http.getId(), http.getEnable());
		}

		// map 區的列不在面板中，維持原狀
		httpList.removeIf(Http::isMapEntry);

		// 套用新 enable（只更新有變動的）；locked group 強制 enable=true（後端 enforce，防繞過）
		for (Http http : httpList) {
			boolean want = checked.contains(http.getId())
					|| (http.getGroupName() != null && LOCKED_GROUPS.contains(http.getGroupName()));
			if (!Objects.equals(http.getEnable(), want)) {
				http.setEnable(want);
				sqlHelper.updateById(http);
			}
		}

		String precheck = confService.precheckConf();
		if (precheck == null) {
			return renderSuccess(m.get("serverStr.httpParamSaved"));
		}
		if ("SKIPPED".equals(precheck)) {
			return renderSuccess(m.get("serverStr.httpParamPrecheckSkipped"));
		}
		// 預檢失敗 → rollback
		for (Http http : httpList) {
			Boolean old = oldEnable.get(http.getId());
			if (!Objects.equals(http.getEnable(), old)) {
				http.setEnable(old);
				sqlHelper.updateById(http);
			}
		}
		return renderError(m.get("serverStr.httpParamPrecheckFail") + "<br>" + CmdOutputHtml.lines(precheck));
	}
}
