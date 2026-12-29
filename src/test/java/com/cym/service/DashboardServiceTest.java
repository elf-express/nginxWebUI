package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Server;
import com.cym.model.WafEvent;

/** 首頁儀表板快照：時間桶、狀態碼、國家、站台歸屬、完整度標示、WAF 事件、區段互不影響 */
@SuppressWarnings("unchecked")
class DashboardServiceTest {
	private static final Instant NOW = Instant.parse("2026-12-04T10:00:30Z");
	private static final long NOW_MS = NOW.toEpochMilli();

	private DashboardService service;
	private final List<BlockedRequestLogReader.Line> lines = new ArrayList<>();
	private final List<WafEvent> events = new ArrayList<>();
	private final List<Server> servers = new ArrayList<>();
	private DashboardTrafficReader.Scan scanOverride;
	private boolean wafTruncated;
	private WafEventSyncService.Status status;

	@BeforeEach
	void setUp() {
		lines.clear();
		events.clear();
		servers.clear();
		scanOverride = null;
		wafTruncated = false;
		service = new DashboardService();
		service.scan = (from, to) -> scanOverride != null ? scanOverride
				: new DashboardTrafficReader.Scan(lines.stream().filter(l -> !l.time().isBefore(from) && l.time().isBefore(to)).toList(),
						false, 0, null);
		service.countryOf = ip -> ip.startsWith("198.51.100.") ? GeoLookup.Country.of("tw")
				: ip.startsWith("203.0.113.") ? GeoLookup.Country.of("US") : GeoLookup.Country.none();
		service.httpServers = () -> servers;
		service.wafEvents = (from, to) -> new WafEventService.DashboardEvents(
				events.stream().filter(e -> e.getEventTime() >= from && e.getEventTime() < to).toList(), wafTruncated);
		service.wafStatus = now -> status;
		status = new WafEventSyncService.Status(true, 30, NOW_MS - 30_000, NOW_MS - 30_000, null, null, null, null);
		server("s-shop", "shop.example.test");
		server("s-blog", "blog.example.test");
		// 同一個 listen 上同名的站台 nginx 只用第一個，不算分不出站台；分不出的是沒有站台認領、落到兩個預設站台的 host
		server("s-dup1", "_").setDef(1);
		server("s-dup2", "_").setDef(1);
	}

	private Server server(String id, String name) {
		Server s = new Server();
		s.setId(id);
		s.setServerName(name);
		s.setProxyType(0);
		s.setEnable(true);
		s.setDef(0);
		s.setListen("80");
		servers.add(s);
		return s;
	}

	private void line(String ip, String at, int status, String host) {
		lines.add(new BlockedRequestLogReader.Line(ip, Instant.parse(at), status, "GET /secret?token=1 HTTP/1.1", "SecretAgent/1.0", host));
	}

	private void event(String ip, String at, String host, String categories) {
		WafEvent e = new WafEvent();
		e.setId(String.valueOf(events.size() + 1));
		e.setEventTime(Instant.parse(at).toEpochMilli());
		e.setIp(ip);
		e.setIpKey(ip);
		e.setCountry("TW");
		e.setHost(host);
		e.setMethod("GET");
		e.setUri("/secret?token=1");
		e.setUserAgent("SecretAgent/1.0");
		e.setCategories(categories);
		e.setAction(WafEventService.ACTION_BLOCK);
		events.add(e);
	}

	private Map<String, Object> section(String serverId, int seconds, String name) {
		return (Map<String, Object>) service.snapshot(serverId, seconds, NOW).get(name);
	}

	private static Map<String, Object> data(Map<String, Object> section) {
		return (Map<String, Object>) section.get("data");
	}

	private static List<Map<String, Object>> list(Map<String, Object> data, String key) {
		return (List<Map<String, Object>>) data.get(key);
	}

	private static Set<String> reasons(Map<String, Object> section) {
		String reason = (String) section.get("reason");
		return reason.isEmpty() ? Set.of() : Set.of(reason.split(","));
	}

