package com.cym.service;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Init;
import org.noear.solon.annotation.Inject;

import com.cym.config.SQLConstants;
import com.cym.model.Server;
import com.cym.model.WafEvent;
import com.cym.model.WafEventRule;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.bean.Sort.Direction;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.JdbcTemplate;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.sqlhelper.utils.WafEventWriter;
import com.cym.sqlhelper.utils.WafSiteQuery;
import com.cym.sqlhelper.utils.WafSiteQuery.ReadBudget;
import com.cym.utils.IpMatch;

import cn.hutool.core.util.StrUtil;

/**
 * WAF 事件（E-394）：存入同步來的命中、依站台／類別／結果／IP／期間查詢、清理。
 * 時間欄位存 epoch 毫秒；SqlHelper 欄位都是 TEXT，13 位數字的字串比較與數值比較結果相同。
 */
@Component
public class WafEventService {
	public static final String ACTION_BLOCK = "block";
	public static final String ACTION_LOG = "log";
	/** 處理提示的代碼（E-947） */
	public static final String HINT_SUGGEST_BAN = "suggestBan";
	public static final String HINT_FALSE_POSITIVE = "falsePositive";
	public static final String HINT_ALREADY_BANNED = "alreadyBanned";
	public static final String HINT_NO_ACTION = "noAction";
	public static final String HINT_LOGGED = "logged";
	/** 兩個門檻的計數窗口：事件時間往前 24 小時，含兩端 */
	public static final long HINT_WINDOW_MS = 86_400_000L;
	/** 同一個 IP 在窗口內被擋下幾筆就建議封鎖 */
	private static final int SUGGEST_BAN_EVENTS = 10;
	/** 同一條規則在同一網址擋下幾個不同 IP 就可能是誤擋 */
	private static final int FALSE_POSITIVE_IPS = 5;
	static final long DAY_MS = 86_400_000L;
	static final int ID_CHUNK = 500;
	/** blockCountsSince 一次查幾個封鎖過的 IP；每個 IP 是一段 OR 條件，SQLite 的運算式深度上限是 1000 */
	static final int BANNED_CHUNK = 200;
	static final int MAX_LIMIT = 200;
	static final int MAX_DAYS = 3650;
	static final int MAX_PAGE = 100_000;
	/** 首頁儀表板一次最多取的事件數 */
	static final int DASHBOARD_LIMIT = 50_000;
	/** 首頁儀表板用到的欄位 */
	private static final List<String> DASHBOARD_COLUMNS = List.of("id", "eventTime", "ip", "ipKey", "country", "host", "categories");

	@Inject
	SqlHelper sqlHelper;
	@Inject
	GeoLookup geoLookup;
	@Inject
	JdbcTemplate jdbcTemplate;
	@Inject
	WafTuningService wafTuningService;
	@Inject
	WafSiteQuery wafSiteQuery;

	Function<String, String> countryOf;
	/** 資料表裡出現過的不重複 host；參數是起算時間（epoch 毫秒），null 表示不限 */
	Function<Long, List<String>> distinctHosts;
	int dashboardLimit = DASHBOARD_LIMIT;

	/** 依條件與排序取前 limit 筆事件，不計總數 */
	interface LimitedQuery {
		List<WafEvent> find(ConditionAndWrapper conditions, Sort sort, int limit);
	}

	LimitedQuery limitedEvents;

	@Init
	public void init() {
		countryOf = ip -> geoLookup.country(ip).code();
		limitedEvents = this::queryDashboardColumns;
	}

	/** 只選儀表板用到的欄位，依條件與排序取前 limit 筆，不跑 COUNT */
	private List<WafEvent> queryDashboardColumns(ConditionAndWrapper conditions, Sort sort, int limit) {
		String q = SQLConstants.SUFFIX;
		List<String> values = new ArrayList<>();
		List<String> columns = DASHBOARD_COLUMNS.stream().map(c -> q + StrUtil.toUnderlineCase(c) + q).toList();
		String sql = "SELECT " + String.join(",", columns) + " FROM " + q + "waf_event" + q + " WHERE " + conditions.build(values)
				+ sort + SQLConstants.cutPage(1, limit);
		return sqlHelper.buildObjects(jdbcTemplate.queryForList(sql, values.toArray()), WafEvent.class);
	}

	/** SELECT DISTINCT host 直接查資料表，起算時間以參數綁定 */
	private List<String> queryDistinctHosts(Connection conn, Long from, ReadBudget budget) throws SQLException {
		String sql = "SELECT DISTINCT host FROM waf_event WHERE host IS NOT NULL"
				+ (from == null ? "" : " AND event_time >= ?");
		try (PreparedStatement stmt = conn.prepareStatement(sql); var watch = budget.watch(stmt)) {
			if (from != null) {
				stmt.setString(1, from.toString());
			}
			try (ResultSet rows = stmt.executeQuery()) {
				List<String> hosts = new ArrayList<>();
				while (rows.next()) {
					hosts.add(rows.getString(1));
				}
				return hosts;
			}
		}
	}

	/** 查詢條件：serverId／category／action／ip 空白表示不篩；days 為 null 或 0 表示不限期間（保留期內全部） */
	public record Query(String serverId, String category, String action, String ip, Integer days, int page, int limit) {
	}

	/** 一個事件與它命中的規則 */
	public record Row(WafEvent event, List<WafEventRule> rules) {
	}

