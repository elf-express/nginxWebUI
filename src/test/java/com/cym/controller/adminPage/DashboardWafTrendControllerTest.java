package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.function.BiFunction;
import java.util.function.IntSupplier;
import java.util.function.LongFunction;
import java.util.function.Supplier;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import com.cym.config.AdminCsrfGuard;
import com.cym.model.Server;
import com.cym.model.WafEvent;
import com.cym.service.DashboardService;
import com.cym.service.DashboardTrafficReader;
import com.cym.service.WafEventService;
import com.cym.service.WafEventSyncService;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;

/** WAF 趨勢端點（E-939）：期間是保留天數內的整點小時數、站台規則與 snapshot 相同、不讀 access.log */
@SuppressWarnings("unchecked")
class DashboardWafTrendControllerTest {
	private final int[] listReads = { 0 };
	private final int[] logReads = { 0 };
	private DashboardService service;
	private DashboardController controller;

	@BeforeEach
	void setUp() {
		List<Server> servers = List.of(server("s-on", true), server("s-two", true), server("s-off", false));
		service = new DashboardService();
		ReflectUtil.setFieldValue(service, "httpServers", (Supplier<List<Server>>) () -> {
			listReads[0]++;
			return servers;
		});
		ReflectUtil.setFieldValue(service, "scan", (BiFunction<Instant, Instant, DashboardTrafficReader.Scan>) (from, to) -> {
			logReads[0]++;
			return new DashboardTrafficReader.Scan(List.of(), false, 0, null);
		});
		// 兩個站台各一筆，都在區間最後一毫秒
		ReflectUtil.setFieldValue(service, "wafEvents", (BiFunction<Long, Long, WafEventService.DashboardEvents>) (from,
				to) -> new WafEventService.DashboardEvents(List.of(event(to - 1, "s-on"), event(to - 1, "s-two")), false));
		// 同步到查詢當下，觀測範圍等於整個區間
		ReflectUtil.setFieldValue(service, "wafStatus",
				(LongFunction<WafEventSyncService.Status>) now -> new WafEventSyncService.Status(true, 30, now, now, null, null, null, null));
		retention(30);
		controller = new DashboardController();
		controller.dashboardService = service;
	}

	private void retention(int days) {
		ReflectUtil.setFieldValue(service, "retentionDays", (IntSupplier) () -> days);
	}

	private static Server server(String id, boolean enable) {
		Server s = new Server();
		s.setId(id);
		s.setServerName(id + ".example.test");
		s.setProxyType(0);
		s.setEnable(enable);
		s.setDef(0);
		s.setListen("80");
		return s;
	}

	private static WafEvent event(long at, String serverId) {
		WafEvent e = new WafEvent();
		e.setEventTime(at);
		e.setIp("198.51.100.9");
		e.setHost(serverId + ".example.test");
		return e;
	}

	private static Map<String, Object> obj(JsonResult result) {
		assertTrue(result.isSuccess(), result.getMsg());
		return (Map<String, Object>) result.getObj();
	}

	private static Map<String, Object> wafData(Map<String, Object> obj) {
		return (Map<String, Object>) ((Map<String, Object>) obj.get("waf")).get("data");
	}

	private static void assertBucketStep(long step, int minSize, Map<String, Object> obj) {
		List<Map<String, Object>> buckets = (List<Map<String, Object>>) wafData(obj).get("buckets");
		// 現在時間沒有對齊桶邊界時多一桶
		assertTrue(buckets.size() == minSize || buckets.size() == minSize + 1, "buckets: " + buckets.size());
		for (int i = 1; i < buckets.size(); i++) {
			assertEquals(step, (long) buckets.get(i).get("at") - (long) buckets.get(i - 1).get("at"), "bucket " + i);
		}
	}

	private static void assertRejected(String code, JsonResult result) {
		assertFalse(result.isSuccess());
		assertEquals(code, result.getMsg());
		assertNull(result.getObj());
	}

	/** 最後一列：上限若用 int 相乘會溢位成負數，連 1 小時都被擋 */
	@ParameterizedTest
	@CsvSource({ "3600, 30", "43200, 30", "2592000, 30", "86400, 1", "31536000, 365", "3600, 24856" })
	void customSpanAcceptsWholeHoursWithinRetention(Integer seconds, int retentionDays) {
		assertEquals(seconds, DashboardController.customSpan(seconds, retentionDays));
	}

	/** 第一列的秒數是 null */
	@ParameterizedTest
	@CsvSource({ ", 30", "0, 30", "-3600, 30", "1800, 30", "5400, 30", "2595600, 30", "90000, 1", "31539600, 365" })
	void customSpanRejectsOutsideWholeHoursAndRetention(Integer seconds, int retentionDays) {
		assertNull(DashboardController.customSpan(seconds, retentionDays));
	}

	@Test
	void wafTrendReturnsRequestedSpanForServer() {
		long before = System.currentTimeMillis();
		Map<String, Object> trend = obj(controller.wafTrend(" s-on ", 259200));
		long after = System.currentTimeMillis();

		assertEquals(List.of("generatedAt", "from", "to", "serverId", "waf"), List.copyOf(trend.keySet()));
		long to = (long) trend.get("to");
		assertTrue(to >= before && to <= after, "to: " + to);
		assertEquals(259_200_000L, to - (long) trend.get("from"));
		assertEquals("s-on", trend.get("serverId"));
		// 只算這個站台的那一筆
		assertEquals(1L, wafData(trend).get("blocks"));
		assertBucketStep(21_600_000L, 12, trend);
		assertEquals(1, listReads[0]);
		assertEquals(0, logReads[0]);
	}

	@Test
	void wafTrendWithoutServerCoversAllSites() {
		for (String blank : new String[] { null, "", " " }) {
			Map<String, Object> trend = obj(controller.wafTrend(blank, 43200));
			assertEquals("", trend.get("serverId"));
			assertEquals(43_200_000L, (long) trend.get("to") - (long) trend.get("from"));
			assertEquals(2L, wafData(trend).get("blocks"));
		}
		assertEquals(0, listReads[0]);
		assertEquals(0, logReads[0]);
	}

	@Test
	void wafTrendLimitFollowsRetentionSetting() {
		retention(7);
		assertTrue(controller.wafTrend("", 604800).isSuccess());
		assertRejected(DashboardController.INVALID_SECONDS, controller.wafTrend("", 608400));
		// 沒帶秒數不套用預設期間
		assertRejected(DashboardController.INVALID_SECONDS, controller.wafTrend("", null));
	}

	@Test
	void wafTrendRejectsUnknownServer() {
		assertRejected("invalid_server", controller.wafTrend("s-off", 3600));
		assertEquals(1, listReads[0]);

		// 秒數先驗，不合格就不取站台清單
		listReads[0] = 0;
		assertRejected("invalid_seconds", controller.wafTrend("s-off", 1800));
		assertEquals(0, listReads[0]);
	}

	@Test
	void wafTrendIsReadOnlyGet() {
		assertEquals(AdminCsrfGuard.Verdict.ALLOW,
				AdminCsrfGuard.check("GET", "/adminPage/dashboard/wafTrend", false, "t", null));
	}

	@Test
	void snapshotKeepsThreeSpans() {
		assertRejected("invalid_seconds", controller.snapshot("", 43200));
		assertBucketStep(3_600_000L, 24, obj(controller.snapshot("", 86400)));
	}
}
