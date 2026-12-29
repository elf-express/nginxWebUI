package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.model.Server;
import com.cym.model.WafEvent;

/** 自訂區間的 WAF 趨勢（E-939）：桶寬、桶數與只算 WAF 區段 */
@SuppressWarnings("unchecked")
class DashboardWafTrendTest {
	private static final Instant NOW = Instant.parse("2026-12-29T00:00:00Z");

	private DashboardService service;
	private final List<WafEvent> events = new ArrayList<>();

	@BeforeEach
	void setUp() {
		events.clear();
		service = new DashboardService();
		service.scan = (from, to) -> {
			throw new AssertionError("wafTrend must not read access.log");
		};
		service.wafEvents = (from, to) -> new WafEventService.DashboardEvents(
				events.stream().filter(e -> e.getEventTime() >= from && e.getEventTime() < to).toList(), false);
		// 同步到查詢當下，觀測範圍等於整個區間
		service.wafStatus = to -> new WafEventSyncService.Status(true, 30, to, to, null, null, null, null);
	}

	private void event(long at, String host) {
		WafEvent e = new WafEvent();
		e.setId(String.valueOf(events.size() + 1));
		e.setEventTime(at);
		e.setIp("198.51.100.9");
		e.setIpKey("198.51.100.9");
		e.setHost(host);
		e.setAction(WafEventService.ACTION_BLOCK);
		events.add(e);
	}

	private static Server server(String id, String name) {
		Server s = new Server();
		s.setId(id);
		s.setServerName(name);
		s.setProxyType(0);
		s.setEnable(true);
		s.setDef(0);
		s.setListen("80");
		return s;
	}

	private static Map<String, Object> waf(Map<String, Object> trend) {
		return (Map<String, Object>) trend.get("waf");
	}

	private static Map<String, Object> data(Map<String, Object> trend) {
		return (Map<String, Object>) waf(trend).get("data");
	}

	@ParameterizedTest
	@CsvSource({ "3600, 60000", "86400, 3600000", "90000, 21600000", "604800, 21600000", "608400, 86400000",
			"31536000, 86400000" })
	void bucketWidthForAnySpan(int seconds, long width) {
		assertEquals(width, DashboardService.trendBucketMs(seconds));
	}

	@ParameterizedTest
	@ValueSource(ints = { 0, -3600 })
	void bucketWidthRejectsNonPositive(int seconds) {
		assertThrows(IllegalArgumentException.class, () -> DashboardService.trendBucketMs(seconds));
	}

	@Test
	void wafTrendReturnsOnlyWafSection() {
		Map<String, Object> trend = service.wafTrend("", 43200, NOW, List.of());
		assertEquals(List.of("generatedAt", "from", "to", "serverId", "waf"), List.copyOf(trend.keySet()));
		assertEquals(NOW.toEpochMilli(), trend.get("generatedAt"));
		assertEquals(NOW.toEpochMilli(), trend.get("to"));
		assertEquals(43_200_000L, (long) trend.get("to") - (long) trend.get("from"));
		assertEquals(DashboardService.COMPLETE, waf(trend).get("status"));
	}

	@ParameterizedTest
	@CsvSource({ "2026-12-29T00:00:00Z, 43200, 12, 3600000, 2026-12-28T12:00:00Z",
			"2026-12-29T00:00:00Z, 259200, 12, 21600000, 2026-12-26T00:00:00Z",
			"2026-12-29T00:00:00Z, 2592000, 30, 86400000, 2026-11-29T00:00:00Z",
			"2026-12-29T00:30:00Z, 43200, 13, 3600000, 2026-12-28T12:00:00Z",
			"2026-12-29T00:30:00Z, 259200, 13, 21600000, 2026-12-26T00:00:00Z",
			"2026-12-29T00:30:00Z, 2592000, 31, 86400000, 2026-11-29T00:00:00Z" })
	void wafTrendBucketsForCustomSpans(Instant now, int seconds, int size, long width, Instant firstBucket) {
		long to = now.toEpochMilli();
		long from = to - seconds * 1000L;
		long first = firstBucket.toEpochMilli();
		int middle = size / 2;
		// 區間是 [from, to)：第一筆與最後一筆在區間外，不計入
		event(from - 1, null);
		event(from, null);
		event(from + 1, null);
		event(first + width, null);
		event(first + 2 * width - 1, null);
		event(first + middle * width, null);
		event(first + middle * width + 1, null);
		event(first + middle * width + 2, null);
		event(to - 1, null);
		event(to, null);
		Long[] counts = new Long[size];
		Arrays.fill(counts, 0L);
		counts[0] = 2L;
		counts[1] = 2L;
		counts[middle] = 3L;
		counts[size - 1] = 1L;

		Map<String, Object> data = data(service.wafTrend("", seconds, now, List.of()));

		List<Map<String, Object>> buckets = (List<Map<String, Object>>) data.get("buckets");
		assertEquals(size, buckets.size());
		for (int i = 0; i < size; i++) {
			assertEquals(first + i * width, buckets.get(i).get("at"), "bucket " + i);
		}
		assertEquals(List.of(counts), buckets.stream().map(b -> b.get("count")).toList());
		assertEquals(8L, data.get("blocks"));
	}

	@Test
	void wafTrendTreatsBlankServerIdAsAll() {
		event(NOW.toEpochMilli() - 1, "shop.example.test");
		for (String blank : new String[] { null, "", " " }) {
			Map<String, Object> trend = service.wafTrend(blank, 43200, NOW, List.of());
			assertEquals("", trend.get("serverId"));
			assertEquals(1L, data(trend).get("blocks"));
		}
	}

	@Test
	void wafTrendFiltersByServer() {
		event(NOW.toEpochMilli() - 2, "shop.example.test");
		event(NOW.toEpochMilli() - 1, "blog.example.test");
		List<Server> servers = List.of(server("s-shop", "shop.example.test"), server("s-blog", "blog.example.test"));
		Map<String, Object> trend = service.wafTrend(" s-blog ", 43200, NOW, servers);
		assertEquals("s-blog", trend.get("serverId"));
		assertEquals(1L, data(trend).get("blocks"));
	}

	@Test
	void retentionDaysComesFromSource() {
		assertEquals(WafEventSyncService.DEFAULT_RETENTION_DAYS, service.wafRetentionDays());
		int[] days = { 7 };
		// init() 建立方法參照時這三個不能是 null，其餘 @Inject 欄位呼叫時才用到
		service.geoLookup = new GeoLookup();
		service.wafEventService = new WafEventService();
		service.wafEventSyncService = new WafEventSyncService() {
			@Override
			public int retentionDays() {
				return days[0];
			}
		};
		service.init();
		assertEquals(7, service.wafRetentionDays());
		// 改設定後不必重啟
		days[0] = 45;
		assertEquals(45, service.wafRetentionDays());
	}
}
