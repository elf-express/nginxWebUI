package com.cym.service;

import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.BiFunction;
import java.util.function.BooleanSupplier;
import java.util.function.Function;
import java.util.function.IntSupplier;
import java.util.function.LongFunction;
import java.util.function.Supplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Init;
import org.noear.solon.annotation.Inject;
import org.noear.solon.core.handle.Context;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.HomeConfig;
import com.cym.model.Server;
import com.cym.model.WafEvent;
import com.cym.utils.IpMatch;

import cn.hutool.core.util.StrUtil;

/**
 * 首頁儀表板的快照（E-381）：access.log 尾端的流量統計與 WAF 擋下事件，兩個區段各自標示完整度。
 * 流量來自單一檔案的有界掃描，沒有完整覆蓋的證據，status 最高只到 partial。
 * 區段失敗時回 unavailable 與固定的原因代碼，不帶數值，也不回例外訊息或路徑。
 */
@Component
public class DashboardService {
	private static final Logger logger = LoggerFactory.getLogger(DashboardService.class);

	public static final Set<Integer> SPANS = Set.of(3600, 86400, 604800);
	public static final int DEFAULT_SPAN = 86400;
	public static final String COMPLETE = "complete";
	public static final String PARTIAL = "partial";
	public static final String UNAVAILABLE = "unavailable";
	public static final String UNKNOWN_COUNTRY = "unknown";
	static final int RECENT = 10;
	/** WAF 事件每分鐘同步一次；同步進度落後超過這個時間才算落後 */
	static final long SYNC_LAG_MS = 120_000L;
	static final long DAY_MS = 86_400_000L;

	@Inject
	HomeConfig homeConfig;
	@Inject
	ServerService serverService;
	@Inject
	GeoLookup geoLookup;
	@Inject
	WafEventService wafEventService;
	@Inject
	WafEventSyncService wafEventSyncService;

	/** 讀 [from, to) 的 access.log 行 */
	BiFunction<Instant, Instant, DashboardTrafficReader.Scan> scan;
	Function<String, GeoLookup.Country> countryOf;
	/** HTTP 站台，順序與產生設定時相同 */
	Supplier<List<Server>> httpServers;
	/** [from, to)（epoch 毫秒）內被擋下的 WAF 事件 */
	BiFunction<Long, Long, WafEventService.DashboardEvents> wafEvents;
	LongFunction<WafEventSyncService.Status> wafStatus;
	/** WAF 事件保留天數；@Init 之前回預設值 */
	IntSupplier retentionDays = () -> WafEventSyncService.DEFAULT_RETENTION_DAYS;
	@Inject
	StatusEndpointApplier statusEndpointApplier;
	@Inject
	DashboardQpsCollector dashboardQpsCollector;
	/** 首頁 QPS 區段（E-485）的來源；@Init 之前一律回 disabled */
	Supplier<Map<String, Object>> qpsSource = () -> unavailable(QpsMonitorConf.REASON_DISABLED);
	/** 目前的後台 session 是否正在看遠端節點 */
	BooleanSupplier remoteView = DashboardService::viewingRemoteNode;

	@Init
	public void init() {
		scan = (from, to) -> DashboardTrafficReader.read(Path.of(homeConfig.home, "log", "access.log"), from, to,
				DashboardTrafficReader.MAX_BYTES);
		countryOf = geoLookup::country;
		httpServers = () -> serverService.getListByProxyType(new String[] { "0" });
		wafEvents = wafEventService::dashboardEvents;
		wafStatus = wafEventSyncService::status;
		retentionDays = wafEventSyncService::retentionDays;
		qpsSource = () -> qpsSection(statusEndpointApplier.state(), statusEndpointApplier.pendingReason(),
				dashboardQpsCollector.current());
	}

