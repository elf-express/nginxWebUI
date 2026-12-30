package com.cym.controller.adminPage;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;

import org.noear.snack4.Feature;
import org.noear.snack4.ONode;
import org.noear.solon.core.handle.Context;
import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.WafEvent;
import com.cym.model.WafEventRule;
import com.cym.service.CrowdSecClient;
import com.cym.service.OperateLogService;
import com.cym.service.ServerService;
import com.cym.service.WafAutoBanService;
import com.cym.service.WafCategories;
import com.cym.service.WafEventService;
import com.cym.service.WafEventSyncService;
import com.cym.service.WafRuleCatalog;
import com.cym.service.WafTuningService;
import com.cym.sqlhelper.utils.WafSiteQuery.QueryLimit;
import com.cym.utils.BaseController;
import com.cym.utils.IpMatch;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;

/** 「CrowdSec 防護」頁的 WAF 事件分頁（E-394）：事件列表、同步狀態、立即同步、保留天數、自動封鎖設定（E-941） */
@Controller
@Mapping("/adminPage/crowdsecGuard/waf")
public class WafEventController extends BaseController {
	private static final Logger logger = LoggerFactory.getLogger(WafEventController.class);
	static final int DEFAULT_LIMIT = 20;
	static final int MAX_LIMIT = 200;

	@Inject
	WafEventService wafEventService;
	@Inject
	WafEventSyncService wafEventSyncService;
	@Inject
	ServerService serverService;
	@Inject
	OperateLogService operateLogService;
	@Inject
	CrowdSecClient crowdSecClient;
	@Inject
	WafTuningService wafTuningService;
	@Inject
	WafAutoBanService wafAutoBanService;

	/** serverId、category、action、ip 篩選；days 為 0 或空白表示保留期內全部 */
	@Mapping("events")
	public JsonResult events(String serverId, String category, String action, String ip, Integer days, Integer page,
			Integer limit) {
		int size = limit == null || limit <= 0 ? DEFAULT_LIMIT : Math.min(limit, MAX_LIMIT);
		int curr = page == null || page <= 0 ? 1 : page;
		WafEventService.Query q = new WafEventService.Query(StrUtil.trimToNull(serverId), knownCategory(category),
				knownAction(action), StrUtil.trimToNull(ip), days, curr, size);
		Map<String, Object> obj = new LinkedHashMap<>();
		try {
			WafEventService.Result r = wafEventService.list(q, System.currentTimeMillis(),
					serverService.getListByProxyType(new String[] { "0" }));
			List<Map<String, Object>> records = withProducts(rows(r.rows()));
			obj.put("records", records);
			obj.put("count", r.count());
			putHints(obj, records, r.rows());
		} catch (QueryLimit limitReached) {
			JsonResult result = renderError(m.get("crowdsecGuardStr.wafSiteQueryLimit"));
			result.setStatus("WAF_SITE_QUERY_LIMIT");
			obj.put("records", List.of());
			obj.put("count", limitReached.count());
			result.setObj(obj);
			// Preserve the API's explicit unknown count.
			if (limitReached.count() == null) {
				writeWithNulls(result);
			}
			return result;
		}
		JsonResult result = renderSuccess(obj);
		writeWithNulls(result);
		return result;
	}

	/** Solon's default JSON renderer omits null map entries; write them out here instead. */
	private static void writeWithNulls(JsonResult result) {
		Context ctx = Context.current();
		if (ctx != null) {
			ctx.outputAsJson(ONode.serialize(result, Feature.Write_Nulls));
			ctx.setRendered(true);
		}
	}

	/** 每筆加上處理提示 hints；計數失敗時都是空的，事件照常回傳 */
	private void putHints(Map<String, Object> obj, List<Map<String, Object>> records, List<WafEventService.Row> rows) {
		Predicate<String> banned = readBanned();
		List<List<String>> hints = null;
		try {
			hints = wafEventService.hintsOf(rows, banned);
		} catch (RuntimeException e) {
			logger.warn("waf hints: counts unreadable: {}", e.getClass().getSimpleName());
		}
		for (int i = 0; i < records.size(); i++) {
			records.get(i).put("hints", hints == null ? List.of() : hints.get(i));
		}
		obj.put("hintsKnown", hints != null);
		obj.put("banStatusKnown", banned != null);
	}

	@Mapping("status")
	public JsonResult status() {
		Map<String, Object> obj = wafEventSyncService.status(System.currentTimeMillis()).toMap();
		obj.put("categories", WafCategories.ALL);
		return renderSuccess(obj);
	}

	@Mapping("sync")
	public JsonResult sync() {
		return renderSuccess(wafEventSyncService.sync(System.currentTimeMillis()).toMap());
	}

	@Mapping("retention")
	public JsonResult retention(String days) {
		Integer n = WafEventSyncService.parseRetention(days);
		if (n == null) {
			return renderError(m.get("crowdsecGuardStr.wafRetentionInvalid"));
		}
		wafEventSyncService.setRetentionDays(n);
		operateLogService.addLog("", "[CrowdSec] WAF retention " + n + " days", getAdmin().getName());
		return renderSuccess();
	}