	public record Result(List<Row> rows, long count) {
	}

	/** 同一個請求：IP、方法、網址、秒都相同 */
	static String eventKey(WafAlertParser.Hit h) {
		return eventKey(h, 0);
	}

	/** 同一個請求在前後幾秒的事件鍵 */
	private static String eventKey(WafAlertParser.Hit h, long offset) {
		return h.ip() + "|" + StrUtil.nullToEmpty(h.method()) + "|" + StrUtil.nullToEmpty(h.uri()) + "|"
				+ (h.time().getEpochSecond() + offset);
	}

	/**
	 * 去重鍵：alert id 加建立時間（秒）。
	 */
	static String alertKey(WafAlertParser.Hit h) {
		return h.alertId() + "@" + h.time().getEpochSecond();
	}

	/**
	 * 一輪同步共用的有效規則設定（E-501）：第一次真的有新 alert 要合併時才讀，之後各批拿到同一份 Map。
	 * 每分鐘的同步大多沒有新命中，不必讀規則設定與規則目錄。
	 */
	public static final class RuleSnapshot {
		private final Supplier<Map<String, String>> loader;
		private Map<String, String> value;

		private RuleSnapshot(Supplier<Map<String, String>> loader, Map<String, String> value) {
			this.loader = loader;
			this.value = value;
		}

		public static RuleSnapshot of(Map<String, String> effective) {
			return new RuleSnapshot(null, Objects.requireNonNull(effective));
		}

		public static RuleSnapshot lazy(Supplier<Map<String, String>> loader) {
			return new RuleSnapshot(Objects.requireNonNull(loader), null);
		}

		public synchronized boolean loaded() {
			return value != null;
		}

		public synchronized Map<String, String> get() {
			if (value == null) {
				value = Objects.requireNonNull(loader.get());
			}
			return value;
		}
	}

	/** 讀目前有效的規則設定，留到第一次需要時 */
	public RuleSnapshot ruleSnapshot() {
		return RuleSnapshot.lazy(() -> wafTuningService == null ? Map.of() : wafTuningService.effectiveActions());
	}

	/**
	 * 存入一批命中，回新增的事件數。已存過的 alert（alertKey）跳過（重疊拉取、翻頁重複都會遇到）；
	 * 同一個請求的 vpatch 與 CRS alert 併成一個事件（也併進先前已存的同一個請求），兩者差一秒也算同一個請求。
	 * 結果依存入當下的規則設定判斷；整批在一個交易內寫入（{@link #storeBatch(List, RuleSnapshot)}）。
	 */
	public synchronized int store(List<WafAlertParser.Hit> hits) {
		return storeBatch(hits, ruleSnapshot());
	}

	/** 以已擷取的規則設定存入一批（同步器交付一批用） */
	public synchronized int storeBatch(List<WafAlertParser.Hit> hits, Map<String, String> effective) {
		return storeBatch(hits, RuleSnapshot.of(effective));
	}

	/**
	 * 存入一批（E-501）：已存 alert 查重、事件查找、事件新增／更新與規則新增在同一個交易、同一條連線內完成，
	 * 任一步失敗整批 rollback、拋出例外，不回成功筆數；同一批重播會補齊。
	 * 規則設定還沒讀過且有新 alert 時，先結束（rollback，只做過查詢）這個交易、在交易外讀設定，再重做一次，
	 * 交易進行中不向連線池借第二條連線。
	 */
	public synchronized int storeBatch(List<WafAlertParser.Hit> hits, RuleSnapshot rules) {
		if (hits.isEmpty()) {
			return 0;
		}
		if (jdbcTemplate == null) {
			try {
				return write(new SqlHelperStore(), hits, rules, false);
			} catch (RuntimeException e) {
				throw e;
			} catch (Exception e) {
				throw new RuntimeException(e);
			}
		}
		while (true) {
			try {
				return jdbcTemplate.inTransaction(c -> write(new JdbcStore(new WafEventWriter(c, sqlHelper, ids)), hits, rules, true));
			} catch (RuleSettingsNeeded e) {
				rules.get();
			}
		}
	}

	/** 測試可換成固定的 id 來源；null 時用 SqlHelper 的 SnowFlake */
	Supplier<String> ids;

	/** 交易中需要還沒讀過的規則設定：先 rollback，在交易外讀完再重做 */
	private static final class RuleSettingsNeeded extends RuntimeException {
		private static final long serialVersionUID = 1L;

		RuleSettingsNeeded() {
			super(null, null, false, false);
		}
	}

	/** 一批的資料存取：正式環境走同一條 Connection（JdbcStore），沒有 JdbcTemplate 的單元測試走 SqlHelper */
	private interface BatchStore {
		Set<String> existingAlertIds(List<String> alertIds) throws Exception;

		Map<String, WafEvent> findEvents(List<String> keys) throws Exception;

		/** 這些事件的規則列記下的 alertKey：事件 id → alertKey */
		Map<String, Set<String>> alertIdsOf(List<String> eventIds) throws Exception;

		void insertEvents(List<WafEvent> events) throws Exception;

		void insertRules(List<WafEventRule> rules) throws Exception;

		void updateEvents(List<WafEvent> events) throws Exception;
	}

