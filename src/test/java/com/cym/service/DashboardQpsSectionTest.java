package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.time.Instant;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

/** 首頁 QPS 區段（E-485）：狀態優先於採樣結果，看遠端節點時不回本機數字 */
class DashboardQpsSectionTest {
	private static final List<Map<String, Object>> SERIES = List.of(Map.of("at", 1L), Map.of("at", 2L, "rate", 1.5));
	private static final DashboardQpsCollector.Result OK = new DashboardQpsCollector.Result(null, 2.0, 60.0, 1000L, 61000L, SERIES);

	@SuppressWarnings("unchecked")
	private static Map<String, Object> data(Map<String, Object> section) {
		return (Map<String, Object>) section.get("data");
	}

	@Test
	void appliedWithResultIsComplete() {
		Map<String, Object> section = DashboardService.qpsSection(QpsMonitorConf.APPLIED, null, OK);

		assertEquals(DashboardService.COMPLETE, section.get("status"));
		assertEquals("", section.get("reason"));
		assertEquals(1000L, section.get("observedFrom"));
		assertEquals(61000L, section.get("observedTo"));
		Map<String, Object> data = data(section);
		assertEquals("instance", data.get("scope"));
		assertEquals(Boolean.TRUE, data.get("includesMonitorRequests"));
		assertEquals(Double.valueOf(60.0), data.get("windowSeconds"));
		assertEquals(Double.valueOf(2.0), data.get("rate"));
		assertEquals(SERIES, data.get("series"));
	}

	@Test
	void stateReasonsWin() {
		assertEquals(QpsMonitorConf.PENDING_CHANGES, DashboardService.qpsSection(QpsMonitorConf.PENDING, null, OK).get("reason"));
		assertEquals(QpsMonitorConf.PORT_IN_USE,
				DashboardService.qpsSection(QpsMonitorConf.PENDING, QpsMonitorConf.PORT_IN_USE, OK).get("reason"));
		assertEquals(QpsMonitorConf.APPLY_FAILED, DashboardService.qpsSection("failed:reloadFailed", null, OK).get("reason"));
		assertEquals(QpsMonitorConf.REASON_DISABLED, DashboardService.qpsSection(QpsMonitorConf.DISABLED, null, OK).get("reason"));
		Map<String, Object> pending = DashboardService.qpsSection(QpsMonitorConf.PENDING, null, OK);
		assertEquals(DashboardService.UNAVAILABLE, pending.get("status"));
		assertFalse(pending.containsKey("data"));
	}

	@Test
	void everyFailedStateIsReportedAsApplyFailedWithoutInternalDetail() {
		for (String inner : List.of(StatusEndpointApplier.UNEXPECTED_ERROR, StatusEndpointApplier.RESTORE_FAILED,
				StatusEndpointApplier.INVALID_SETTINGS, StatusEndpointApplier.VERIFY_FAILED, "")) {
			Map<String, Object> section = DashboardService.qpsSection(QpsMonitorConf.failed(inner), null, OK);

			assertEquals(Map.of("status", DashboardService.UNAVAILABLE, "reason", QpsMonitorConf.APPLY_FAILED), section, inner);
		}
	}

	@Test
	void appliedButCollectorUnavailableUsesCollectorReason() {
		DashboardQpsCollector.Result warming = new DashboardQpsCollector.Result(QpsMonitorConf.WARMING_UP, null, null, null, null, SERIES);

		Map<String, Object> section = DashboardService.qpsSection(QpsMonitorConf.APPLIED, null, warming);

		assertEquals(DashboardService.UNAVAILABLE, section.get("status"));
		assertEquals(QpsMonitorConf.WARMING_UP, section.get("reason"));
		assertFalse(section.containsKey("data"));
		assertEquals(QpsMonitorConf.WARMING_UP, DashboardService.qpsSection(QpsMonitorConf.APPLIED, null, null).get("reason"));
	}

	@Test
	void remoteViewSkipsLocalSource() {
		int[] calls = { 0 };
		DashboardService service = new DashboardService();
		service.qpsSource = () -> {
			calls[0]++;
			return DashboardService.qpsSection(QpsMonitorConf.APPLIED, null, OK);
		};
		service.remoteView = () -> true;

		Map<String, Object> section = service.qpsSection();

		assertEquals(QpsMonitorConf.REMOTE_NODE, section.get("reason"));
		assertFalse(section.containsKey("data"));
		assertEquals(0, calls[0]);
		assertTrue(service.viewingRemote());
	}

	@Test
	void sourceFailureIsGuarded() {
		DashboardService service = new DashboardService();
		service.remoteView = () -> false;
		service.qpsSource = () -> {
			throw new IllegalStateException("boom");
		};

		Map<String, Object> section = service.qpsSection();

		assertEquals(DashboardService.UNAVAILABLE, section.get("status"));
		assertEquals("error", section.get("reason"));
	}

	@Test
	void defaultsToDisabledWithoutRequestContext() {
		DashboardService service = new DashboardService();

		assertFalse(service.viewingRemote());
		assertEquals(QpsMonitorConf.REASON_DISABLED, service.qpsSection().get("reason"));
	}

	@Test
	void snapshotCarriesQpsSectionRegardlessOfServerFilter() {
		DashboardService service = new DashboardService();
		service.httpServers = List::of;
		service.scan = (from, to) -> new DashboardTrafficReader.Scan(List.of(), false, 0, null);
		service.countryOf = ip -> GeoLookup.Country.none();
		service.wafEvents = (from, to) -> new WafEventService.DashboardEvents(List.of(), false);
		service.wafStatus = now -> new WafEventSyncService.Status(true, 30, now, now, null, null, null, null);
		service.remoteView = () -> false;
		service.qpsSource = () -> DashboardService.unavailable(QpsMonitorConf.WARMING_UP);

		Map<String, Object> snapshot = service.snapshot("", 3600, Instant.now(), List.of());
		Map<String, Object> filtered = service.snapshot("s-any", 3600, Instant.now(), List.of());

		@SuppressWarnings("unchecked")
		Map<String, Object> qps = (Map<String, Object>) snapshot.get("qps");
		assertEquals(QpsMonitorConf.WARMING_UP, qps.get("reason"));
		assertEquals(qps, filtered.get("qps"));
	}

	@Test
	void snapshotSurvivesQpsFailure() {
		DashboardService service = new DashboardService();
		service.httpServers = List::of;
		service.scan = (from, to) -> new DashboardTrafficReader.Scan(List.of(), false, 0, null);
		service.countryOf = ip -> GeoLookup.Country.none();
		service.wafEvents = (from, to) -> new WafEventService.DashboardEvents(List.of(), false);
		service.wafStatus = now -> new WafEventSyncService.Status(true, 30, now, now, null, null, null, null);
		service.remoteView = () -> {
			throw new IllegalStateException("boom");
		};

		Map<String, Object> snapshot = service.snapshot("", 3600, Instant.now(), List.of());

		@SuppressWarnings("unchecked")
		Map<String, Object> qps = (Map<String, Object>) snapshot.get("qps");
		assertEquals("error", qps.get("reason"));
		assertNotNull(snapshot.get("traffic"));
		assertNotNull(snapshot.get("waf"));
	}
}