	/** 時間桶寬度（毫秒）：1 小時 → 1 分鐘、24 小時 → 1 小時、7 天 → 6 小時 */
	static long bucketMs(int seconds) {
		return switch (seconds) {
		case 3600 -> 60_000L;
		case 86400 -> 3_600_000L;
		case 604800 -> 21_600_000L;
		default -> throw new IllegalArgumentException("seconds");
		};
	}

	/** 任意區間的時間桶寬度（毫秒）：1 小時內 → 1 分鐘、24 小時內 → 1 小時、7 天內 → 6 小時、更長 → 1 天 */
	static long trendBucketMs(int seconds) {
		if (seconds <= 0) {
			throw new IllegalArgumentException("seconds");
		}
		if (seconds <= 3600) {
			return 60_000L;
		}
		if (seconds <= 86400) {
			return 3_600_000L;
		}
		return seconds <= 604800 ? 21_600_000L : DAY_MS;
	}

	/** 單一站台可選：有 id 且啟用中（傳入的必須是 {@link #servers()} 的 HTTP 站台） */
	public static boolean isSelectable(Server s) {
		return s != null && s.getId() != null && Boolean.TRUE.equals(s.getEnable());
	}

	/** serverId 是啟用中的 HTTP 站台；判定與 {@link #isSelectable(Server)} 相同 */
	public static boolean isSelectable(List<Server> httpServers, String serverId) {
		for (Server s : httpServers) {
			if (isSelectable(s) && serverId.equals(s.getId())) {
				return true;
			}
		}
		return false;
	}

	/** HTTP 站台清單；驗證 serverId 與快照篩選共用同一份 */
	public List<Server> servers() {
		return httpServers.get();
	}

	public Map<String, Object> snapshot(String serverId, int seconds, Instant now) {
		return snapshot(serverId, seconds, now, StrUtil.isBlank(serverId) ? List.of() : httpServers.get());
	}

	/**
	 * @param serverId 空白表示全部站台；否則必須是 {@link #isSelectable} 的站台
	 * @param seconds  {@link #SPANS} 之一
	 * @param servers  {@link #servers()} 取得的站台清單
	 */
	public Map<String, Object> snapshot(String serverId, int seconds, Instant now, List<Server> servers) {
		long width = bucketMs(seconds);
		String id = StrUtil.trimToEmpty(serverId);
		long to = now.toEpochMilli();
		long from = to - seconds * 1000L;
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("generatedAt", to);
		obj.put("from", from);
		obj.put("to", to);
		obj.put("serverId", id);
		obj.put("traffic", guarded("traffic", () -> traffic(id, from, to, width, servers)));
		obj.put("waf", guarded("waf", () -> waf(id, from, to, width, servers)));
		obj.put("qps", qpsSection());
		return obj;
	}

	/** WAF 事件保留天數，也是 {@link #wafTrend} 區間的上限 */
	public int wafRetentionDays() {
		return retentionDays.getAsInt();
	}

	/**
	 * 只算 WAF 區段的趨勢（E-939）；不讀 access.log，長區間才不會掃整個檔案。
	 *
	 * @param serverId 空白表示全部站台；否則必須是 {@link #isSelectable} 的站台
	 * @param seconds  任意正秒數；上限由呼叫端依 {@link #wafRetentionDays()} 檢查
	 * @param servers  {@link #servers()} 取得的站台清單
	 */
	public Map<String, Object> wafTrend(String serverId, int seconds, Instant now, List<Server> servers) {
		long width = trendBucketMs(seconds);
		String id = StrUtil.trimToEmpty(serverId);
		long to = now.toEpochMilli();
		long from = to - seconds * 1000L;
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("generatedAt", to);
		obj.put("from", from);
		obj.put("to", to);
		obj.put("serverId", id);
		obj.put("waf", guarded("waf", () -> waf(id, from, to, width, servers)));
		return obj;
	}

	private static Map<String, Object> guarded(String name, Supplier<Map<String, Object>> section) {
		try {
			return section.get();
		} catch (RuntimeException e) {
			logger.warn("dashboard {} failed: {}", name, e.getClass().getSimpleName());
			return section(UNAVAILABLE, List.of("error"), null, null, null);
		}
	}

