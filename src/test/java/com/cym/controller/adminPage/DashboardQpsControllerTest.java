package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.Map;
import java.util.function.BooleanSupplier;

import org.junit.jupiter.api.Test;

import com.cym.service.DashboardService;
import com.cym.service.QpsMonitorConf;
import com.cym.service.StatusEndpointApplier;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;

/** 首頁 QPS 端點（E-485）：看遠端節點時重試與停用不動本機 nginx */
class DashboardQpsControllerTest {

	private static class FakeApplier extends StatusEndpointApplier {
		int retries;
		int disables;
		boolean fail;

		@Override
		public void retry() {
			retries++;
			if (fail) {
				throw new IllegalStateException("/etc/nginx/nginx.conf");
			}
		}

		@Override
		public void disable() {
			disables++;
			if (fail) {
				throw new IllegalStateException("/etc/nginx/nginx.conf");
			}
		}
	}

	private final FakeApplier applier = new FakeApplier();

	private DashboardController controller(boolean remote) {
		DashboardService service = new DashboardService();
		ReflectUtil.setFieldValue(service, "remoteView", (BooleanSupplier) () -> remote);
		DashboardController controller = new DashboardController();
		controller.dashboardService = service;
		controller.statusEndpointApplier = applier;
		return controller;
	}

	@SuppressWarnings("unchecked")
	private static String reason(JsonResult result) {
		assertTrue(result.isSuccess());
		return (String) ((Map<String, Object>) result.getObj()).get("reason");
	}

	@Test
	void qpsReturnsSection() {
		assertEquals(QpsMonitorConf.REASON_DISABLED, reason(controller(false).qps()));
	}

	@Test
	void qpsReportsRemoteNode() {
		assertEquals(QpsMonitorConf.REMOTE_NODE, reason(controller(true).qps()));
	}

	@Test
	void retryAndDisableActOnLocalNode() {
		DashboardController controller = controller(false);

		controller.qpsRetry();
		controller.qpsDisable();

		assertEquals(1, applier.retries);
		assertEquals(1, applier.disables);
	}

	@Test
	void retryAndDisableSkipRemoteNode() {
		DashboardController controller = controller(true);

		assertEquals(QpsMonitorConf.REMOTE_NODE, reason(controller.qpsRetry()));
		assertEquals(QpsMonitorConf.REMOTE_NODE, reason(controller.qpsDisable()));
		assertEquals(0, applier.retries);
		assertEquals(0, applier.disables);
	}

	@Test
	void applierFailureStillReturnsSectionWithoutDetail() {
		applier.fail = true;
		DashboardController controller = controller(false);

		JsonResult retried = controller.qpsRetry();
		JsonResult disabled = controller.qpsDisable();

		assertEquals(QpsMonitorConf.REASON_DISABLED, reason(retried));
		assertEquals(QpsMonitorConf.REASON_DISABLED, reason(disabled));
		assertFalse(String.valueOf(retried.getObj()).contains("nginx.conf"));
		assertEquals(1, applier.retries);
		assertEquals(1, applier.disables);
	}
}