	@Test
	void snapshotCarriesWindow() {
		Map<String, Object> snap = service.snapshot(" ", 3600, NOW);
		assertEquals(NOW_MS, snap.get("generatedAt"));
		assertEquals(NOW_MS - 3_600_000L, snap.get("from"));
		assertEquals(NOW_MS, snap.get("to"));
		assertEquals("", snap.get("serverId"));
		assertThrows(IllegalArgumentException.class, () -> service.snapshot("", 60, NOW));
	}

	@Test
	void bucketsAlignUtc() {
		line("198.51.100.1", "2026-12-04T09:00:40Z", 200, "shop.example.test");
		line("198.51.100.1", "2026-12-04T09:01:10Z", 200, "shop.example.test");
		line("198.51.100.1", "2026-12-04T09:59:59Z", 200, "shop.example.test");
		List<Map<String, Object>> hour = list(data(section("", 3600, "traffic")), "buckets");
		// 一分鐘一桶；第一桶從整分起算，只含區間內的事件
		assertEquals(60, hour.size());
		assertEquals(Instant.parse("2026-12-04T09:00:00Z").toEpochMilli(), hour.get(0).get("at"));
		assertEquals(1L, hour.get(0).get("count"));
		assertEquals(1L, hour.get(1).get("count"));
		assertEquals(0L, hour.get(2).get("count"));
		assertEquals(Instant.parse("2026-12-04T09:59:00Z").toEpochMilli(), hour.get(59).get("at"));
		assertEquals(1L, hour.get(59).get("count"));

		List<Map<String, Object>> day = list(data(section("", 86400, "traffic")), "buckets");
		assertEquals(1, day.size());
		assertEquals(Instant.parse("2026-12-04T09:00:00Z").toEpochMilli(), day.get(0).get("at"));
		assertEquals(3L, day.get(0).get("count"));

		List<Map<String, Object>> week = list(data(section("", 604800, "traffic")), "buckets");
		assertEquals(Instant.parse("2026-12-04T06:00:00Z").toEpochMilli(), week.get(0).get("at"));
		assertEquals(3L, week.get(0).get("count"));

		// WAF 的桶只涵蓋觀測範圍 [floor(observedFrom), observedTo)：同步到 10:00:00，最後一桶是 09:59
		List<Map<String, Object>> waf = list(data(section("", 3600, "waf")), "buckets");
		assertEquals(60, waf.size());
		assertEquals(Instant.parse("2026-12-04T09:00:00Z").toEpochMilli(), waf.get(0).get("at"));
		assertEquals(Instant.parse("2026-12-04T09:59:00Z").toEpochMilli(), waf.get(59).get("at"));
		assertEquals(29, list(data(section("", 604800, "waf")), "buckets").size());
	}

	@Test
	void statusCodesGrouped() {
		line("198.51.100.1", "2026-12-04T09:30:00Z", 500, "shop.example.test");
		line("198.51.100.1", "2026-12-04T09:30:01Z", 444, "shop.example.test");
		line("198.51.100.1", "2026-12-04T09:30:02Z", 200, "shop.example.test");
		line("198.51.100.1", "2026-12-04T09:30:03Z", 403, "shop.example.test");
		Map<String, Object> data = data(section("", 3600, "traffic"));
		assertEquals(4L, data.get("requests"));
		assertEquals(2L, data.get("status4xx"));
		assertEquals(1L, data.get("status5xx"));
		assertEquals(List.of(200, 403, 444, 500), list(data, "statuses").stream().map(m -> m.get("code")).toList());
		assertTrue(list(data, "statuses").stream().allMatch(m -> m.get("count").equals(1L)));
	}

	@Test
	void uniqueIps() {
		line("198.51.100.1", "2026-12-04T09:30:00Z", 200, "shop.example.test");
		line("198.51.100.1", "2026-12-04T09:30:01Z", 200, "shop.example.test");
		line("203.0.113.5", "2026-12-04T09:30:02Z", 200, "shop.example.test");
		assertEquals(2, data(section("", 3600, "traffic")).get("uniqueIps"));
	}