	static Map<String, Object> section(String status, Collection<String> reasons, Long observedFrom, Long observedTo,
			Map<String, Object> data) {
		Map<String, Object> map = new LinkedHashMap<>();
		map.put("status", status);
		map.put("reason", String.join(",", reasons));
		putIfPresent(map, "observedFrom", observedFrom);
		putIfPresent(map, "observedTo", observedTo);
		putIfPresent(map, "data", data);
		return map;
	}

	/** 首頁 QPS 區段（E-485）；看遠端節點時只回 remoteNode，不讀本機數字 */
	public Map<String, Object> qpsSection() {
		return guarded("qps", () -> remoteView.getAsBoolean() ? unavailable(QpsMonitorConf.REMOTE_NODE) : qpsSource.get());
	}

	public boolean viewingRemote() {
		return remoteView.getAsBoolean();
	}

	static boolean viewingRemoteNode() {
		Context ctx = Context.current();
		return ctx != null && "remote".equals(ctx.session("localType"));
	}

	public static Map<String, Object> unavailable(String reason) {
		return section(UNAVAILABLE, List.of(reason), null, null, null);
	}

	/** 監控狀態不是 applied 時回狀態對應的原因；applied 時看採樣結果 */
	static Map<String, Object> qpsSection(String state, String pendingReason, DashboardQpsCollector.Result result) {
		String reason = QpsMonitorConf.unavailableReason(state, pendingReason);
		if (reason != null) {
			return unavailable(reason);
		}
		if (result == null || !result.available()) {
			return unavailable(result == null ? QpsMonitorConf.WARMING_UP : result.reason());
		}
		Map<String, Object> data = new LinkedHashMap<>();
		data.put("scope", "instance");
		data.put("includesMonitorRequests", true);
		data.put("windowSeconds", result.windowSeconds());
		data.put("rate", result.rate());
		data.put("series", result.series());
		return section(COMPLETE, List.of(), result.observedFrom(), result.observedTo(), data);
	}

	private static void putIfPresent(Map<String, Object> map, String key, Object value) {
		if (value != null) {
			map.put(key, value);
		}
	}

	/** 1 計入、0 分不出站台（不計入並標示）、-1 不屬於這個站台 */
	private static int match(HttpServerSelector selector, String serverId, String host, boolean noHost) {
		if (selector == null) {
			return 1;
		}
		List<String> ids;
		// 沒有 Host 的請求與事件以各 listen 端點的預設站台為候選；host 為 null 而非 noHost（沒有站台欄位的行）分不出站台
		if (noHost) {
			ids = selector.defaultCandidates();
		} else if (host == null) {
			return 0;
		} else {
			ids = selector.candidates(host);
		}
		if (!ids.contains(serverId)) {
			return -1;
		}
		return ids.size() == 1 ? 1 : 0;
	}