	private record JdbcStore(WafEventWriter writer) implements BatchStore {
		public Set<String> existingAlertIds(List<String> alertIds) throws Exception {
			return writer.existingAlertIds(alertIds);
		}

		public Map<String, WafEvent> findEvents(List<String> keys) throws Exception {
			return writer.findEvents(keys);
		}

		public Map<String, Set<String>> alertIdsOf(List<String> eventIds) throws Exception {
			return writer.alertIdsOf(eventIds);
		}

		public void insertEvents(List<WafEvent> events) throws Exception {
			// 先分配 id：規則要引用
			for (WafEvent e : events) {
				e.setId(writer.newId());
			}
			writer.insertEvents(events);
		}

		public void insertRules(List<WafEventRule> rules) throws Exception {
			writer.insertRules(rules);
		}

		public void updateEvents(List<WafEvent> events) throws Exception {
			writer.updateEvents(events);
		}
	}

	private final class SqlHelperStore implements BatchStore {
		public Set<String> existingAlertIds(List<String> ids) {
			Set<String> found = new HashSet<>();
			for (int i = 0; i < ids.size(); i += ID_CHUNK) {
				List<String> chunk = ids.subList(i, Math.min(i + ID_CHUNK, ids.size()));
				found.addAll(sqlHelper.findPropertiesByQuery(new ConditionAndWrapper().in("alertId", chunk), WafEventRule.class, "alertId"));
			}
			return found;
		}

		public Map<String, WafEvent> findEvents(List<String> keys) {
			Map<String, WafEvent> byKey = new LinkedHashMap<>();
			for (int i = 0; i < keys.size(); i += ID_CHUNK) {
				for (WafEvent e : sqlHelper.findListByQuery(new ConditionAndWrapper().in("eventKey", keys.subList(i, Math.min(i + ID_CHUNK, keys.size()))),
						WafEvent.class)) {
					byKey.putIfAbsent(e.getEventKey(), e);
				}
			}
			return byKey;
		}

		public Map<String, Set<String>> alertIdsOf(List<String> eventIds) {
			Map<String, Set<String>> byEvent = new LinkedHashMap<>();
			for (int i = 0; i < eventIds.size(); i += ID_CHUNK) {
				for (WafEventRule r : sqlHelper.findListByQuery(
						new ConditionAndWrapper().in("eventId", eventIds.subList(i, Math.min(i + ID_CHUNK, eventIds.size()))), WafEventRule.class)) {
					byEvent.computeIfAbsent(r.getEventId(), k -> new LinkedHashSet<>()).add(r.getAlertId());
				}
			}
			return byEvent;
		}

		public void insertEvents(List<WafEvent> events) {
			events.forEach(sqlHelper::insert);
		}

		public void insertRules(List<WafEventRule> rules) {
			rules.forEach(sqlHelper::insert);
		}

		public void updateEvents(List<WafEvent> events) {
			events.forEach(sqlHelper::updateById);
		}
	}

	/**
	 * 一批的合併：先查出已存的 alert 與事件，在記憶體依時間（同時間依輸入先後）合併完，
	 * 再依序新增事件、新增規則（規則 id 依命中與規則的順序遞增）、更新既有事件。
	 * 同一秒沒有事件時，再找前後一秒可併的事件（{@link #neighbour}）；併入後事件的鍵與時間不變（E-865）。
	 */
	private int write(BatchStore store, List<WafAlertParser.Hit> hits, RuleSnapshot rules, boolean inTransaction) throws Exception {
		Set<String> seen = store.existingAlertIds(hits.stream().map(WafEventService::alertKey).distinct().toList());
		List<WafAlertParser.Hit> fresh = new ArrayList<>();
		for (WafAlertParser.Hit h : hits) {
			if (seen.add(alertKey(h))) {
				fresh.add(h);
			}
		}
		if (fresh.isEmpty()) {
			return 0;
		}
		if (inTransaction && !rules.loaded()) {
			throw new RuleSettingsNeeded();
		}
		Map<String, String> effective = rules.get();
		fresh.sort(Comparator.comparing(WafAlertParser.Hit::time));
		Map<String, WafEvent> byKey = store.findEvents(
				fresh.stream().flatMap(h -> Stream.of(eventKey(h, -1), eventKey(h, 0), eventKey(h, 1))).distinct().toList());
		addAbsorbedSeconds(store, byKey);
		Map<String, WafEvent> created = new LinkedHashMap<>();
		Set<WafEvent> dirty = new LinkedHashSet<>();
		List<WafEventRule> ruleRows = new ArrayList<>();
		List<WafEvent> ruleOwners = new ArrayList<>();
		for (WafAlertParser.Hit h : fresh) {
			String key = eventKey(h);
			WafEvent e = byKey.get(key);
			if (e == null) {
				e = neighbour(byKey, h);
				if (e == null) {
					e = newEvent(h, key);
					created.put(key, e);
				}
				byKey.put(key, e);
			}
			// 併入前後一秒時 key 不是事件自己的鍵，以事件的鍵判斷是不是這一批新增的
			if (!created.containsKey(e.getEventKey())) {
				dirty.add(e);
			}
			merge(e, h, effective);
			for (WafAlertParser.Rule r : h.rules()) {
				WafEventRule row = new WafEventRule();
				row.setAlertId(alertKey(h));
				row.setEventTime(e.getEventTime());
				row.setRuleName(r.name());
				row.setRuleSource(r.source());
				row.setCategory(r.category());
				row.setMessage(r.message());
				ruleRows.add(row);
				ruleOwners.add(e);
			}
		}
		store.insertEvents(new ArrayList<>(created.values()));
		for (int i = 0; i < ruleRows.size(); i++) {
			ruleRows.get(i).setEventId(ruleOwners.get(i).getId());
		}
		store.insertRules(ruleRows);
		store.updateEvents(new ArrayList<>(dirty));
		return created.size();
	}