	@Test
	void countriesRankedAndUnknown() {
		line("203.0.113.5", "2026-12-04T09:30:00Z", 200, "shop.example.test");
		line("198.51.100.1", "2026-12-04T09:30:01Z", 200, "shop.example.test");
		line("198.51.100.2", "2026-12-04T09:30:02Z", 200, "shop.example.test");
		line("192.0.2.9", "2026-12-04T09:30:03Z", 200, "shop.example.test");
		Map<String, Object> traffic = section("", 3600, "traffic");
		List<Map<String, Object>> countries = list(data(traffic), "countries");
		// 國家代碼一律大寫；沒有記錄的歸 unknown；次數相同依代碼排序
		assertEquals(List.of("TW", "US", "unknown"), countries.stream().map(m -> m.get("code")).toList());
		assertEquals(List.of(2L, 1L, 1L), countries.stream().map(m -> m.get("count")).toList());
		assertFalse(reasons(traffic).contains("geo_unavailable"));
	}

	@Test
	void geoUnavailableIsFlagged() {
		service.countryOf = ip -> GeoLookup.Country.unavailable();
		line("198.51.100.1", "2026-12-04T09:30:00Z", 200, "shop.example.test");
		Map<String, Object> traffic = section("", 3600, "traffic");
		assertTrue(reasons(traffic).contains("geo_unavailable"));
		assertEquals(List.of("unknown"), list(data(traffic), "countries").stream().map(m -> m.get("code")).toList());
	}

	@Test
	void singleServerSkipsAmbiguousHost() {
		line("198.51.100.1", "2026-12-04T09:30:00Z", 200, "blog.example.test");
		line("198.51.100.2", "2026-12-04T09:30:01Z", 200, "shop.example.test");
		line("198.51.100.3", "2026-12-04T09:30:02Z", 200, null);
		Map<String, Object> blog = section("s-blog", 3600, "traffic");
		assertEquals(1L, data(blog).get("requests"));
		// 沒有 host 的行分不出站台：不計入並標示
		assertTrue(reasons(blog).contains("ambiguous_host"));

		lines.clear();
		line("198.51.100.1", "2026-12-04T09:30:00Z", 200, "dup.example.test");
		Map<String, Object> dup = section("s-dup1", 3600, "traffic");
		assertEquals(0L, data(dup).get("requests"));
		assertTrue(reasons(dup).contains("ambiguous_host"));

		// 全部站台時不看 host
		assertEquals(1L, data(section("", 3600, "traffic")).get("requests"));
		assertFalse(reasons(section("", 3600, "traffic")).contains("ambiguous_host"));
	}

	@Test
	void trafficNeverComplete() {
		line("198.51.100.1", "2026-12-04T09:30:00Z", 200, "shop.example.test");
		Map<String, Object> traffic = section("", 3600, "traffic");
		assertEquals(DashboardService.PARTIAL, traffic.get("status"));
		assertEquals(Set.of("bounded"), reasons(traffic));
		assertEquals(Instant.parse("2026-12-04T09:30:00Z").toEpochMilli(), traffic.get("observedFrom"));
		assertEquals(Instant.parse("2026-12-04T09:30:00Z").toEpochMilli(), traffic.get("observedTo"));

		// 空檔也不是完整的 0
		lines.clear();
		Map<String, Object> empty = section("", 3600, "traffic");
		assertEquals(DashboardService.PARTIAL, empty.get("status"));
		assertFalse(empty.containsKey("observedFrom"));
		assertEquals(List.of(), list(data(empty), "buckets"));
	}

	@Test
	void truncatedAndInvalidLinesAreFlagged() {
		scanOverride = new DashboardTrafficReader.Scan(List.of(), true, 3, null);
		assertEquals(Set.of("bounded", "truncated", "invalid_lines"), reasons(section("", 3600, "traffic")));
	}