	/** 自動封鎖設定；available 為 false 表示缺 machine 憑證或 bouncer 金鑰，自動封鎖不能用 */
	@Mapping("autoBan")
	public JsonResult autoBan() {
		WafAutoBanService.Settings s = wafAutoBanService.settings();
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("enabled", s.enabled());
		obj.put("windowMinutes", s.windowMinutes());
		obj.put("threshold", s.threshold());
		obj.put("hours", s.hours());
		obj.put("saved", s.saved());
		obj.put("available", crowdSecClient.isConfigured() && crowdSecClient.canRead());
		return renderSuccess(obj);
	}

	/** 數字欄收字串：不是整數時回 wafPositiveInteger，不會先被框架的型別轉換擋掉；enabled 只有 true 算開 */
	@Mapping("autoBanSave")
	public JsonResult autoBanSave(String enabled, String windowMinutes, String threshold, String hours) {
		try {
			wafAutoBanService.save("true".equals(enabled), WafAutoBanService.parseNumber(windowMinutes),
					WafAutoBanService.parseNumber(threshold), WafAutoBanService.parseNumber(hours));
		} catch (IllegalArgumentException e) {
			return renderError(m.get("crowdsecGuardStr.wafPositiveInteger"));
		}
		return renderSuccess();
	}

	/** 本機封鎖名單的判斷；null 表示讀不到。沒設定 bouncer 金鑰是固定狀態，不記 log；例外只記類別名稱，訊息可能帶網址或回應內容 */
	Predicate<String> readBanned() {
		try {
			return crowdSecClient.canRead() ? bannedOf(CrowdSecGuardController.parseBans(crowdSecClient.listBansRaw(false))) : null;
		} catch (RuntimeException e) {
			logger.warn("waf hints: ban list unreadable: {}", e.getClass().getSimpleName());
			return null;
		}
	}

	/** IP 是否在名單內：與某筆的 value 相同，或在它的網段內；沒有 value 的項目略過 */
	static Predicate<String> bannedOf(JSONArray localBans) {
		List<String> values = localBans.stream().filter(JSONObject.class::isInstance)
				.map(o -> ((JSONObject) o).getStr("value")).filter(StrUtil::isNotBlank).distinct().toList();
		return ip -> values.stream().anyMatch(value -> IpMatch.contains(value, ip));
	}

	/** 每條規則補上產品與 CVE；只有規則目錄裡的 vpatch 規則有值。rows 與 IP 查詢共用，所以在這裡補 */
	@SuppressWarnings("unchecked")
	private List<Map<String, Object>> withProducts(List<Map<String, Object>> records) {
		Map<String, WafRuleCatalog.Rule> catalog = readCatalog();
		for (Map<String, Object> record : records) {
			for (Map<String, Object> rule : (List<Map<String, Object>>) record.get("rules")) {
				WafRuleCatalog.Rule known = catalog.get(rule.get("ruleName"));
				boolean vpatch = known != null && WafRuleCatalog.SOURCE_VPATCH.equals(known.source());
				rule.put("product", vpatch ? WafRuleCatalog.productOf(known.label()) : null);
				rule.put("cves", vpatch && known.cves() != null ? known.cves() : List.of());
			}
		}
		return records;
	}

	/** 規則目錄，以規則名稱為 key；讀不到時是空的 */
	private Map<String, WafRuleCatalog.Rule> readCatalog() {
		try {
			WafRuleCatalog.Catalog catalog = wafTuningService.catalog();
			return catalog == null ? Collections.emptyMap() : catalog.byKey();
		} catch (RuntimeException e) {
			logger.warn("waf hints: rule catalog unreadable: {}", e.getClass().getSimpleName());
			return Collections.emptyMap();
		}
	}

	/** 只接受 WafCategories.ALL 內的類別，其他當成不篩 */
	static String knownCategory(String category) {
		String c = StrUtil.trimToNull(category);
		return c != null && WafCategories.ALL.contains(c) ? c : null;
	}

	/** 只接受 block、log，其他當成不篩 */
	static String knownAction(String action) {
		String a = StrUtil.trimToNull(action);
		return WafEventService.ACTION_BLOCK.equals(a) || WafEventService.ACTION_LOG.equals(a) ? a : null;
	}

	/** 給畫面的列：事件欄位加上 rules；合併用的 eventKey、查詢用的 ipKey 與 categories 不輸出 */
	public static List<Map<String, Object>> rows(List<WafEventService.Row> rows) {
		List<Map<String, Object>> list = new ArrayList<>();
		for (WafEventService.Row row : rows) {
			WafEvent e = row.event();
			Map<String, Object> item = new LinkedHashMap<>();
			item.put("id", e.getId());
			item.put("eventTime", e.getEventTime());
			item.put("ip", e.getIp());
			item.put("country", e.getCountry());
			item.put("host", e.getHost());
			item.put("method", e.getMethod());
			item.put("uri", e.getUri());
			item.put("userAgent", e.getUserAgent());
			item.put("ruleSource", e.getRuleSource());
			item.put("action", e.getAction());
			item.put("message", e.getMessage());
			List<Map<String, Object>> rules = new ArrayList<>();
			for (WafEventRule r : row.rules()) {
				Map<String, Object> rule = new LinkedHashMap<>();
				rule.put("ruleName", r.getRuleName());
				rule.put("ruleSource", r.getRuleSource());
				rule.put("category", r.getCategory());
				rule.put("message", r.getMessage());
				rules.add(rule);
			}
			item.put("rules", rules);
			list.add(item);
		}
		return list;
	}
}