	/**
	 * 前一批已併入前後一秒的事件，讓它也以被併入那一秒的鍵找得到，同一秒後來的 alert 才會進同一個事件。
	 * 被併入的秒數不在事件上，從規則列的 alertKey 取；只有兩種來源都有的事件才可能併過。
	 */
	private static void addAbsorbedSeconds(BatchStore store, Map<String, WafEvent> byKey) throws Exception {
		Map<String, WafEvent> merged = new LinkedHashMap<>();
		for (WafEvent e : byKey.values()) {
			if (split(e.getRuleSource()).size() > 1) {
				merged.put(e.getId(), e);
			}
		}
		if (merged.isEmpty()) {
			return;
		}
		store.alertIdsOf(new ArrayList<>(merged.keySet())).forEach((eventId, alertIds) -> {
			WafEvent e = merged.get(eventId);
			String request = e.getEventKey().substring(0, e.getEventKey().lastIndexOf('|') + 1);
			for (String alertId : alertIds) {
				// 那一秒自己有事件時以它為準
				byKey.putIfAbsent(request + StrUtil.subAfter(alertId, '@', true), e);
			}
		});
	}

	/**
	 * 同一個請求在前後一秒、可以併入的事件，前一秒優先；沒有時回 null。
	 * 只併「一邊只有 vpatch、另一邊只有 CRS」：同一種來源是另一次請求，已有兩種來源的事件不再併。
	 */
	private static WafEvent neighbour(Map<String, WafEvent> byKey, WafAlertParser.Hit h) {
		Set<String> sources = h.rules().stream().map(WafAlertParser.Rule::source).collect(Collectors.toSet());
		if (sources.size() != 1) {
			return null;
		}
		for (int offset : new int[] { -1, 1 }) {
			WafEvent e = byKey.get(eventKey(h, offset));
			if (e != null) {
				List<String> other = split(e.getRuleSource());
				if (other.size() == 1 && !sources.contains(other.get(0))) {
					return e;
				}
			}
		}
		return null;
	}

	private WafEvent newEvent(WafAlertParser.Hit h, String key) {
		WafEvent e = new WafEvent();
		e.setEventKey(key);
		e.setEventTime(h.time().toEpochMilli());
		e.setIp(h.ip());
		e.setIpKey(IpMatch.canonical(h.ip()));
		e.setMethod(h.method());
		e.setUri(h.uri());
		try {
			e.setCountry(countryOf.apply(h.ip()));
		} catch (RuntimeException ex) {
			e.setCountry(null);
		}
		return e;
	}

	/** 把一個 alert 的規則與欄位併進事件：in-band 命中依規則設定判斷擋下或只記錄，其他保留原值或 log */
	static void merge(WafEvent e, WafAlertParser.Hit h, Map<String, String> effective) {
		Set<String> sources = new TreeSet<>(split(e.getRuleSource()));
		Set<String> categories = new LinkedHashSet<>(split(e.getCategories()));
		for (WafAlertParser.Rule r : h.rules()) {
			sources.add(r.source());
			categories.add(r.category());
		}
		e.setRuleSource(String.join(",", sources));
		e.setCategories("," + String.join(",", categories) + ",");
		if (h.inBand()) {
			// vpatch 設為只記錄後 alert 訊息仍是 WAF block，結果依同步當下的規則設定判斷（E-395）
			String a = WafTuningService.vpatchActionOf(h.rules().stream().map(WafAlertParser.Rule::name).toList(), effective);
			if (ACTION_BLOCK.equals(a)) {
				e.setAction(ACTION_BLOCK);
			} else if (e.getAction() == null) {
				e.setAction(ACTION_LOG);
			}
		} else if (e.getAction() == null) {
			e.setAction(ACTION_LOG);
		}
		if (e.getHost() == null) {
			e.setHost(h.host());
		}
		if (e.getUserAgent() == null) {
			e.setUserAgent(h.userAgent());
		}
		if (StrUtil.isBlank(e.getMessage())) {
			e.setMessage(h.rules().stream().map(WafAlertParser.Rule::message).filter(StrUtil::isNotBlank).findFirst().orElse(null));
		}
	}

	private static List<String> split(String csv) {
		return csv == null ? List.of() : Arrays.stream(csv.split(",")).map(String::trim).filter(s -> !s.isEmpty()).toList();
	}

