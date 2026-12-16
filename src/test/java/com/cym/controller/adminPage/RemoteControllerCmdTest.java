package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

class RemoteControllerCmdTest {
	private final RemoteController controller = new RemoteController();
	private final InMemorySqlHelper db = new InMemorySqlHelper();
	private final MessageUtils messages = TestMessages.load();
	private final List<Long> waits = new ArrayList<>();
	private final List<String> calls = new CopyOnWriteArrayList<>();
	private HttpServer server;
	private String a, b;

	@BeforeEach
	void setUp() throws IOException {
		Admin admin = new Admin();
		admin.setType(0);
		ContextHolder.currentSet(new FakeContext("/adminPage/remote/cmdOver").session("admin", admin));
		RemoteService service = new RemoteService();
		ReflectUtil.setFieldValue(service, "sqlHelper", db);
		ReflectUtil.setFieldValue(controller, "remoteService", service);
		ReflectUtil.setFieldValue(controller, "sqlHelper", db);
		messages.setSettingService(new SettingService() {
			@Override public String get(String key) { return "en_US"; }
		});
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "confController", new ConfController() {
			private JsonResult result(String action) {
				calls.add("local-" + action);
				return renderSuccess("local-" + action);
			}

			@Override public JsonResult checkBase() { return result("checkBase"); }
			@Override public JsonResult reload(String path, String exe, String dir) { return result("reload"); }
			@Override public JsonResult replace(String json, String name) { return result("replace"); }
			@Override public JsonResult runCmd(String cmd, String type) { return result("runCmd"); }
		});
		controller.sleeper = waits::add;
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		for (String action : List.of("checkBase", "reload")) {
			server.createContext("/adminPage/conf/" + action, exchange -> {
				try (exchange) {
					calls.add(action + "-" + new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
					byte[] body = "{\"success\":true,\"obj\":\"remote-ok\"}".getBytes(StandardCharsets.UTF_8);
					exchange.sendResponseHeaders(200, body.length);
					exchange.getResponseBody().write(body);
				}
			});
		}
		server.start();
		a = node("A");
		b = node("B");
	}

	private String node(String key) {
		Remote node = new Remote();
		node.setIp("127.0.0.1");
		node.setPort(server.getAddress().getPort());
		node.setProtocol("http");
		node.setCreditKey(key);
		db.insertOrUpdate(node);
		return node.getId();
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		if (server != null) server.stop(0);
	}

	private void assertRejected(JsonResult<?> result, String key) {
		assertFalse(result.isSuccess());
		assertEquals(messages.get(key), result.getMsg());
		assertTrue(calls.isEmpty());
		assertTrue(waits.isEmpty());
	}

	@Test
	void noSelectionFails() {
		assertRejected(controller.cmdOver(null, "check", null), "remoteStr.noSelect");
		assertRejected(controller.cmdOver(new String[0], "check", null), "remoteStr.noSelect");
	}

	@Test
	void checkRunsLocalAfterRemote() {
		JsonResult<?> result = controller.cmdOver(new String[] { a, "local" }, "check", null);
		assertTrue(result.isSuccess());
		assertEquals("<span class='blue'>127.0.0.1:" + server.getAddress().getPort() + "> </span>remote-ok<br>"
				+ "<span class='blue'>" + messages.get("remoteStr.local") + "> </span>local-checkBase<br>", result.getObj());
	}

	@Test
	void nonReloadNeverWaits() {
		assertTrue(controller.cmdOver(new String[] { a, b }, "check", "5").isSuccess());
		assertEquals(List.of("checkBase-creditKey=A", "checkBase-creditKey=B"), calls);
		assertTrue(waits.isEmpty());
	}

	@Test
	void reloadWaitsPerNode() {
		assertTrue(controller.cmdOver(new String[] { a, b }, "reload", "2").isSuccess());
		assertEquals(List.of("reload-creditKey=A", "reload-creditKey=B"), calls);
		assertEquals(List.of(2000L, 2000L), waits);
	}

	@Test
	void reloadDefaultsToOneSecond() {
		for (String value : new String[] { null, "", "   " }) {
			waits.clear();
			assertTrue(controller.cmdOver(new String[] { a }, "reload", value).isSuccess());
			assertEquals(List.of(1000L), waits);
		}
	}

	@Test
	void reloadZeroDoesNotWait() {
		assertTrue(controller.cmdOver(new String[] { a }, "reload", "0").isSuccess());
		assertEquals(List.of("reload-creditKey=A"), calls);
		assertTrue(waits.isEmpty());
	}

	@Test
	void intervalOutOfRangeRejected() {
		for (String value : List.of("-1", "61", "abc", "1.5", "2147483648")) {
			assertRejected(controller.cmdOver(new String[] { a, "local" }, "reload", value), "remoteStr.intervalRange");
		}
	}

	@Test
	void intervalTrimmedAndFullWidthRejected() {
		assertRejected(controller.cmdOver(new String[] { a, "local" }, "reload", "２"), "remoteStr.intervalRange");
		assertTrue(controller.cmdOver(new String[] { a }, "reload", " 2 ").isSuccess());
		assertEquals(List.of(2000L), waits);
	}

	@Test
	void intervalRangeTranslated() {
		for (var properties : List.of(messages.getProperties(), messages.getPropertiesEN(), messages.getPropertiesTW())) {
			String message = properties.getProperty("remoteStr.intervalRange");
			assertNotNull(message);
			assertTrue(message.matches(".*\\b0\\b.*\\b60\\b.*"));
		}
	}
}