	@Test
	void trafficUnavailableOnMissing() {
		scanOverride = new DashboardTrafficReader.Scan(List.of(), false, 0, DashboardTrafficReader.ERROR_MISSING);
		Map<String, Object> traffic = section("", 3600, "traffic");
		assertEquals(DashboardService.UNAVAILABLE, traffic.get("status"));
		assertEquals("missing", traffic.get("reason"));
		assertFalse(traffic.containsKey("data"));

		scanOverride = new DashboardTrafficReader.Scan(List.of(), false, 0, DashboardTrafficReader.ERROR_READ);
		assertEquals("read_error", section("", 3600, "traffic").get("reason"));
	}

	@Test
	void wafCountsEventsIpsAndCategories() {
		event("198.51.100.9", "2026-12-04T09:10:00Z", "shop.example.test", ",vpatch,crs-lfi,");
		event("198.51.100.9", "2026-12-04T09:20:00Z", "shop.example.test", ",crs-lfi,");
		event("203.0.113.5", "2026-12-04T09:30:00Z", "blog.example.test", ",crs-sqli,");
		Map<String, Object> waf = section("", 3600, "waf");
		assertEquals(DashboardService.COMPLETE, waf.get("status"));
		assertEquals("", waf.get("reason"));
		Map<String, Object> data = data(waf);
		assertEquals(3L, data.get("blocks"));
		assertEquals(2, data.get("attackIps"));
		assertEquals(List.of("crs-lfi", "crs-sqli", "vpatch"), list(data, "categories").stream().map(m -> m.get("key")).toList());
		assertEquals(List.of(2L, 1L, 1L), list(data, "categories").stream().map(m -> m.get("count")).toList());
		assertEquals(30, data.get("retentionDays"));
		assertEquals(NOW_MS - 30_000, data.get("lastSyncAt"));
		assertFalse(data.containsKey("gapFrom"));

		assertEquals(1L, data(section("s-blog", 3600, "waf")).get("blocks"));
	}

	@Test
	void wafUnavailableWhenNotConfigured() {
		status = new WafEventSyncService.Status(false, 30, null, null, null, null, null, null);
		Map<String, Object> waf = section("", 3600, "waf");
		assertEquals(DashboardService.UNAVAILABLE, waf.get("status"));
		assertEquals("not_configured", waf.get("reason"));
		assertFalse(waf.containsKey("data"));

		status = new WafEventSyncService.Status(true, 30, null, null, null, null, null, null);
		assertEquals("never_synced", section("", 3600, "waf").get("reason"));
	}

	@Test
	void wafPartialOnGap() {
		status = withGaps(gap(NOW_MS - 1_800_000, NOW_MS - 900_000));
		Map<String, Object> waf = section("", 3600, "waf");
		assertEquals(DashboardService.PARTIAL, waf.get("status"));
		assertEquals(Set.of("sync_gap"), reasons(waf));
		assertEquals(NOW_MS - 1_800_000, data(waf).get("gapFrom"));
		assertEquals(NOW_MS - 900_000, data(waf).get("gapTo"));

		// 缺口在查詢區間之外不影響
		status = withGaps(gap(NOW_MS - 9_000_000, NOW_MS - 7_200_000));
		assertEquals(DashboardService.COMPLETE, section("", 3600, "waf").get("status"));
	}

	private static Map<String, Long> gap(long from, long to) {
		return Map.of("from", from, "to", to);
	}

	/** 同步正常、有這些缺口（由舊到新）；gapFrom／gapTo 是最後一段 */
	@SafeVarargs
	private static WafEventSyncService.Status withGaps(Map<String, Long>... gaps) {
		Map<String, Long> latest = gaps[gaps.length - 1];
		return new WafEventSyncService.Status(true, 30, NOW_MS - 30_000, NOW_MS - 30_000, null, null, latest.get("from"),
				latest.get("to"), List.of(gaps));
	}

	/** 查詢期間（最近 1 小時）只碰到較舊那段 */
	@Test
	void olderGapInWindowMarksSyncGap() {
		// 較新那段從查詢期間的終點才開始，不重疊
		status = withGaps(gap(NOW_MS - 1_800_000, NOW_MS - 900_000), gap(NOW_MS, NOW_MS + 60_000));
		assertEquals(Set.of("sync_gap"), reasons(section("", 3600, "waf")));
	}