	private Map<String, Object> traffic(String serverId, long from, long to, long width, List<Server> servers) {
		DashboardTrafficReader.Scan s = scan.apply(Instant.ofEpochMilli(from), Instant.ofEpochMilli(to));
		if (s.error() != null) {
			return section(UNAVAILABLE, List.of(s.error()), null, null, null);
		}
		Set<String> reasons = new LinkedHashSet<>();
		reasons.add("bounded");
		if (s.truncated()) {
			reasons.add("truncated");
		}
		if (s.invalidLines() > 0) {
			reasons.add("invalid_lines");
		}
		HttpServerSelector selector = serverId.isEmpty() ? null : new HttpServerSelector(servers);
		Long observedFrom = null;
		Long observedTo = null;
		long requests = 0;
		long status4xx = 0;
		long status5xx = 0;
		Map<Integer, Long> statuses = new TreeMap<>();
		Map<Long, Long> buckets = new TreeMap<>();
		Map<String, Long> byIp = new LinkedHashMap<>();
		for (BlockedRequestLogReader.Line line : s.lines()) {
			long t = line.time().toEpochMilli();
			observedFrom = observedFrom == null || t < observedFrom ? t : observedFrom;
			observedTo = observedTo == null || t > observedTo ? t : observedTo;
			int m = match(selector, serverId, line.host(), line.host() == null && line.hostLogged());
			if (m == 0) {
				reasons.add("ambiguous_host");
			}
			if (m != 1) {
				continue;
			}
			requests++;
			if (line.status() >= 400 && line.status() < 500) {
				status4xx++;
			} else if (line.status() >= 500 && line.status() < 600) {
				status5xx++;
			}
			statuses.merge(line.status(), 1L, Long::sum);
			buckets.merge(Math.floorDiv(t, width) * width, 1L, Long::sum);
			byIp.merge(line.ip(), 1L, Long::sum);
		}
		Map<String, Long> countries = new LinkedHashMap<>();
		boolean geoDown = false;
		for (Map.Entry<String, Long> e : byIp.entrySet()) {
			String code = UNKNOWN_COUNTRY;
			// 只查單一 IP；資料庫不可用後其餘 IP 不再查、歸 unknown
			if (!geoDown && IpMatch.isSingleIp(e.getKey())) {
				GeoLookup.Country c = countryOf.apply(e.getKey());
				if (c == null || !c.available()) {
					geoDown = true;
					reasons.add("geo_unavailable");
				} else if (StrUtil.isNotBlank(c.code())) {
					code = c.code().toUpperCase(Locale.ROOT);
				}
			}
			countries.merge(code, e.getValue(), Long::sum);
		}
		Map<String, Object> data = new LinkedHashMap<>();
		data.put("requests", requests);
		data.put("uniqueIps", byIp.size());
		data.put("status4xx", status4xx);
		data.put("status5xx", status5xx);
		data.put("statuses", pairs(statuses, "code"));
		// 只畫看得到資料的範圍，範圍外不補 0
		data.put("buckets", observedFrom == null ? List.of()
				: bucketList(buckets, Math.floorDiv(observedFrom, width) * width, observedTo + 1, width));
		data.put("countries", ranked(countries, "code"));
		return section(PARTIAL, reasons, observedFrom, observedTo, data);
	}