	/**
	 * 查詢，新到舊。站台依 nginx 選 server 的規則判斷（與「最近被擋下的 IP」相同，{@link HttpServerSelector}）：
	 * 只留候選站台包含 serverId 的 host，serverId 是預設站台時另含沒有 Host 的事件；IP 是單一位址時等值比對（IPv6 任何寫法都相同），否則照字面比對部分字串、不分大小寫。
	 */
	@SuppressWarnings("unchecked")
	public Result list(Query q, long now, List<Server> httpServers) {
		ConditionAndWrapper c = new ConditionAndWrapper();
		Long from = fromTime(q, now);
		if (from != null) {
			c.gte("eventTime", from);
		}
		if (StrUtil.isNotBlank(q.category())) {
			c.like("categories", "," + q.category().trim() + ",");
		}
		if (StrUtil.isNotBlank(q.action())) {
			c.eq("action", q.action().trim());
		}
		if (StrUtil.isNotBlank(q.ip())) {
			String key = IpMatch.canonical(q.ip());
			if (key != null) {
				c.eq("ipKey", key);
			} else {
				c.likeLiteralIgnoreCase("ip", q.ip().trim());
			}
		}
		Page<WafEvent> page = new Page<>();
		page.setCurr(Math.max(1, Math.min(q.page(), MAX_PAGE)));
		page.setLimit(Math.max(1, Math.min(q.limit(), MAX_LIMIT)));
		if (StrUtil.isNotBlank(q.serverId())) {
			return jdbcTemplate.withConnection(conn -> wafSiteQuery.withSnapshot(conn, (temporary, budget) -> {
				List<String> hosts = hostsOf(conn, q.serverId().trim(), httpServers, from, budget);
				// 沒有 Host 的事件算進各 listen 端點的預設站台
				boolean includeNoHost = new HttpServerSelector(httpServers).defaultCandidates().contains(q.serverId().trim());
				Page<WafEvent> selected = wafSiteQuery.findPage(conn, c, newestFirst(), page, hosts, includeNoHost, temporary, budget);
				return new Result(withRules(conn, selected.getRecords(), budget), selected.getCount());
			}));
		}
		Page<WafEvent> selected = sqlHelper.findPage(c, newestFirst(), page, WafEvent.class);
		return new Result(withRules((List<WafEvent>) selected.getRecords()), selected.getCount());
	}

	/** 期間下限（epoch 毫秒）；days 為 null 或 0 以下表示不限，最多回溯 MAX_DAYS 天 */
	private static Long fromTime(Query q, long now) {
		return q.days() != null && q.days() > 0 ? now - Math.min(q.days(), MAX_DAYS) * DAY_MS : null;
	}

	/** 這個 IP 最近的事件；不是單一 IP 回空清單 */
	@SuppressWarnings("unchecked")
	public List<Row> recentForIp(String ip, int limit) {
		String key = IpMatch.canonical(ip);
		if (key == null) {
			return List.of();
		}
		Page<WafEvent> page = new Page<>();
		page.setCurr(1);
		page.setLimit(Math.max(1, Math.min(limit, MAX_LIMIT)));
		page = sqlHelper.findPage(new ConditionAndWrapper().eq("ipKey", key), newestFirst(), page, WafEvent.class);
		return withRules((List<WafEvent>) page.getRecords());
	}

	/** 一個 IP 到某個時間為止的窗口 */
	private record IpTime(String ipKey, long to) {
	}

	/** 誤擋的計數單位（同一個站台內）：同路徑、同規則 */
	private record PathRule(String path, String ruleName) {
	}

	/** 窗口 [to - HINT_WINDOW_MS, to] 內不重複的 ipKey，數到 FALSE_POSITIVE_IPS 就停 */
	private static final class IpTally {
		private final long to;
		private final Set<String> ipKeys = new HashSet<>();

		IpTally(long to) {
			this.to = to;
		}

		void add(long time, String ipKey) {
			if (!reached() && time >= to - HINT_WINDOW_MS && time <= to) {
				ipKeys.add(ipKey);
			}
		}

		boolean reached() {
			return ipKeys.size() >= FALSE_POSITIVE_IPS;
		}
	}

