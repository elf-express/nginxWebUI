package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.model.Server;
import com.cym.service.DashboardService;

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
}
