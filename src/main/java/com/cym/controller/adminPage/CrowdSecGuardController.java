package com.cym.controller.adminPage;

import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.function.LongSupplier;
import java.util.function.Predicate;
import java.util.function.Supplier;

import org.noear.snack4.Feature;
import org.noear.snack4.ONode;
import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ModelAndView;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.AppFilter;
import com.cym.model.Admin;
import com.cym.model.Server;
import com.cym.service.BlockedRequestLogReader;
import com.cym.service.CrowdSecClient;
import com.cym.service.CrowdSecTargetService;
import com.cym.service.CrowdSecWhitelistService;
import com.cym.service.GeoLookup;
import com.cym.service.HttpServerSelector;
import com.cym.service.IpLookupService;
import com.cym.service.OperateLogService;
import com.cym.service.RemoteService;
import com.cym.service.ServerService;
import com.cym.service.WafEventService;
import com.cym.utils.BaseController;
import com.cym.utils.IpMatch;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** 「CrowdSec 防護」頁：IP 查詢、最近被擋下的 IP、封鎖名單、手動封鎖／解除、加入白名單 */
@Controller
@Mapping("/adminPage/crowdsecGuard")
public class CrowdSecGuardController extends BaseController {
	private static final Logger logger = LoggerFactory.getLogger(CrowdSecGuardController.class);
	static final int MAX_MINUTES = 7 * 24 * 60;
	/** IP 查詢一併列出這個 IP 最近的 WAF 事件，最多幾筆 */
	static final int RECENT_WAF_EVENTS = 10;
	/** 社群名單整份抓回後快取多久；本機封鎖不快取 */
	static final long COMMUNITY_CACHE_MS = 60_000;
	/** 寫進操作日誌的 IP／網段、封鎖時長、原因最多幾個字元 */
	static final int LOG_VALUE_MAX = 64;
	static final int LOG_REASON_MAX = 200;

	private record CachedBans(long at, JSONArray list) {
	}

	LongSupplier clock = System::currentTimeMillis;
	private volatile CachedBans communityBans;

