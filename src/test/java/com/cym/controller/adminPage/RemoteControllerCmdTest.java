package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.controller.api.NginxApiController;
import com.cym.model.Admin;
import com.cym.model.AdminGroup;
import com.cym.model.Remote;
import com.cym.service.AdminService;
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
	private final List<String> runArgs = new ArrayList<>();
	private final List<String> remoteArgs = new CopyOnWriteArrayList<>();
	private List<String> startList = new ArrayList<>(List.of("/usr/sbin/nginx -c /etc/nginx/nginx.conf",
			"systemctl start nginx", "service nginx start"));
	private List<String> stopList = List.of("/usr/sbin/nginx  -s stop ", "pkill nginx",
			"taskkill /f /im nginx.exe", "systemctl stop nginx", "service nginx stop");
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
		ReflectUtil.setFieldValue(controller, "nginxApiController", new NginxApiController() {
			@Override public JsonResult<List<String>> getNginxStartCmd() { return renderSuccess(startList); }
			@Override public JsonResult<List<String>> getNginxStopCmd() { return renderSuccess(stopList); }
		});
		ReflectUtil.setFieldValue(controller, "confController", new ConfController() {
			private JsonResult result(String action) {
				calls.add("local-" + action);
				return renderSuccess("local-" + action);
			}

			@Override public JsonResult checkBase() { return result("checkBase"); }
			@Override public JsonResult reload(String path, String exe, String dir) { return result("reload"); }
			@Override public String getReplaceJson() { return "{}"; }
			@Override public JsonResult replace(String json, String name) { return result("replace"); }
			@Override public JsonResult runCmd(String cmd, String type) { runArgs.add(cmd); return result("runCmd"); }
		});
		controller.sleeper = waits::add;
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		for (String action : List.of("checkBase", "reload", "replace", "runCmd", "update")) {
			server.createContext("/adminPage/conf/" + action, exchange -> {
				try (exchange) {
					String form = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
					calls.add(action + "-" + form);
					if ("runCmd".equals(action)) {
						for (String field : form.split("&")) {
							if (field.startsWith("cmd=")) remoteArgs.add(URLDecoder.decode(field.substring(4), StandardCharsets.UTF_8));
						}
					}
					byte[] body = "{\"success\":true,\"obj\":\"remote-ok\"}".getBytes(StandardCharsets.UTF_8);
					exchange.sendResponseHeaders(200, body.length);
					exchange.getResponseBody().write(body);
				}
			});
		}
		server.createContext("/", exchange -> {
			try (exchange) {
				calls.add("other-" + exchange.getRequestURI().getPath());
				exchange.sendResponseHeaders(404, -1);
			}
		});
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
		assertTrue(runArgs.isEmpty());
		assertTrue(remoteArgs.isEmpty());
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

	private JsonResult<?> send(String cmd) {
		return controller.cmdOver(new String[] { a, "local" }, cmd, "0");
	}

	@Test
	void fixedCommandsStillRun() {
		for (String cmd : List.of("check", "replace", "reload")) assertTrue(send(cmd).isSuccess());
		assertEquals(List.of("checkBase-creditKey=A", "local-checkBase", "replace-creditKey=A",
				"local-replace", "reload-creditKey=A", "local-reload"), calls);
	}

	@Test
	void startAndStopFromCurrentListsRun() {
		assertTrue(send("startNginx systemctl start nginx").isSuccess());
		assertTrue(calls.get(0).startsWith("runCmd-"));
		assertEquals(List.of("systemctl start nginx"), runArgs);
		assertEquals(runArgs, remoteArgs);
		runArgs.clear();
		assertTrue(controller.cmdOver(new String[] { "local" }, "stopNginx pkill nginx", null).isSuccess());
		assertEquals(List.of("pkill nginx"), runArgs);
	}

	@Test
	void invalidCommandsRejected() {
		for (String cmd : new String[] { "update", "", null, " check", "check ", "check\n", "CHECK",
				"../main/autoUpdate", "checkBase", "runCmd", "startNginx rm -rf /", "startNginx", "startNginx ",
				"stopNginx  pkill nginx", "startNginx stopNginx pkill nginx", "stopNginx systemctl start nginx" }) {
			assertRejected(send(cmd), "remoteStr.cmdInvalid");
		}
	}

	@Test
	void allowlistBeforeInterval() {
		assertRejected(controller.cmdOver(new String[] { a, "local" }, "update", "99"), "remoteStr.cmdInvalid");
	}

	@Test
	void noSelectBeforeAllowlist() {
		assertRejected(controller.cmdOver(null, "update", null), "remoteStr.noSelect");
	}

	@Test
	void allowlistBeforePermission() {
		Admin user = new Admin();
		user.setType(1);
		ContextHolder.currentSet(new FakeContext("/adminPage/remote/cmdOver").session("admin", user));
		assertRejected(controller.cmdOver(new String[] { a }, "update", null), "remoteStr.cmdInvalid");
	}

	private void loginLimitedWithNodeA() {
		AdminService admins = new AdminService();
		ReflectUtil.setFieldValue(admins, "sqlHelper", db);
		ReflectUtil.setFieldValue(ReflectUtil.getFieldValue(controller, "remoteService"), "adminService", admins);
		Admin limited = new Admin();
		limited.setId("limited");
		limited.setName("limited");
		limited.setType(1);
		db.insertOrUpdate(limited);
		AdminGroup membership = new AdminGroup();
		membership.setAdminId("limited");
		membership.setGroupId("own");
		db.insertOrUpdate(membership);
		Remote node = db.findById(a, Remote.class);
		node.setParentId("own");
		db.insertOrUpdate(node);
		ContextHolder.currentSet(new FakeContext("/adminPage/remote/cmdOver").session("admin", limited));
	}

	@Test
	void limitedLocalTargetRejectedBeforeAnyCall() {
		loginLimitedWithNodeA();
		assertRejected(controller.cmdOver(new String[] { a, "local" }, "check", null), "remoteStr.noPermission");
		assertRejected(controller.cmdOver(new String[] { "local", a }, "check", null), "remoteStr.noPermission");
	}

	@Test
	void limitedLocalOnlyRejected() {
		loginLimitedWithNodeA();
		assertRejected(controller.cmdOver(new String[] { "local" }, "check", null), "remoteStr.noPermission");
	}

	@Test
	void limitedOwnNodeStillRuns() {
		loginLimitedWithNodeA();
		assertTrue(controller.cmdOver(new String[] { a }, "check", null).isSuccess());
		assertEquals(List.of("checkBase-creditKey=A"), calls);
	}

	@Test
	void allowlistAndIntervalStillBeforeLocalPermission() {
		loginLimitedWithNodeA();
		assertRejected(controller.cmdOver(new String[] { "local" }, "update", null), "remoteStr.cmdInvalid");
		assertRejected(controller.cmdOver(new String[] { a, "local" }, "reload", "99"), "remoteStr.intervalRange");
	}

	@Test
	void nullCommandListsOnlyAllowFixed() {
		startList = stopList = null;
		assertRejected(send("startNginx systemctl start nginx"), "remoteStr.cmdInvalid");
		assertRejected(send("stopNginx pkill nginx"), "remoteStr.cmdInvalid");
		assertTrue(send("check").isSuccess());
	}

	@Test
	void nullResultRejectsStart() {
		controller.nginxApiController = new NginxApiController() {
			@Override public JsonResult<List<String>> getNginxStartCmd() { return null; }
		};
		assertRejected(send("startNginx systemctl start nginx"), "remoteStr.cmdInvalid");
	}

	@Test
	void fixedCommandsDoNotReadNginxLists() {
		controller.nginxApiController = null;
		assertTrue(send("check").isSuccess());
	}

	@Test
	void staleStartCommandRejected() {
		String old = "startNginx " + startList.get(0);
		assertTrue(send(old).isSuccess());
		assertEquals(List.of(startList.get(0)), remoteArgs);
		calls.clear();
		runArgs.clear();
		remoteArgs.clear();
		startList.set(0, "/opt/nginx/sbin/nginx -c /opt/nginx/conf/nginx.conf");
		assertRejected(send(old), "remoteStr.cmdInvalid");
	}

	@Test
	void exactWhitespaceStopCommandPasses() {
		String cmd = "/usr/sbin/nginx  -s stop ";
		assertTrue(send("stopNginx " + cmd).isSuccess());
		assertEquals(List.of(cmd), runArgs);
		assertEquals(runArgs, remoteArgs);
	}

	@Test
	void ampersandPathPassesThrough() {
		String cmd = "/opt/a&b/nginx -c /opt/a&b/nginx.conf";
		startList.add(cmd);
		assertTrue(controller.cmdOver(new String[] { a }, "startNginx " + cmd, null).isSuccess());
		assertEquals(List.of(cmd), remoteArgs);
	}

	@Test
	void cmdInvalidTranslated() {
		String key = "remoteStr.cmdInvalid";
		assertNotNull(messages.getProperties().getProperty(key));
		assertNotNull(messages.getPropertiesTW().getProperty(key));
		String english = messages.getPropertiesEN().getProperty(key);
		assertNotNull(english);
		assertFalse(english.matches(".*[\u3400-\u9FFF].*"));
	}
}
