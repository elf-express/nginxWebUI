package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;
import static java.nio.charset.StandardCharsets.UTF_8;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.util.HashMap;
import java.util.List;
import com.cym.controller.api.NginxApiController;
import com.cym.utils.JsonResult;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.ext.AsycPack;
import com.cym.ext.HaConfig;
import com.cym.ext.RemoteView;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.ConfService;
import com.cym.service.HaService;
import com.cym.service.HaSyncService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

class RemoteControllerCreditKeyTest {
	private record Call(String method, URI uri, Map<String, String> form) {}
	private final List<Call> calls = new CopyOnWriteArrayList<>();
	private final Remote remote = new Remote();
	private final Admin admin = new Admin();
	private final FakeContext context = new FakeContext("/adminPage/remote/allTable")
			.session("admin", admin).session("localType", "local");
	private final RemoteController controller = new RemoteController() {
		@Override
		public Map<String, Object> version() {
			return Map.of("version", "local", "nginx", 1);
		}
	};
	private HttpServer server;

	@BeforeEach
	void setUp() throws IOException {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/", exchange -> {
			try (exchange) {
				String body = new String(exchange.getRequestBody().readAllBytes(), UTF_8);
				Map<String, String> form = new HashMap<>();
				for (String pair : body.split("&")) {
					String[] parts = pair.split("=", 2);
					if (parts.length == 2) form.put(URLDecoder.decode(parts[0], UTF_8), URLDecoder.decode(parts[1], UTF_8));
				}
				URI uri = exchange.getRequestURI();
				calls.add(new Call(exchange.getRequestMethod(), uri, form));
				String reply = switch (uri.getPath()) {
					case "/adminPage/remote/version" -> "{\"version\":\"stub\",\"nginx\":1}";
					case "/adminPage/remote/readContent" -> "worker_processes 1;";
					default -> "{\"success\":true,\"obj\":\"ok\"}";
				};
				byte[] bytes = reply.getBytes(UTF_8);
				exchange.sendResponseHeaders(200, bytes.length);
				exchange.getResponseBody().write(bytes);
			}
		});
		server.start();
		remote.setIp("127.0.0.1");
		remote.setProtocol("http");
		remote.setPort(server.getAddress().getPort());
		remote.setCreditKey("k1");
		InMemorySqlHelper db = new InMemorySqlHelper();
		db.insertOrUpdate(remote);
		RemoteService service = new RemoteService();
		ReflectUtil.setFieldValue(service, "sqlHelper", db);
		ReflectUtil.setFieldValue(controller, "sqlHelper", db);
		ReflectUtil.setFieldValue(controller, "remoteService", service);
		SettingService settings = new SettingService() {
			@Override
			public String get(String key) { return null; }
		};
		var messages = TestMessages.load();
		messages.setSettingService(settings);
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "nginxApiController", new NginxApiController() {
			@Override public JsonResult<List<String>> getNginxStartCmd() { return renderSuccess(List.of("nginx")); }
			@Override public JsonResult<List<String>> getNginxStopCmd() { return renderSuccess(List.of()); }
		});
		ReflectUtil.setFieldValue(controller, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "confService", new ConfService() {
			@Override
			public AsycPack getAsycPack(String[] data) { return new AsycPack(); }
		});
		SettingService syncSettings = new SettingService();
		ReflectUtil.setFieldValue(syncSettings, "sqlHelper", db);
		HaSyncService haSyncService = new HaSyncService();
		ReflectUtil.setFieldValue(haSyncService, "sqlHelper", db);
		ReflectUtil.setFieldValue(haSyncService, "settingService", syncSettings);
		ReflectUtil.setFieldValue(haSyncService, "haService", new HaService() {
			@Override
			public HaConfig load() {
				return null;
			}
		});
		ReflectUtil.setFieldValue(controller, "haSyncService", haSyncService);
		admin.setType(0);
		admin.setName("admin");
		ContextHolder.currentSet(context);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		server.stop(0);
	}

	private Map<String, String> assertPost(int index, String path) {
		Call call = calls.get(index);
		assertEquals("POST", call.method());
		assertEquals(path, call.uri().getPath());
		assertNull(call.uri().getRawQuery());
		assertEquals("k1", call.form().get("creditKey"));
		return call.form();
	}

	@Test
	void allTableProbesByPost() {
		List<?> rows = (List<?>) controller.allTable(context).get("data");
		assertPost(0, "/adminPage/remote/version");
		RemoteView row = rows.stream().map(RemoteView.class::cast)
				.filter(item -> remote.getId().equals(item.getId())).findFirst().orElseThrow();
		assertEquals(1, row.getStatus());
		assertEquals("stub", row.getVersion());
	}

	@Test
	void contentReadsByPost() {
		assertEquals("worker_processes 1;", controller.content(remote.getId()).getObj());
		assertPost(0, "/adminPage/remote/readContent");
	}

	@Test
	void cmdOverPostsCreditKeyInForm() {
		controller.cmdOver(new String[] { remote.getId() }, "check", "0");
		assertPost(0, "/adminPage/conf/checkBase");
	}

	@Test
	void runCmdKeepsCmdField() {
		controller.cmdOver(new String[] { remote.getId() }, "startNginx nginx", "0");
		assertEquals("nginx", assertPost(0, "/adminPage/conf/runCmd").get("cmd"));
	}

	private Map<String, String> sync() {
		assertTrue(controller.asyc("local", new String[] { remote.getId() }, new String[] { "basic" }).isSuccess());
		assertPost(0, "/adminPage/remote/version");
		return assertPost(1, "/adminPage/remote/setAsycPack");
	}

	@Test
	void syncPushUsesFormOnly() {
		Map<String, String> form = sync();
		assertEquals("admin", form.get("adminName"));
		assertFalse(form.get("json").isBlank());
	}

	@Test
	void adminNameWithSpecialCharsArrivesIntact() {
		admin.setName("a&b=c 管理");
		assertEquals(admin.getName(), sync().get("adminName"));
	}

	@Test
	void nodeUrlHasNoQuery() {
		assertEquals("http://127.0.0.1:" + remote.getPort() + "/adminPage/remote/version",
				RemoteService.nodeUrl(remote, "/adminPage/remote/version"));
	}
}
