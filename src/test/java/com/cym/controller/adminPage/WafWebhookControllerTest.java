package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Admin;
import com.cym.model.OperateLog;
import com.cym.model.Setting;
import com.cym.service.OperateLogService;
import com.cym.service.SettingService;
import com.cym.service.WafWebhookService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

/** E-952：WAF Webhook 端點的回應、操作紀錄與唯讀 */
class WafWebhookControllerTest {
	private static final String URL = "https://hooks.example.test/waf?token=s3cr3t-token";

	private InMemorySqlHelper sql;
	private SettingService settings;
	private MessageUtils messages;
	private WafWebhookController controller;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		messages = TestMessages.load();
		ReflectUtil.setFieldValue(messages, "settingService", settings);
		WafWebhookService service = new WafWebhookService();
		ReflectUtil.setFieldValue(service, "settingService", settings);
		OperateLogService operateLogs = new OperateLogService();
		ReflectUtil.setFieldValue(operateLogs, "sqlHelper", sql);

		controller = new WafWebhookController() {
			@Override public Admin getAdmin() {
				Admin admin = new Admin();
				admin.setName("tester");
				return admin;
			}
		};
		ReflectUtil.setFieldValue(controller, "m", messages);
		controller.wafWebhookService = service;
		controller.operateLogService = operateLogs;
	}

	/** setting 表逐列的 id、key、value */
	private List<String> settingRows() {
		return sql.findAll(Setting.class).stream().map(s -> s.getId() + "|" + s.getKey() + "|" + s.getValue()).toList();
	}

	/** 操作紀錄逐列的帳號、變更前、變更後 */
	private List<String> operateLogRows() {
		return sql.findAll(OperateLog.class).stream()
				.map(l -> l.getAdminName() + "|" + l.getBeforeConf() + "|" + l.getAfterConf()).toList();
	}

	@Test
	void saveInvalidReturnsWafWebhookInvalid() {
		assertTrue(controller.save("true", URL, "10", "25").isSuccess());
		List<String> settingsBefore = settingRows();
		List<String> logsBefore = operateLogRows();

		JsonResult r = controller.save("true", "ftp://x", "10", "25");

		assertFalse(r.isSuccess());
		assertEquals("WAF_WEBHOOK_INVALID", r.getStatus());
		assertNotNull(r.getMsg());
		assertEquals(messages.get("commonStr.error"), r.getMsg());
		assertEquals(settingsBefore, settingRows());
		assertEquals(logsBefore, operateLogRows());
	}

	@Test
	void saveWritesOperateLogWithoutUrl() {
		assertTrue(controller.save("true", URL, "10", "25").isSuccess());
		assertTrue(controller.save("false", URL, "10", "25").isSuccess());

		assertEquals(List.of("tester||[CrowdSec] WAF webhook saved (enabled=true)",
				"tester||[CrowdSec] WAF webhook saved (enabled=false)"), operateLogRows());
	}

	@Test
	void settingsReadWritesNothing() {
		assertTrue(controller.save("true", URL, "10", "25").isSuccess());
		settings.set(WafWebhookService.KEY_NOTIFIED_AT, "1798531200000");
		settings.set(WafWebhookService.KEY_FAILURE_AT, "1798531260000");
		settings.set(WafWebhookService.KEY_FAILURE, "http");
		settings.set(WafWebhookService.KEY_FAILURE_STATUS, "500");
		List<String> settingsBefore = settingRows();
		List<String> logsBefore = operateLogRows();

		JsonResult r = controller.settings();

		assertTrue(r.isSuccess());
		assertEquals(Map.of("enabled", true, "url", URL, "windowMinutes", 10, "threshold", 25, "lastFailureAt",
				1798531260000L, "lastFailure", "http", "httpStatus", 500), r.getObj());
		assertEquals(settingsBefore, settingRows());
		assertEquals(logsBefore, operateLogRows());
	}

	/** 綁 127.0.0.1 隨機埠的收件端：記下請求路徑，固定回 status */
	private static HttpServer receiver(int status, List<String> paths) throws IOException {
		HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/", ex -> {
			ex.getRequestBody().readAllBytes();
			paths.add(ex.getRequestURI().getPath());
			ex.sendResponseHeaders(status, -1);
		});
		server.start();
		return server;
	}

	private static Map<String, Object> delivery(boolean ok, String reason, Integer httpStatus) {
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("ok", ok);
		obj.put("reason", reason);
		obj.put("httpStatus", httpStatus);
		return obj;
	}

	@Test
	void testUrlLengthLimit() throws IOException {
		List<String> paths = new CopyOnWriteArrayList<>();
		HttpServer server = receiver(200, paths);
		try {
			String prefix = "http://127.0.0.1:" + server.getAddress().getPort();
			String longestPath = "/" + "a".repeat(2048 - prefix.length() - 1);

			for (String url : new String[] { prefix + longestPath + "a", "ftp://x", " ", null }) {
				JsonResult rejected = controller.test(url, "10", "25");
				assertFalse(rejected.isSuccess());
				assertEquals("WAF_WEBHOOK_INVALID", rejected.getStatus());
				assertEquals(messages.get("commonStr.error"), rejected.getMsg());
			}
			assertEquals(List.of(), paths);

			JsonResult sent = controller.test("  " + prefix + longestPath + " ", "10", "25");
			assertTrue(sent.isSuccess());
			assertEquals(delivery(true, null, null), sent.getObj());
			assertEquals(List.of(longestPath), paths);
		} finally {
			server.stop(0);
		}
	}

	@Test
	void testFailureIsSuccessTrueWithOkFalse() throws IOException {
		assertTrue(controller.save("false", URL, "10", "25").isSuccess());
		List<String> settingsBefore = settingRows();
		List<String> logsBefore = operateLogRows();
		HttpServer server = receiver(503, new CopyOnWriteArrayList<>());
		try {
			JsonResult r = controller.test("http://127.0.0.1:" + server.getAddress().getPort() + "/hook", null, null);

			assertTrue(r.isSuccess());
			assertEquals(delivery(false, "http", 503), r.getObj());
		} finally {
			server.stop(0);
		}
		assertEquals(settingsBefore, settingRows());
		assertEquals(logsBefore, operateLogRows());
	}
}