	@Inject
	IpLookupService ipLookupService;
	@Inject
	CrowdSecClient crowdSecClient;
	@Inject
	CrowdSecWhitelistService crowdSecWhitelistService;
	@Inject
	CrowdSecController crowdSecController;
	@Inject
	CrowdSecTargetService crowdSecTargetService;
	@Inject
	OperateLogService operateLogService;
	@Inject
	ServerService serverService;
	@Inject
	WafEventService wafEventService;
	@Inject
	GeoLookup geoLookup;

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView) {
		modelAndView.view("/adminPage/crowdsecGuard/index.html");
		return modelAndView;
	}

	/** activeHttp 為 true 時只列啟用的 HTTP 站台（「最近被擋下的 IP」的站台篩選：停用與 TCP／UDP 站台不會有紀錄） */
	@Mapping("servers")
	public JsonResult servers(Boolean activeHttp) {
		List<Server> servers = Boolean.TRUE.equals(activeHttp) ? activeHttpServers(serverService.getListByProxyType(new String[] { "0" }))
				: sqlHelper.findAll(Server.class);
		List<Map<String, String>> list = new ArrayList<>();
		for (Server s : servers) {
			Map<String, String> row = new LinkedHashMap<>();
			row.put("id", s.getId());
			row.put("name", serverLabel(s));
			list.add(row);
		}
		return renderSuccess(list);
	}

	static List<Server> activeHttpServers(List<Server> httpServers) {
		return httpServers.stream().filter(s -> s != null && Boolean.TRUE.equals(s.getEnable())).toList();
	}

	/** serverName 為空時用說明（descr） */
	static String serverLabel(Server s) {
		return StrUtil.isNotBlank(s.getServerName()) ? s.getServerName() : StrUtil.nullToEmpty(s.getDescr());
	}

	@Mapping("ipLookup")
	public JsonResult ipLookup(String ip) {
		if (!IpMatch.isSingleIp(ip)) {
			return renderError(m.get("crowdsecGuardStr.invalidIp"));
		}
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("result", ipLookupService.lookup(ip));
		Map<String, String> names = new HashMap<>();
		for (Server s : sqlHelper.findAll(Server.class)) {
			names.put(s.getId(), serverLabel(s));
		}
		obj.put("serverNames", names);
		RecentWafEvents recent = recentWafEvents(() -> wafEventService.recentForIp(ip, RECENT_WAF_EVENTS));
		obj.put("wafEvents", recent.rows());
		obj.put("wafEventsFailed", recent.failed());
		return renderSuccess(obj);
	}

	/** failed 為 true 表示讀取失敗（rows 為空），不是沒有事件 */
	record RecentWafEvents(List<Map<String, Object>> rows, boolean failed) {
	}

	/** 最近的 WAF 事件查詢失敗時回空清單並標記失敗，不影響 IP 查詢的主結果 */
	static RecentWafEvents recentWafEvents(Supplier<List<WafEventService.Row>> query) {
		try {
			return new RecentWafEvents(WafEventController.rows(query.get()), false);
		} catch (RuntimeException e) {
			logger.warn("waf recent events failed: {}", e.getClass().getSimpleName());
			return new RecentWafEvents(List.of(), true);
		}
	}

	@Mapping("blocked")
	public JsonResult blocked(String serverId, Integer minutes) {
		int span = minutes == null || minutes <= 0 ? 60 : Math.min(minutes, MAX_MINUTES);
		List<Server> httpServers = serverService.getListByProxyType(new String[] { "0" });
		Predicate<String> filter = null;
		boolean includeNoHost = false;
		if (StrUtil.isNotBlank(serverId)) {
			filter = hostFilter(httpServers, serverId);
			includeNoHost = includeNoHost(httpServers, serverId);
		}
		Path log = Path.of(homeConfig.home, "log", "access.log");
		BlockedRequestLogReader.Result r = readBlocked(log, filter, includeNoHost, Instant.now().minusSeconds(span * 60L));
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("rows", blockedRows(r.rows(), httpServers, requestCountry(geoLookup::country)));
		obj.put("hostSupported", r.hostSupported());
		obj.put("coverFrom", r.coverFrom() == null ? null : r.coverFrom().toEpochMilli());
		obj.put("coverTo", r.coverTo() == null ? null : r.coverTo().toEpochMilli());
		obj.put("truncated", r.truncated());
		obj.put("readable", r.readable());
		obj.put("rowsTruncated", r.rowsTruncated());
		obj.put("maxRows", BlockedRequestLogReader.MAX_ROWS);
		return renderSuccess(obj);
	}

	/**
	 * 選了某個站台時的 host 篩選：依 nginx 選 server 的規則（{@link HttpServerSelector}），只留這個站台在候選站台內的 host
	 * （同名等分不出站台的 host，每個候選站台都列出）。
	 * 站台不存在、停用、不是 HTTP 站台，或沒有任何 host 會落到它（沒有可比對的名稱也不是預設站台）時，一行都不符合。
	 */
	static Predicate<String> hostFilter(List<Server> httpServers, String serverId) {
		HttpServerSelector selector = new HttpServerSelector(httpServers);
		return host -> selector.candidates(host).contains(serverId);
	}

	/** 沒有 Host 的請求算不算這個站台：它是某個 listen 端點的預設站台時算 */
	static boolean includeNoHost(List<Server> httpServers, String serverId) {
		return new HttpServerSelector(httpServers).defaultCandidates().contains(serverId);
	}

	/**
	 * 回傳給畫面的行。host 在同一優先層級有多個候選站台時（{@link HttpServerSelector#candidates}），
	 * ambiguous 為 true，candidates 列出候選站台名稱（名稱後附 listen，區分同名站台；名稱與說明都空白時用站台 id）；
	 * 其他行 ambiguous 為 false、不帶 candidates。
	 * 每行另帶 country（大寫國家代碼，查不到或查詢丟例外時為 null，不影響其他欄位）。
	 */
	static List<Map<String, Object>> blockedRows(List<BlockedRequestLogReader.Row> rows, List<Server> httpServers,
			Function<String, String> ipCountry) {
		HttpServerSelector selector = new HttpServerSelector(httpServers);
		Map<String, String> labels = new HashMap<>();
		for (Server s : httpServers) {
			if (s != null) {
				String label = StrUtil.blankToDefault(serverLabel(s), s.getId());
				labels.put(s.getId(), StrUtil.isBlank(s.getListen()) ? label : label + " (" + s.getListen().trim() + ")");
			}
		}
		List<Map<String, Object>> list = new ArrayList<>();
		for (BlockedRequestLogReader.Row row : rows) {
			Map<String, Object> item = new LinkedHashMap<>();
			item.put("ip", row.ip());
			item.put("country", decisionCountry("Ip", row.ip(), ipCountry));
			item.put("host", row.host());
			item.put("count", row.count());
			item.put("lastTime", row.lastTime().toEpochMilli());
			item.put("statuses", row.statuses());
			List<String> ids = selector.candidates(row.host());
			item.put("ambiguous", ids.size() > 1);
			if (ids.size() > 1) {
				item.put("candidates", ids.stream().map(id -> labels.getOrDefault(id, id)).toList());
			}
			list.add(item);
		}
		return list;
	}

	/**
	 * 讀被擋下的請求。hostFilter 為 null 表示不篩站台；篩選時沒有 host 的行不算，
	 * 涵蓋時間、hostSupported、truncated 仍依整份日誌回傳。
	 */
	static BlockedRequestLogReader.Result readBlocked(Path log, Predicate<String> hostFilter, Instant since) {
		return readBlocked(log, hostFilter, false, since);
	}

	/** 同 {@link #readBlocked(Path, Predicate, Instant)}，另可讓篩站台時有站台欄位但值為空的行計入 */
	static BlockedRequestLogReader.Result readBlocked(Path log, Predicate<String> hostFilter, boolean includeNoHost, Instant since) {
		return BlockedRequestLogReader.readMatching(log, BlockedRequestLogReader.DEFAULT_MAX_BYTES, hostFilter, includeNoHost, since);
	}

	@Mapping("bans")
	public JsonResult bans(String scope, String q, Integer page, Integer limit) {
		if (!crowdSecClient.canRead()) {
			return renderError(m.get("crowdsecStr.bouncerKeyNotConfigured"));
		}
		boolean community = "community".equals(scope);
		int size = limit == null || limit <= 0 ? 20 : Math.min(limit, 200);
		int curr = page == null || page <= 0 ? 1 : page;
		try {
			JSONArray all = bansOf(community);
			Map<String, Long> created = community ? Map.of() : createdTimes();
			return renderSuccess(bansPage(all, created, q, curr, size, community, requestCountry(geoLookup::country)));
		} catch (CrowdSecClient.LapiUnavailableException e) {
			logger.warn("crowdsec bans unreachable: {}", e.getMessage());
			return renderError(m.get("crowdsecStr.statusUnreachable"));
		} catch (CrowdSecClient.NotConfiguredException e) {
			return renderError(m.get("crowdsecStr.bouncerKeyNotConfigured"));
		} catch (Exception e) {
			logger.warn("crowdsec bans failed: {}", e.getMessage());
			return renderError(m.get("crowdsecStr.error"));
		}
	}

	/** 封鎖名單；社群名單在 COMMUNITY_CACHE_MS 內沿用上次抓回的結果 */
	private JSONArray bansOf(boolean community) {
		if (!community) {
			return parseBans(crowdSecClient.listBansRaw(false));
		}
		long now = clock.getAsLong();
		CachedBans cached = communityBans;
		if (cached != null && now >= cached.at() && now - cached.at() < COMMUNITY_CACHE_MS) {
			return cached.list();
		}
		JSONArray list = parseBans(crowdSecClient.listBansRaw(true));
		communityBans = new CachedBans(now, list);
		return list;
	}

	/** LAPI 的 decisions 回應轉陣列：空白或 null（沒有任何 decision）為空陣列；不是 JSON 陣列丟 IllegalStateException */
	public static JSONArray parseBans(String body) {
		if (StrUtil.isBlank(body) || "null".equalsIgnoreCase(body.trim())) {
			return new JSONArray();
		}
		if (!JSONUtil.isTypeJSONArray(body)) {
			throw new IllegalStateException("crowdsec decisions: response is not a JSON array");
		}
		return JSONUtil.parseArray(body);
	}

	/**
	 * 篩選並分頁。q 是單一 IP 時只認 IP 相同或網段涵蓋（不做子字串，免得 192.0.2.1 帶出 192.0.2.10）；
	 * 其他 q 是 value 的子字串。
	 * 每筆補上 createdAt（created 沒有該 decision id 時為 null）；只對回傳的當頁每筆補上 country。
	 */
	static Map<String, Object> bansPage(JSONArray all, Map<String, Long> created, String q, int curr, int size,
			boolean community, Function<String, String> ipCountry) {
		String needle = StrUtil.trimToEmpty(q);
		boolean singleIp = IpMatch.isSingleIp(needle);
		List<Map<String, Object>> filtered = new ArrayList<>();
		for (int i = 0; i < all.size(); i++) {
			JSONObject o = all.getJSONObject(i);
			if (o == null) {
				continue;
			}
			String value = o.getStr("value", "");
			boolean match = needle.isEmpty() || (singleIp ? IpMatch.contains(value, needle) : value.contains(needle));
			if (!match) {
				continue;
			}
			Map<String, Object> row = new LinkedHashMap<>(o);
			row.put("createdAt", created.get(String.valueOf(o.get("id"))));
			filtered.add(row);
		}
		int from = (int) Math.min((long) (Math.max(curr, 1) - 1) * size, filtered.size());
		Map<String, Object> obj = new LinkedHashMap<>();
		List<Map<String, Object>> records = new ArrayList<>(filtered.subList(from, Math.min(from + size, filtered.size())));
		for (Map<String, Object> row : records) {
			row.put("country", decisionCountry(String.valueOf(row.get("scope")), String.valueOf(row.get("value")), ipCountry));
		}
		obj.put("records", records);
		obj.put("count", filtered.size());
		obj.put("createdAvailable", !community && !created.isEmpty());
		return obj;
	}

	/**
	 * decision 的國家代碼（大寫）：Ip 用 ipCountry 查；Country 值為兩碼字母時取該值；其他 scope 或查不到、查詢丟例外為 null。
	 */
	static String decisionCountry(String scope, String value, Function<String, String> ipCountry) {
		try {
			if ("ip".equalsIgnoreCase(scope)) {
				String code = ipCountry.apply(value);
				return StrUtil.isBlank(code) ? null : code.trim().toUpperCase(java.util.Locale.ROOT);
			}
			if ("country".equalsIgnoreCase(scope) && value != null && value.trim().matches("[A-Za-z]{2}")) {
				return value.trim().toUpperCase(java.util.Locale.ROOT);
			}
		} catch (RuntimeException e) {
			logger.debug("crowdsec country lookup failed: {}", e.getClass().getSimpleName());
		}
		return null;
	}

	/** decision id → alert created_at（毫秒）；沒有 machine 憑證或失敗回空 Map，畫面顯示「—」 */
	private Map<String, Long> createdTimes() {
		if (!crowdSecClient.isConfigured()) {
			return new HashMap<>();
		}
		try {
			return createdTimesOf(CrowdSecClient.parseArray(crowdSecClient.activeDecisionAlertsRaw()));
		} catch (Exception e) {
			logger.debug("crowdsec created times unavailable: {}", e.getMessage());
			return new HashMap<>();
		}
	}

	/** alerts 的 decisions[].id → 該 alert 的 created_at（毫秒）；沒有 decisions 或 created_at 無法解析的 alert 略過 */
	static Map<String, Long> createdTimesOf(JSONArray alerts) {
		Map<String, Long> map = new HashMap<>();
		for (int i = 0; i < alerts.size(); i++) {
			JSONObject a = alerts.getJSONObject(i);
			JSONArray ds = a == null ? null : a.getJSONArray("decisions");
			if (ds == null) {
				continue;
			}
			long at;
			try {
				at = Instant.parse(a.getStr("created_at")).toEpochMilli();
			} catch (RuntimeException e) {
				continue;
			}
			for (int j = 0; j < ds.size(); j++) {
				JSONObject d = ds.getJSONObject(j);
				if (d != null && d.get("id") != null) {
					map.put(String.valueOf(d.get("id")), at);
				}
			}
		}
		return map;
	}

	/** 手動封鎖：驗證與寫入沿用 CrowdSecController.addDecision（同一套 CIDR／duration 規則） */
	@Mapping("ban")
	public JsonResult ban(String ip, String duration, String reason) {
		JsonResult r = crowdSecController.addDecision(ip, duration, reason);
		if (r.isSuccess()) {
			operateLogService.addLog("", banLogText(ip, duration, reason), getAdmin().getName());
		}
		return r;
	}

	/** 封鎖成功的操作日誌文字，單筆封鎖與 CrowdSecTargetService 共用 */
	public static String banLogText(String value, String duration, String reason) {
		String why = logText(reason, LOG_REASON_MAX);
		return "[CrowdSec] ban " + logText(value, LOG_VALUE_MAX) + " "
				+ logText(StrUtil.blankToDefault(duration, "4h"), LOG_VALUE_MAX) + (why.isEmpty() ? "" : " (" + why + ")");
	}

	/** 批次封鎖／放行的預覽：action 為 ban／allow，targets 一行一個 IP 或網段；只列會變更的項目，不寫入 */
	@Mapping("targets/preview")
	public JsonResult targetsPreview(String action, String targets) {
		try {
			JsonResult result = renderSuccess(crowdSecTargetService.preview(action, targets));
			// snack4 預設丟掉值為 null 的鍵；invalidLine 要保留鍵，所以自己寫出 null
			Context ctx = Context.current();
			if (ctx != null) {
				ctx.outputAsJson(ONode.serialize(result, Feature.Write_Nulls));
				ctx.setRendered(true);
			}
			return result;
		} catch (RuntimeException e) {
			return targetsError(e);
		}
	}

	/** 批次封鎖／放行：逐項執行，回成功與失敗的項目；輸入有誤時整批不做 */
	@Mapping("targets/apply")
	public JsonResult targetsApply(String action, String targets, String duration, String reason) {
		Admin admin = getAdmin();
		try {
			return renderSuccess(crowdSecTargetService.apply(action, targets, duration, reason, admin.getName(),
					superAdmin(admin)));
		} catch (RuntimeException e) {
			return targetsError(e);
		}
	}

	/**
	 * session 有 admin 時看它是不是超管。沒有時，請求帶 creditKey 參數就要操作者角色標頭是 true、
	 * 這把 creditKey 的帳號也是超管；角色只看標頭，不看其他請求參數，也不用 getAdmin()，它會先看 token 標頭。
	 * 其餘照 getAdmin()（沒有 Context 時同）
	 */
	private boolean superAdmin(Admin current) {
		Context ctx = Context.current();
		Admin login = ctx == null ? null : (Admin) ctx.session("admin");
		if (login != null) {
			return RemoteService.isSuperAdmin(login);
		}
		String creditKey = ctx == null ? null : ctx.param("creditKey");
		if (creditKey != null) {
			return "true".equals(ctx.header(AppFilter.OPERATOR_SUPER_HEADER))
					&& RemoteService.isSuperAdmin(adminService.getByCreditKey(creditKey));
		}
		return RemoteService.isSuperAdmin(current);
	}

	/** targets 兩個端點的錯誤回應；過量時 status 是專用代碼，呼叫端才能和其他錯誤分開 */
	private JsonResult targetsError(RuntimeException e) {
		JsonResult result = renderError(crowdSecTargetService.errorText(e));
		if (CrowdSecTargetService.TOO_MANY_TARGETS.equals(e.getMessage())) {
			result.setStatus(CrowdSecTargetService.TOO_MANY_TARGETS);
		}
		return result;
	}

	/** 解除封鎖；操作日誌的 IP／網段是刪除前依 decision id 從 LAPI 查到的值，查不到時留空 */
	@Mapping("unban")
	public JsonResult unban(String decisionId) {
		String value = banValue(decisionId);
		JsonResult r = crowdSecController.deleteDecision(decisionId);
		if (r.isSuccess()) {
			operateLogService.addLog("", "[CrowdSec] unban " + logText(value, LOG_VALUE_MAX) + " (decision "
					+ logText(decisionId, LOG_VALUE_MAX) + ")", getAdmin().getName());
		}
		return r;
	}

	/** 本機封鎖名單中這個 decision id 的 value；沒設定、查詢失敗或找不到回空字串 */
	private String banValue(String decisionId) {
		if (StrUtil.isBlank(decisionId) || !crowdSecClient.canRead()) {
			return "";
		}
		try {
			return valueOfDecision(CrowdSecClient.parseArray(crowdSecClient.listBansRaw(false)), decisionId);
		} catch (RuntimeException e) {
			logger.debug("crowdsec decision value unavailable: {}", e.getMessage());
			return "";
		}
	}

	static String valueOfDecision(JSONArray decisions, String decisionId) {
		String id = StrUtil.trimToEmpty(decisionId);
		for (int i = 0; i < decisions.size(); i++) {
			JSONObject o = decisions.getJSONObject(i);
			if (o != null && id.equals(String.valueOf(o.get("id")))) {
				return o.getStr("value", "");
			}
		}
		return "";
	}

	/** 寫進操作日誌的文字：換行與其他控制字元換成空白，去頭尾空白，超過 max 個字元截斷並加「…」 */
	static String logText(String text, int max) {
		String clean = StrUtil.nullToEmpty(text).replaceAll("\\p{Cntrl}+", " ").trim();
		return clean.length() <= max ? clean : clean.substring(0, max) + "…";
	}

	@Mapping("whitelist")
	public JsonResult whitelist(String ip) {
		if (!IpMatch.isSingleIp(ip)) {
			return renderError(m.get("crowdsecGuardStr.invalidIp"));
		}
		return renderSuccess(crowdSecWhitelistService.whitelist(ip, getAdmin().getName()));
	}

	static Function<String, String> requestCountry(Function<String, GeoLookup.Country> countryOf) {
		// 逐列處理時只在本次請求內略過不可用的資料庫。查無記錄不影響下一列。
		return new Function<>() {
			private boolean unavailable;

			@Override
			public String apply(String ip) {
				if (unavailable || !IpMatch.isSingleIp(ip)) {
					return null;
				}
				GeoLookup.Country result = countryOf.apply(ip);
				unavailable = !result.available();
				return unavailable ? null : result.code();
			}
		};
	}
}