	@Test
	void gapsOutsideWindowDoNotMark() {
		// 第一段早於查詢期間、剛好在起點結束；第二段從終點才開始
		status = withGaps(gap(NOW_MS - 9_000_000, NOW_MS - 3_600_000), gap(NOW_MS, NOW_MS + 60_000));
		assertEquals(Set.of(), reasons(section("", 3600, "waf")));
		assertEquals(DashboardService.COMPLETE, section("", 3600, "waf").get("status"));
	}

	@Test
	void wafPartialOnSyncProblems() {
		status = new WafEventSyncService.Status(true, 30, NOW_MS - 30_000, NOW_MS - 30_000, "crowdsec_error", NOW_MS - 10_000, null, null);
		assertEquals(Set.of("sync_error"), reasons(section("", 3600, "waf")));

		status = new WafEventSyncService.Status(true, 30, NOW_MS - 600_000, NOW_MS - 600_000, null, null, null, null);
		Map<String, Object> behind = section("", 3600, "waf");
		assertEquals(Set.of("sync_behind"), reasons(behind));
		assertEquals(NOW_MS - 600_000, behind.get("observedTo"));

		status = new WafEventSyncService.Status(true, 1, NOW_MS - 30_000, NOW_MS - 30_000, null, null, null, null);
		assertEquals(Set.of("retention"), reasons(section("", 604800, "waf")));
		assertEquals(Set.of(), reasons(section("", 86400, "waf")));
	}

	@Test
	void wafPartialWhenTruncated() {
		wafTruncated = true;
		Map<String, Object> waf = section("", 3600, "waf");
		assertEquals(DashboardService.PARTIAL, waf.get("status"));
		assertEquals(Set.of("limit"), reasons(waf));
	}

	@Test
	void recentMaxTenNoUri() {
		for (int i = 0; i < 12; i++) {
			event("198.51.100." + i, "2026-12-04T09:" + (10 + i) + ":00Z", "shop.example.test", ",vpatch,");
		}
		events.get(11).setCountry(null);
		List<Map<String, Object>> recent = list(data(section("", 3600, "waf")), "recent");
		assertEquals(10, recent.size());
		// 新到舊
		assertEquals("198.51.100.11", recent.get(0).get("ip"));
		assertEquals("198.51.100.2", recent.get(9).get("ip"));
		assertEquals(Set.of("time", "ip"), recent.get(0).keySet());
		assertEquals(Set.of("time", "ip", "country"), recent.get(1).keySet());
	}

	@Test
	void responseHasNoRequestDetails() {
		line("198.51.100.1", "2026-12-04T09:30:00Z", 200, "shop.example.test");
		event("198.51.100.9", "2026-12-04T09:10:00Z", "shop.example.test", ",vpatch,");
		String text = service.snapshot("", 3600, NOW).toString();
		assertFalse(text.contains("secret"));
		assertFalse(text.contains("SecretAgent"));
	}

	@Test
	void sectionsFailIndependently() {
		event("198.51.100.9", "2026-12-04T09:10:00Z", "shop.example.test", ",vpatch,");
		service.scan = (from, to) -> {
			throw new IllegalStateException("E:/home/log/access.log is locked");
		};
		Map<String, Object> snap = service.snapshot("", 3600, NOW);
		Map<String, Object> traffic = (Map<String, Object>) snap.get("traffic");
		assertEquals(DashboardService.UNAVAILABLE, traffic.get("status"));
		assertEquals("error", traffic.get("reason"));
		assertFalse(traffic.containsKey("data"));
		assertEquals(1L, data((Map<String, Object>) snap.get("waf")).get("blocks"));
		assertFalse(snap.toString().contains("access.log"));

		setUp();
		line("198.51.100.1", "2026-12-04T09:30:00Z", 200, "shop.example.test");
		service.wafEvents = (from, to) -> {
			throw new IllegalStateException("db down");
		};
		snap = service.snapshot("", 3600, NOW);
		assertEquals("error", ((Map<String, Object>) snap.get("waf")).get("reason"));
		assertEquals(1L, data((Map<String, Object>) snap.get("traffic")).get("requests"));
	}