	/**
	 * 每筆事件的處理提示（E-947），順序與 rows 相同。擋下的事件依序放 suggestBan、falsePositive、alreadyBanned，都沒有才是 noAction；
	 * 只記錄的事件是 logged，IP 在名單時再加 alreadyBanned。門檻以全表擋下的事件計算，與 rows 怎麼篩選、分頁無關；沒有時間的事件不判斷門檻。
	 * banned 判斷 IP（傳入 ipKey，不會是 null）現在是否在封鎖名單；banned 為 null 表示讀不到名單。計數查詢失敗丟 RuntimeException。
	 */
	public List<List<String>> hintsOf(List<Row> rows, Predicate<String> banned) {
		// 先問完名單才借資料庫連線：連線池只有 1 條
		Set<String> bannedIps = banned == null ? Set.of()
				: rows.stream().map(r -> r.event().getIpKey()).filter(Objects::nonNull).distinct().filter(banned).collect(Collectors.toSet());
		Set<IpTime> ipTimes = new LinkedHashSet<>();
		Map<String, Map<PathRule, List<IpTally>>> byHost = new HashMap<>();
		List<List<IpTally>> ruleTallies = new ArrayList<>();
		for (Row row : rows) {
			WafEvent e = row.event();
			List<IpTally> perRule = new ArrayList<>();
			if (ACTION_BLOCK.equals(e.getAction()) && e.getEventTime() != null) {
				if (e.getIpKey() != null && !bannedIps.contains(e.getIpKey())) {
					ipTimes.add(new IpTime(e.getIpKey(), e.getEventTime()));
				}
				for (WafEventRule rule : row.rules()) {
					IpTally tally = new IpTally(e.getEventTime());
					byHost.computeIfAbsent(StrUtil.nullToEmpty(e.getHost()), k -> new HashMap<>())
							.computeIfAbsent(new PathRule(pathOf(e.getUri()), rule.getRuleName()), k -> new ArrayList<>()).add(tally);
					perRule.add(tally);
				}
			}
			ruleTallies.add(perRule);
		}
		Set<IpTime> suggested = new HashSet<>();
		if (!ipTimes.isEmpty() || !byHost.isEmpty()) {
			jdbcTemplate.withConnection(conn -> {
				for (IpTime t : ipTimes) {
					if (reachesBanThreshold(conn, t)) {
						suggested.add(t);
					}
				}
				for (Map.Entry<String, Map<PathRule, List<IpTally>>> e : byHost.entrySet()) {
					countIpsOfHost(conn, e.getKey(), e.getValue());
				}
				return null;
			});
		}
		List<List<String>> hints = new ArrayList<>();
		for (int i = 0; i < rows.size(); i++) {
			WafEvent e = rows.get(i).event();
			boolean blocked = ACTION_BLOCK.equals(e.getAction());
			List<String> codes = new ArrayList<>();
			if (!blocked) {
				codes.add(HINT_LOGGED);
			}
			if (blocked && e.getEventTime() != null && suggested.contains(new IpTime(e.getIpKey(), e.getEventTime()))) {
				codes.add(HINT_SUGGEST_BAN);
			}
			if (ruleTallies.get(i).stream().anyMatch(IpTally::reached)) {
				codes.add(HINT_FALSE_POSITIVE);
			}
			if (e.getIpKey() != null && bannedIps.contains(e.getIpKey())) {
				codes.add(HINT_ALREADY_BANNED);
			}
			if (codes.isEmpty()) {
				codes.add(HINT_NO_ACTION);
			}
			hints.add(List.copyOf(codes));
		}
		return hints;
	}

	/** 網址去掉查詢字串（第一個 ? 起）；null 視為空字串 */
	static String pathOf(String uri) {
		return StrUtil.subBefore(StrUtil.nullToEmpty(uri), '?', false);
	}

	/** 這個 IP 在窗口內擋下的事件是否達建議封鎖的筆數；只讀到門檻為止 */
	private boolean reachesBanThreshold(Connection conn, IpTime t) throws SQLException {
		String sql = "SELECT id FROM waf_event WHERE ip_key = ? AND event_time >= ? AND event_time <= ? AND action = ?"
				+ SQLConstants.cutPage(1, SUGGEST_BAN_EVENTS);
		return jdbcTemplate.queryForList(conn, sql,
				List.of(t.ipKey(), String.valueOf(t.to() - HINT_WINDOW_MS), String.valueOf(t.to()), ACTION_BLOCK)).size() >= SUGGEST_BAN_EVENTS;
	}

	/** 一個站台（空字串表示沒有 Host）的誤擋計數：重疊的窗口併成一段，段與段之間的事件不讀；每段只帶窗口落在其中的計數，數滿就停 */
	private void countIpsOfHost(Connection conn, String host, Map<PathRule, List<IpTally>> targets) throws SQLException {
		List<Long> ends = targets.values().stream().flatMap(List::stream).map(t -> t.to).distinct().sorted().toList();
		long from = ends.get(0) - HINT_WINDOW_MS;
		long to = ends.get(0);
		for (long end : ends) {
			if (end - HINT_WINDOW_MS > to) {
				countIpsBetween(conn, host, from, to, endingBetween(targets, from, to));
				from = end - HINT_WINDOW_MS;
			}
			to = end;
		}
		countIpsBetween(conn, host, from, to, endingBetween(targets, from, to));
	}

	/** 窗口結束在 [from, to] 的計數；回傳新的 Map 與 List，計數本身共用 */
	private static Map<PathRule, List<IpTally>> endingBetween(Map<PathRule, List<IpTally>> targets, long from, long to) {
		Map<PathRule, List<IpTally>> selected = new HashMap<>();
		targets.forEach((key, tallies) -> tallies.stream().filter(t -> t.to >= from && t.to <= to)
				.forEach(t -> selected.computeIfAbsent(key, k -> new ArrayList<>()).add(t)));
		return selected;
	}

	/**
	 * 依（時間, id）由舊到新分批讀 [from, to] 內擋下的事件，每批 ID_CHUNK 筆，把不同 IP 計入 targets；數滿的移出，全部數滿就停。
	 * 站台、路徑與規則都在這裡精確比對：MySQL 的字串比對可能不分大小寫。
	 */
	private void countIpsBetween(Connection conn, String host, long from, long to, Map<PathRule, List<IpTally>> targets) throws SQLException {
		Set<String> paths = targets.keySet().stream().map(PathRule::path).collect(Collectors.toSet());
		String sql = "SELECT id,host,uri,event_time,ip_key FROM waf_event WHERE "
				+ (host.isEmpty() ? "(host IS NULL OR host = '')" : "host = ?")
				+ " AND event_time >= ? AND event_time <= ? AND (event_time > ? OR id > ?) AND action = ? AND ip_key IS NOT NULL"
				+ " ORDER BY event_time,id" + SQLConstants.cutPage(1, ID_CHUNK);
		String lastTime = String.valueOf(from);
		String lastId = "";
		while (!targets.isEmpty()) {
			List<String> values = new ArrayList<>(host.isEmpty() ? List.of() : List.of(host));
			values.addAll(List.of(lastTime, String.valueOf(to), lastTime, lastId, ACTION_BLOCK));
			List<Map<String, Object>> batch = jdbcTemplate.queryForList(conn, sql, values);
			countIps(conn, batch.stream().filter(e -> host.equals(text(e, "host")) && paths.contains(pathOf(text(e, "uri")))).toList(), targets);
			if (batch.size() < ID_CHUNK) {
				return;
			}
			lastTime = text(batch.get(batch.size() - 1), "event_time");
			lastId = text(batch.get(batch.size() - 1), "id");
		}
	}

