package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.BiFunction;
import java.util.function.Function;
import java.util.function.LongFunction;
import java.util.function.Supplier;

import org.junit.jupiter.api.Test;

import com.cym.model.Server;
import com.cym.service.DashboardService;
import com.cym.service.DashboardTrafficReader;
import com.cym.service.GeoLookup;
import com.cym.service.WafEventService;
import com.cym.service.WafEventSyncService;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;

/** 首頁儀表板端點的參數：期間只接受三個值、站台必須是啟用中的 HTTP 站台 */
class DashboardControllerTest {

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

	@Test
	void rejectsUnknownSeconds() {
		assertNull(DashboardController.span(60));
		assertNull(DashboardController.span(0));
		assertNull(DashboardController.span(-3600));
		assertNull(DashboardController.span(Integer.MAX_VALUE));
	}

	@Test
	void defaultsToAllAnd86400() {
		assertEquals(86400, DashboardController.span(null));
		assertEquals(3600, DashboardController.span(3600));
		assertEquals(86400, DashboardController.span(86400));
		assertEquals(604800, DashboardController.span(604800));
	}

	@Test
	void rejectsUnknownOrDisabledServer() {
		List<Server> servers = new ArrayList<>();
		servers.add(server("s-on", true));
		servers.add(server("s-off", false));
		assertTrue(DashboardService.isSelectable(servers, "s-on"));
		assertFalse(DashboardService.isSelectable(servers, "s-off"));
		assertFalse(DashboardService.isSelectable(servers, "s-missing"));
		assertFalse(DashboardService.isSelectable(List.of(), "s-on"));
	}

	@Test
	@SuppressWarnings("unchecked")
	void serversListsOnlySelectableHttpServers() {
		Server unnamed = server("s-descr", true);
		unnamed.setServerName("");
		unnamed.setDescr("described");
		// httpServers 是 snapshot 驗證 serverId 用的同一份清單（只含 HTTP 站台）
		List<Server> servers = List.of(server("s-on", true), server("s-off", false), unnamed);
		DashboardService service = new DashboardService();
		ReflectUtil.setFieldValue(service, "httpServers", (Supplier<List<Server>>) () -> servers);
		DashboardController controller = new DashboardController();
		controller.dashboardService = service;

		JsonResult result = controller.servers();

		assertTrue(result.isSuccess());
		List<Map<String, String>> rows = (List<Map<String, String>>) result.getObj();
		assertEquals(List.of(Map.of("id", "s-on", "name", "s-on.example.test"), Map.of("id", "s-descr", "name", "described")), rows);
		for (Map<String, String> row : rows) {
			assertTrue(DashboardService.isSelectable(servers, row.get("id")));
		}
	}

	@Test
	void singleServerRuleMatchesListRule() {
		Server nullEnable = server("s-null", true);
		nullEnable.setEnable(null);
		Server noId = server("s-x", true);
		noId.setId(null);
		assertTrue(DashboardService.isSelectable(server("s-on", true)));
		assertFalse(DashboardService.isSelectable(server("s-off", false)));
		assertFalse(DashboardService.isSelectable(nullEnable));
		assertFalse(DashboardService.isSelectable(noId));
		assertFalse(DashboardService.isSelectable((Server) null));
		assertFalse(DashboardService.isSelectable(List.of(nullEnable), "s-null"));
	}

	@Test
	@SuppressWarnings("unchecked")
	void serversFallsBackToIdWhenNameAndDescrAreBlank() {
		Server blank = server("s-blank", true);
		blank.setServerName("");
		blank.setDescr("");
		Server noId = server("s-x", true);
		noId.setId(null);
		List<Server> servers = new ArrayList<>();
		servers.add(blank);
		servers.add(null);
		servers.add(noId);
		DashboardService service = new DashboardService();
		ReflectUtil.setFieldValue(service, "httpServers", (Supplier<List<Server>>) () -> servers);
		DashboardController controller = new DashboardController();
		controller.dashboardService = service;

		List<Map<String, String>> rows = (List<Map<String, String>>) controller.servers().getObj();

		assertEquals(List.of(Map.of("id", "s-blank", "name", "s-blank")), rows);
	}

	@Test
	void snapshotReadsServerListOnce() {
		List<Server> servers = List.of(server("s-on", true), server("s-off", false));
		int[] calls = { 0 };
		DashboardService service = new DashboardService();
		ReflectUtil.setFieldValue(service, "httpServers", (Supplier<List<Server>>) () -> {
			calls[0]++;
			return servers;
		});
		ReflectUtil.setFieldValue(service, "scan", (BiFunction<Instant, Instant, DashboardTrafficReader.Scan>) (from,
				to) -> new DashboardTrafficReader.Scan(List.of(), false, 0, null));
		ReflectUtil.setFieldValue(service, "countryOf", (Function<String, GeoLookup.Country>) ip -> GeoLookup.Country.none());
		ReflectUtil.setFieldValue(service, "wafEvents",
				(BiFunction<Long, Long, WafEventService.DashboardEvents>) (from, to) -> new WafEventService.DashboardEvents(List.of(), false));
		ReflectUtil.setFieldValue(service, "wafStatus",
				(LongFunction<WafEventSyncService.Status>) now -> new WafEventSyncService.Status(true, 30, now, now, null, null, null, null));
		DashboardController controller = new DashboardController();
		controller.dashboardService = service;

		JsonResult ok = controller.snapshot("s-on", 3600);
		assertTrue(ok.isSuccess());
		assertEquals(1, calls[0]);

		calls[0] = 0;
		JsonResult bad = controller.snapshot("s-off", null);
		assertFalse(bad.isSuccess());
		assertEquals(DashboardController.INVALID_SERVER, bad.getMsg());
		assertEquals(1, calls[0]);
	}
}