	@Test
	void wafTruncatedObservedFromIsOldestKept() {
		event("198.51.100.9", "2026-12-04T09:30:10Z", "shop.example.test", ",vpatch,");
		event("198.51.100.9", "2026-12-04T09:40:00Z", "shop.example.test", ",vpatch,");
		wafTruncated = true;
		Map<String, Object> waf = section("", 3600, "waf");
		assertEquals(Instant.parse("2026-12-04T09:30:10Z").toEpochMilli(), waf.get("observedFrom"));
		List<Map<String, Object>> buckets = list(data(waf), "buckets");
		// 被截掉的較舊區段不輸出桶
		assertEquals(30, buckets.size());
		assertEquals(Instant.parse("2026-12-04T09:30:00Z").toEpochMilli(), buckets.get(0).get("at"));
		assertEquals(1L, buckets.get(0).get("count"));
	}

	@Test
	void wafBucketsStartAtRetention() {
		status = new WafEventSyncService.Status(true, 1, NOW_MS - 30_000, NOW_MS - 30_000, null, null, null, null);
		Map<String, Object> waf = section("", 604800, "waf");
		assertEquals(NOW_MS - DashboardService.DAY_MS, waf.get("observedFrom"));
		List<Map<String, Object>> buckets = list(data(waf), "buckets");
		assertEquals(5, buckets.size());
		assertEquals(Instant.parse("2026-12-03T06:00:00Z").toEpochMilli(), buckets.get(0).get("at"));
		assertEquals(Instant.parse("2026-12-04T06:00:00Z").toEpochMilli(), buckets.get(4).get("at"));
	}

	@Test
	void wafTotalsMatchBucketsOutsideObservedRange() {
		// 保留 1 天、同步到 09:00：保留期前與同步點後的事件都不計入
		long synced = Instant.parse("2026-12-04T09:00:00Z").toEpochMilli();
		status = new WafEventSyncService.Status(true, 1, NOW_MS - 30_000, synced, null, null, null, null);
		event("198.51.100.1", "2026-12-02T12:00:00Z", "a.example.test", ",vpatch,");
		event("198.51.100.2", "2026-12-04T08:00:00Z", "a.example.test", ",vpatch,");
		event("198.51.100.3", "2026-12-04T09:30:00Z", "a.example.test", ",vpatch,");
		Map<String, Object> waf = section("", 604800, "waf");
		long sum = 0;
		for (Map<String, Object> b : list(data(waf), "buckets")) {
			sum += ((Number) b.get("count")).longValue();
		}
		assertEquals(1L, data(waf).get("blocks"));
		assertEquals(1L, sum);
		assertEquals(1, data(waf).get("attackIps"));
		assertEquals(1, list(data(waf), "recent").size());
	}

	@Test
	void wafUnavailableWhenSyncedBeforeFrom() {
		long from = NOW_MS - 3_600_000L;
		status = new WafEventSyncService.Status(true, 30, NOW_MS - 30_000, from - 1, null, null, null, null);
		Map<String, Object> waf = section("", 3600, "waf");
		assertEquals(DashboardService.UNAVAILABLE, waf.get("status"));
		assertEquals("sync_behind", waf.get("reason"));
		assertFalse(waf.containsKey("data"));

		status = new WafEventSyncService.Status(true, 30, NOW_MS - 30_000, from, null, null, null, null);
		assertEquals(DashboardService.UNAVAILABLE, section("", 3600, "waf").get("status"));

		status = new WafEventSyncService.Status(true, 30, NOW_MS - 30_000, from + 1, null, null, null, null);
		assertEquals(DashboardService.PARTIAL, section("", 3600, "waf").get("status"));
	}