	/** 把一批同站台、同路徑的事件依命中的規則計入 targets */
	private void countIps(Connection conn, List<Map<String, Object>> events, Map<PathRule, List<IpTally>> targets) throws SQLException {
		if (events.isEmpty()) {
			return;
		}
		Map<String, Map<String, Object>> byId = new HashMap<>();
		events.forEach(e -> byId.put(text(e, "id"), e));
		String sql = "SELECT DISTINCT event_id,rule_name FROM waf_event_rule WHERE event_id IN ("
				+ String.join(",", Collections.nCopies(byId.size(), "?")) + ")";
		for (Map<String, Object> rule : jdbcTemplate.queryForList(conn, sql, List.copyOf(byId.keySet()))) {
			Map<String, Object> e = byId.get(text(rule, "event_id"));
			PathRule key = new PathRule(pathOf(text(e, "uri")), text(rule, "rule_name"));
			List<IpTally> tallies = targets.get(key);
			if (tallies == null) {
				continue;
			}
			long time = Long.parseLong(text(e, "event_time"));
			tallies.forEach(t -> t.add(time, text(e, "ip_key")));
			tallies.removeIf(IpTally::reached);
			if (tallies.isEmpty()) {
				targets.remove(key);
			}
		}
	}

	private static String text(Map<String, Object> row, String column) {
		Object value = row.get(column);
		return value == null ? "" : value.toString();
	}

	/** 首頁儀表板用的事件；truncated 表示超過上限、只留了最新的 */
	public record DashboardEvents(List<WafEvent> events, boolean truncated) {
	}

	/** [from, to)（epoch 毫秒）內被 WAF 擋下的事件，由舊到新；超過上限時只留最新的。事件只帶 DASHBOARD_COLUMNS 的欄位 */
	public DashboardEvents dashboardEvents(long from, long to) {
		List<WafEvent> rows = new ArrayList<>(limitedEvents.find(
				new ConditionAndWrapper().gte("eventTime", from).lt("eventTime", to).eq("action", ACTION_BLOCK), newestFirst(),
				dashboardLimit + 1));
		boolean truncated = rows.size() > dashboardLimit;
		if (truncated) {
			rows = new ArrayList<>(rows.subList(0, dashboardLimit));
		}
		Collections.reverse(rows);
		return new DashboardEvents(rows, truncated);
	}

	/**
	 * 各 IP（ipKey）在 [from, now]（epoch 毫秒）內被 WAF 擋下（block）的事件數；沒有事件的 IP 不在結果裡。
	 * lastBanByIpKey 是各 ipKey 上次自動封鎖的時間，有的話只算那之後（不含那一刻）的事件（E-941）。
	 */
	public Map<String, Long> blockCountsSince(Map<String, Long> lastBanByIpKey, long from, long now) {
		return jdbcTemplate.withConnection(conn -> {
			Map<String, Long> counts = new HashMap<>();
			addBlockCounts(conn, counts, from, now, "", List.of());
			// 封鎖時間落在這段期間內的 IP 才需要用自己的起點重算
			List<String> banned = counts.keySet().stream().filter(ip -> lastBanByIpKey.getOrDefault(ip, Long.MIN_VALUE) >= from).toList();
			banned.forEach(counts::remove);
			String q = SQLConstants.SUFFIX;
			String afterBan = "(" + q + "ip_key" + q + "=? AND " + q + "event_time" + q + ">?)";
			for (int i = 0; i < banned.size(); i += BANNED_CHUNK) {
				List<String> chunk = banned.subList(i, Math.min(i + BANNED_CHUNK, banned.size()));
				List<String> params = new ArrayList<>();
				for (String ip : chunk) {
					params.add(ip);
					params.add(String.valueOf(lastBanByIpKey.get(ip)));
				}
				addBlockCounts(conn, counts, from, now, " AND (" + String.join(" OR ", Collections.nCopies(chunk.size(), afterBan)) + ")", params);
			}
			return counts;
		});
	}

	/** 依 ip_key 分組計數，加進 counts；extra 是接在後面的條件，extraParams 是它的參數 */
	private static void addBlockCounts(Connection conn, Map<String, Long> counts, long from, long now, String extra, List<String> extraParams)
			throws SQLException {
		String q = SQLConstants.SUFFIX;
		String ipKey = q + "ip_key" + q;
		String time = q + "event_time" + q;
		String sql = "SELECT " + ipKey + ", COUNT(*) FROM " + q + "waf_event" + q + " WHERE " + q + "action" + q + "=? AND " + time + ">=? AND "
				+ time + "<=? AND " + ipKey + " IS NOT NULL" + extra + " GROUP BY " + ipKey;
		List<String> params = new ArrayList<>(List.of(ACTION_BLOCK, String.valueOf(from), String.valueOf(now)));
		params.addAll(extraParams);
		try (PreparedStatement ps = conn.prepareStatement(sql)) {
			for (int i = 0; i < params.size(); i++) {
				ps.setString(i + 1, params.get(i));
			}
			try (ResultSet rs = ps.executeQuery()) {
				while (rs.next()) {
					counts.put(rs.getString(1), rs.getLong(2));
				}
			}
		}
	}