	private Map<String, Object> waf(String serverId, long from, long to, long width, List<Server> servers) {
		WafEventSyncService.Status st = wafStatus.apply(to);
		if (!st.configured()) {
			return section(UNAVAILABLE, List.of("not_configured"), null, null, null);
		}
		if (st.lastSyncAt() == null) {
			return section(UNAVAILABLE, List.of("never_synced"), null, null, null);
		}
		WafEventService.DashboardEvents events = wafEvents.apply(from, to);
		long retentionStart = to - st.retentionDays() * DAY_MS;
		long observedFrom = Math.max(from, retentionStart);
		// 截斷時只留最新的事件，觀測範圍從保留下來最舊的事件起算
		if (events.truncated() && !events.events().isEmpty()) {
			observedFrom = Math.max(observedFrom, events.events().get(0).getEventTime());
		}
		long observedTo = st.syncedUntil() == null ? to : Math.min(to, st.syncedUntil());
		if (observedTo <= observedFrom) {
			return section(UNAVAILABLE, List.of("sync_behind"), null, null, null);
		}
		Set<String> reasons = new LinkedHashSet<>();
		if (events.truncated()) {
			reasons.add("limit");
		}
		if (StrUtil.isNotBlank(st.lastError())) {
			reasons.add("sync_error");
		}
		if (st.syncedUntil() == null || st.syncedUntil() < to - SYNC_LAG_MS) {
			reasons.add("sync_behind");
		}
		if (st.gaps().stream().anyMatch(g -> g.get("from") < to && g.get("to") > from)) {
			reasons.add("sync_gap");
		}
		if (retentionStart > from) {
			reasons.add("retention");
		}
		HttpServerSelector selector = serverId.isEmpty() ? null : new HttpServerSelector(servers);
		long blocks = 0;
		Set<String> ips = new LinkedHashSet<>();
		Map<Long, Long> buckets = new TreeMap<>();
		Map<String, Long> categories = new LinkedHashMap<>();
		List<WafEvent> counted = new ArrayList<>();
		for (WafEvent e : events.events()) {
			// 觀測範圍外的事件不計入，總數與桶一致
			if (e.getEventTime() < observedFrom || e.getEventTime() >= observedTo) {
				continue;
			}
			int m = match(selector, serverId, e.getHost(), StrUtil.isBlank(e.getHost()));
			if (m == 0) {
				reasons.add("ambiguous_host");
			}
			if (m != 1) {
				continue;
			}
			blocks++;
			ips.add(e.getIpKey() != null ? e.getIpKey() : e.getIp());
			buckets.merge(Math.floorDiv(e.getEventTime(), width) * width, 1L, Long::sum);
			if (e.getCategories() != null) {
				for (String key : e.getCategories().split(",")) {
					if (!key.isBlank()) {
						categories.merge(key.trim(), 1L, Long::sum);
					}
				}
			}
			counted.add(e);
		}
		List<Map<String, Object>> recent = new ArrayList<>();
		for (int i = counted.size() - 1; i >= 0 && recent.size() < RECENT; i--) {
			WafEvent e = counted.get(i);
			Map<String, Object> row = new LinkedHashMap<>();
			row.put("time", e.getEventTime());
			row.put("ip", e.getIp());
			putIfPresent(row, "country", StrUtil.isBlank(e.getCountry()) ? null : e.getCountry());
			recent.add(row);
		}
		Map<String, Object> data = new LinkedHashMap<>();
		data.put("blocks", blocks);
		data.put("attackIps", ips.size());
		// 只輸出觀測範圍內的桶，範圍外不補 0
		data.put("buckets", bucketList(buckets, Math.floorDiv(observedFrom, width) * width, observedTo, width));
		data.put("categories", ranked(categories, "key"));
		data.put("recent", recent);
		putIfPresent(data, "lastSyncAt", st.lastSyncAt());
		putIfPresent(data, "syncedUntil", st.syncedUntil());
		data.put("retentionDays", st.retentionDays());
		putIfPresent(data, "gapFrom", st.gapFrom());
		putIfPresent(data, "gapTo", st.gapTo());
		return section(reasons.isEmpty() ? COMPLETE : PARTIAL, reasons, observedFrom, observedTo, data);
	}

	/** 從 start 起每 width 一桶、到 end（不含）為止；沒有事件的桶 count 為 0 */
	private static List<Map<String, Object>> bucketList(Map<Long, Long> counts, long start, long end, long width) {
		List<Map<String, Object>> list = new ArrayList<>();
		for (long at = start; at < end; at += width) {
			Map<String, Object> b = new LinkedHashMap<>();
			b.put("at", at);
			b.put("count", counts.getOrDefault(at, 0L));
			list.add(b);
		}
		return list;
	}

	private static <K> List<Map<String, Object>> pairs(Map<K, Long> counts, String keyName) {
		List<Map<String, Object>> list = new ArrayList<>();
		for (Map.Entry<K, Long> e : counts.entrySet()) {
			Map<String, Object> row = new LinkedHashMap<>();
			row.put(keyName, e.getKey());
			row.put("count", e.getValue());
			list.add(row);
		}
		return list;
	}

	/** count 大到小，相同時依名稱 */
	private static List<Map<String, Object>> ranked(Map<String, Long> counts, String keyName) {
		Map<String, Long> sorted = new LinkedHashMap<>();
		counts.entrySet().stream()
				.sorted(Map.Entry.<String, Long>comparingByValue(Comparator.reverseOrder()).thenComparing(Map.Entry.comparingByKey()))
				.forEach(e -> sorted.put(e.getKey(), e.getValue()));
		return pairs(sorted, keyName);
	}
}