	@Test
	void wafAmbiguousHostIsFlagged() {
		event("198.51.100.9", "2026-12-04T09:10:00Z", "dup.example.test", ",vpatch,");
		Map<String, Object> dup = section("s-dup1", 3600, "waf");
		assertEquals(0L, data(dup).get("blocks"));
		assertTrue(reasons(dup).contains("ambiguous_host"));

		events.clear();
		event("198.51.100.9", "2026-12-04T09:10:00Z", null, ",vpatch,");
		event("198.51.100.8", "2026-12-04T09:11:00Z", "blog.example.test", ",vpatch,");
		Map<String, Object> blog = section("s-blog", 3600, "waf");
		assertEquals(1L, data(blog).get("blocks"));
		assertFalse(reasons(blog).contains("ambiguous_host"));
		assertEquals(DashboardService.COMPLETE, blog.get("status"));
	}

	/** 有站台欄位但值為空或 "-" 的流量行（parse 出來 host 為 null、hostLogged 為 true） */
	private void noHostLine(String ip, String at) {
		lines.add(new BlockedRequestLogReader.Line(ip, Instant.parse(at), 200, "GET /secret?token=1 HTTP/1.1", "SecretAgent/1.0", null, true));
	}

	/** 80 埠上的站台 a（預設）與 b */
	private void defaultSiteAndOther() {
		servers.clear();
		server("a", "a.example.test").setDef(1);
		server("b", "b.example.test");
	}

	/** 80 埠預設 a、443 埠預設 c */
	private void twoListenDefaults() {
		servers.clear();
		server("a", "a.example.test").setDef(1);
		Server c = server("c", "c.example.test");
		c.setListen("443");
		c.setDef(1);
	}

	@Test
	void trafficNoHostCountsForDefaultSite() {
		defaultSiteAndOther();
		noHostLine("198.51.100.1", "2026-12-04T09:30:00Z");
		Map<String, Object> a = section("a", 3600, "traffic");
		assertEquals(1L, data(a).get("requests"));
		assertFalse(reasons(a).contains("ambiguous_host"));
		Map<String, Object> b = section("b", 3600, "traffic");
		assertEquals(0L, data(b).get("requests"));
		assertFalse(reasons(b).contains("ambiguous_host"));
	}

	@Test
	void trafficNoHostAmbiguousWithTwoListenDefaults() {
		twoListenDefaults();
		noHostLine("198.51.100.1", "2026-12-04T09:30:00Z");
		Map<String, Object> a = section("a", 3600, "traffic");
		assertEquals(0L, data(a).get("requests"));
		assertTrue(reasons(a).contains("ambiguous_host"));
	}

	@Test
	void singleTrailingFieldLineIsAmbiguousWhenSiteSelected() {
		lines.add(BlockedRequestLogReader.parse("198.51.100.1 - - [04/Dec/2026:09:30:00 +0000] "
				+ "\"GET /a HTTP/1.1\" 200 0 \"-\" \"curl/8.0\" \"shop.example.test\""));
		Map<String, Object> shop = section("s-shop", 3600, "traffic");
		assertEquals(0L, data(shop).get("requests"));
		assertTrue(reasons(shop).contains("ambiguous_host"));
		assertEquals(1L, data(section("", 3600, "traffic")).get("requests"));
	}

	@Test
	void wafNoHostCountsForDefaultSite() {
		defaultSiteAndOther();
		event("198.51.100.9", "2026-12-04T09:10:00Z", null, ",vpatch,");
		Map<String, Object> a = section("a", 3600, "waf");
		assertEquals(1L, data(a).get("blocks"));
		assertFalse(reasons(a).contains("ambiguous_host"));
		Map<String, Object> b = section("b", 3600, "waf");
		assertEquals(0L, data(b).get("blocks"));
		assertFalse(reasons(b).contains("ambiguous_host"));
	}

	@Test
	void wafBlankHostCountsForDefaultSite() {
		defaultSiteAndOther();
		event("198.51.100.9", "2026-12-04T09:10:00Z", "", ",vpatch,");
		assertEquals(1L, data(section("a", 3600, "waf")).get("blocks"));
		event("198.51.100.8", "2026-12-04T09:11:00Z", "  ", ",vpatch,");
		assertEquals(2L, data(section("a", 3600, "waf")).get("blocks"));
	}