	/**
	 * 刪掉 cutoff（epoch 毫秒）之前的事件與規則，回刪掉的事件數。與存入互斥（同一個 monitor）；
	 * 計數與兩次刪除在同一個交易內，規則與事件一起刪除或一起保留（E-501）。
	 */
	public synchronized long cleanup(long cutoff) {
		if (jdbcTemplate == null) {
			long n = sqlHelper.findCountByQuery(new ConditionAndWrapper().lt("eventTime", cutoff), WafEvent.class);
			sqlHelper.deleteByQuery(new ConditionAndWrapper().lt("eventTime", cutoff), WafEventRule.class);
			sqlHelper.deleteByQuery(new ConditionAndWrapper().lt("eventTime", cutoff), WafEvent.class);
			return n;
		}
		String q = SQLConstants.SUFFIX;
		String time = String.valueOf(cutoff);
		return jdbcTemplate.inTransaction(c -> {
			long n;
			try (PreparedStatement ps = c.prepareStatement("SELECT COUNT(*) FROM " + q + "waf_event" + q + " WHERE " + q + "event_time" + q + " < ?")) {
				ps.setString(1, time);
				try (ResultSet rs = ps.executeQuery()) {
					rs.next();
					n = rs.getLong(1);
				}
			}
			for (String table : List.of("waf_event_rule", "waf_event")) {
				try (PreparedStatement ps = c.prepareStatement("DELETE FROM " + q + table + q + " WHERE " + q + "event_time" + q + " < ?")) {
					ps.setString(1, time);
					ps.executeUpdate();
				}
			}
			return n;
		});
	}

	private static Sort newestFirst() {
		return new Sort("eventTime", Direction.DESC).add("id", Direction.DESC);
	}

	/** 資料表裡出現過（from 不為 null 時只看該時間之後）、會落到這個站台的 host */
	List<String> hostsOf(Connection conn, String serverId, List<Server> httpServers, Long from, ReadBudget budget) throws SQLException {
		HttpServerSelector selector = new HttpServerSelector(httpServers);
		List<String> hosts = distinctHosts == null ? queryDistinctHosts(conn, from, budget) : distinctHosts.apply(from);
		return hosts.stream().filter(StrUtil::isNotBlank).filter(h -> selector.candidates(h).contains(serverId)).toList();
	}

	private List<Row> withRules(Connection conn, List<WafEvent> events, ReadBudget budget) throws SQLException {
		if (events.isEmpty()) {
			return List.of();
		}
		List<String> ids = events.stream().map(WafEvent::getId).toList();
		String marks = String.join(",", Collections.nCopies(ids.size(), "?"));
		String sql = "SELECT * FROM waf_event_rule WHERE event_id IN (" + marks + ")" + new Sort("id", Direction.ASC);
		List<WafEventRule> rules = sqlHelper.buildObjects(jdbcTemplate.queryForList(conn, sql, ids, budget), WafEventRule.class);
		Map<String, List<WafEventRule>> byEvent = new LinkedHashMap<>();
		for (WafEventRule rule : rules) {
			byEvent.computeIfAbsent(rule.getEventId(), k -> new ArrayList<>()).add(rule);
		}
		return rowsWithRules(events, byEvent);
	}

	private List<Row> withRules(List<WafEvent> events) {
		List<String> ids = events.stream().map(WafEvent::getId).filter(Objects::nonNull).toList();
		Map<String, List<WafEventRule>> byEvent = new LinkedHashMap<>();
		for (int i = 0; i < ids.size(); i += ID_CHUNK) {
			List<String> chunk = ids.subList(i, Math.min(i + ID_CHUNK, ids.size()));
			// 沒給排序時 SqlHelper 預設 id 倒序；規則要依存入順序列出
			for (WafEventRule r : sqlHelper.findListByQuery(new ConditionAndWrapper().in("eventId", chunk),
					new Sort("id", Direction.ASC), WafEventRule.class)) {
				byEvent.computeIfAbsent(r.getEventId(), k -> new ArrayList<>()).add(r);
			}
		}
		return rowsWithRules(events, byEvent);
	}

	/**
	 * 同一事件同名的規則只列一次，留 id 最小的那列（byEvent 的規則已依 id 由小到大）。
	 * 資料庫照舊每個 alert 各一列：查重與規則命中次數都靠它（E-865）。
	 */
	private static List<Row> rowsWithRules(List<WafEvent> events, Map<String, List<WafEventRule>> byEvent) {
		List<Row> rows = new ArrayList<>();
		for (WafEvent e : events) {
			Map<String, WafEventRule> byName = new LinkedHashMap<>();
			for (WafEventRule r : byEvent.getOrDefault(e.getId(), List.of())) {
				byName.putIfAbsent(r.getRuleName(), r);
			}
			rows.add(new Row(e, new ArrayList<>(byName.values())));
		}
		return rows;
	}
}