	@Test
	void wafNoHostAmbiguousWithTwoListenDefaults() {
		twoListenDefaults();
		event("198.51.100.9", "2026-12-04T09:10:00Z", null, ",vpatch,");
		Map<String, Object> a = section("a", 3600, "waf");
		assertEquals(0L, data(a).get("blocks"));
		assertTrue(reasons(a).contains("ambiguous_host"));
	}

	@Test
	void attackIpsCountedByIpKey() {
		event("2001:db8::5", "2026-12-04T09:10:00Z", "shop.example.test", ",vpatch,");
		event("2001:0db8:0:0:0:0:0:5", "2026-12-04T09:11:00Z", "shop.example.test", ",vpatch,");
		events.get(1).setIpKey("2001:db8::5");
		Map<String, Object> data = data(section("", 3600, "waf"));
		assertEquals(2L, data.get("blocks"));
		assertEquals(1, data.get("attackIps"));
	}

	@Test
	void syncLagBoundary() {
		status = new WafEventSyncService.Status(true, 30, NOW_MS - 30_000, NOW_MS - 120_000, null, null, null, null);
		Map<String, Object> onTime = section("", 3600, "waf");
		assertEquals(DashboardService.COMPLETE, onTime.get("status"));
		assertFalse(reasons(onTime).contains("sync_behind"));

		status = new WafEventSyncService.Status(true, 30, NOW_MS - 30_000, NOW_MS - 120_001, null, null, null, null);
		Map<String, Object> behind = section("", 3600, "waf");
		assertEquals(DashboardService.PARTIAL, behind.get("status"));
		assertEquals(Set.of("sync_behind"), reasons(behind));
	}

	@Test
	void geoLookupStopsWhenUnavailable() {
		List<String> asked = new ArrayList<>();
		service.countryOf = ip -> {
			asked.add(ip);
			return GeoLookup.Country.unavailable();
		};
		line("198.51.100.1", "2026-12-04T09:30:00Z", 200, "shop.example.test");
		line("198.51.100.2", "2026-12-04T09:30:01Z", 200, "shop.example.test");
		line("203.0.113.5", "2026-12-04T09:30:02Z", 200, "shop.example.test");
		Map<String, Object> traffic = section("", 3600, "traffic");
		assertEquals(1, asked.size());
		assertTrue(reasons(traffic).contains("geo_unavailable"));
		List<Map<String, Object>> countries = list(data(traffic), "countries");
		assertEquals(List.of("unknown"), countries.stream().map(m -> m.get("code")).toList());
		assertEquals(List.of(3L), countries.stream().map(m -> m.get("count")).toList());
	}

	@Test
	void nonIpSkipsGeoLookup() {
		List<String> asked = new ArrayList<>();
		service.countryOf = ip -> {
			asked.add(ip);
			return GeoLookup.Country.unavailable();
		};
		line("not-an-ip", "2026-12-04T09:30:00Z", 200, "shop.example.test");
		line("198.51.100.0/24", "2026-12-04T09:30:01Z", 200, "shop.example.test");
		Map<String, Object> traffic = section("", 3600, "traffic");
		assertTrue(asked.isEmpty());
		assertFalse(reasons(traffic).contains("geo_unavailable"));
		assertEquals(List.of("unknown"), list(data(traffic), "countries").stream().map(m -> m.get("code")).toList());

		line("198.51.100.1", "2026-12-04T09:30:02Z", 200, "shop.example.test");
		assertTrue(reasons(section("", 3600, "traffic")).contains("geo_unavailable"));
		assertEquals(List.of("198.51.100.1"), asked);
	}

	@Test
	void serverListReadOnce() {
		int[] calls = { 0 };
		service.httpServers = () -> {
			calls[0]++;
			return servers;
		};
		service.snapshot("s-blog", 3600, NOW);
		assertEquals(1, calls[0]);

		calls[0] = 0;
		Map<String, Object> snap = service.snapshot("s-blog", 3600, NOW, servers);
		assertEquals(0, calls[0]);
		assertEquals("s-blog", snap.get("serverId"));
	}
}
