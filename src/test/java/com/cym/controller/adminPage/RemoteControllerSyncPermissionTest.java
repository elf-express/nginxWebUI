package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.ext.AsycPack;
import com.cym.ext.HaConfig;
import com.cym.model.Admin;
import com.cym.model.AdminGroup;
import com.cym.model.Credit;
import com.cym.model.Remote;
import com.cym.service.AdminService;
import com.cym.service.ConfService;
import com.cym.service.CreditService;
import com.cym.service.HaPeerService;
import com.cym.service.HaService;
import com.cym.service.HaSyncService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

class RemoteControllerSyncPermissionTest {
	private static final String PATH = "/adminPage/remote/";
	private final InMemorySqlHelper db = new InMemorySqlHelper();
	private final RemoteController controller = new RemoteController();
	private final MessageUtils messages = TestMessages.load();
	private final AtomicInteger requests = new AtomicInteger();
	private final AtomicInteger pushes = new AtomicInteger();
	private int reads, writes;
	private boolean peerCall;
	private HttpServer a, b;
	private volatile String source = "{\"basicList\":[]}";

	@BeforeEach
	void setUp(@TempDir Path home) throws IOException {
		AdminService admins = new AdminService();
		RemoteService remotes = new RemoteService();
		SettingService settings = new SettingService();
		CreditService credits = new CreditService();
		for (Object service : List.of(admins, remotes, settings, controller, credits)) {
			ReflectUtil.setFieldValue(service, "sqlHelper", db);
		}
		ReflectUtil.setFieldValue(admins, "creditService", credits);
		messages.setSettingService(settings);
		ReflectUtil.setFieldValue(remotes, "adminService", admins);
		ReflectUtil.setFieldValue(controller, "adminService", admins);
		ReflectUtil.setFieldValue(controller, "remoteService", remotes);
		ReflectUtil.setFieldValue(controller, "m", messages);
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home.toString().replace('\\', '/') + "/";
		ReflectUtil.setFieldValue(controller, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(controller, "confService", new ConfService() {
			@Override
			public AsycPack getAsycPack(String[] data) {
				reads++;
				AsycPack pack = new AsycPack();
				pack.setBasicList(List.of());
				return pack;
			}

			@Override
			public void setAsycPack(AsycPack pack) {
				writes++;
			}
		});
		HaSyncService haSyncService = new HaSyncService();
		ReflectUtil.setFieldValue(haSyncService, "sqlHelper", db);
		ReflectUtil.setFieldValue(haSyncService, "settingService", settings);
		ReflectUtil.setFieldValue(haSyncService, "haService", new HaService() {
			@Override
			public HaConfig load() {
				return null;
			}
		});
		ReflectUtil.setFieldValue(controller, "haSyncService", haSyncService);
		ReflectUtil.setFieldValue(controller, "haPeerService", new HaPeerService() {
			@Override
			public boolean isPeerCall(Context ctx) {
				return peerCall;
			}
		});
		admin("root", 0);
		admin("limited", 1);
		AdminGroup membership = new AdminGroup();
		membership.setAdminId("limited");
		membership.setGroupId("own");
		db.insertOrUpdate(membership);
		loginAs("limited");
		a = node("A");
		b = node("B");
	}

	private void admin(String name, int type) {
		Admin admin = new Admin();
		admin.setId(name);
		admin.setName(name);
		admin.setType(type);
		db.insertOrUpdate(admin);
		Credit credit = new Credit();
		credit.setKey("key-" + name);
		credit.setAdminId(name);
		credit.setExpireTime(System.currentTimeMillis() + 3600_000L);
		db.insertOrUpdate(credit);
	}

	private void loginAs(String name) {
		ContextHolder.currentSet(new FakeContext(PATH).session("admin", db.findById(name, Admin.class)));
	}

	private HttpServer node(String id) throws IOException {
		HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/", exchange -> {
			try (exchange) {
				requests.incrementAndGet();
				exchange.getRequestBody().readAllBytes();
				String body = switch (exchange.getRequestURI().getPath()) {
					case PATH + "getAsycPack" -> source;
					case PATH + "setAsycPack" -> {
						if ("B".equals(id)) pushes.incrementAndGet();
						yield "{\"success\":true}";
					}
					default -> "{}";
				};
				byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
				exchange.sendResponseHeaders(200, bytes.length);
				exchange.getResponseBody().write(bytes);
			}
		});
		server.start();
		Remote node = new Remote();
		node.setId(id);
		node.setParentId("own");
		node.setProtocol("http");
		node.setIp("127.0.0.1");
		node.setPort(server.getAddress().getPort());
		node.setCreditKey("key-root");
		db.insertOrUpdate(node);
		return server;
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		if (a != null) a.stop(0);
		if (b != null) b.stop(0);
	}

	private void assertDenied(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(messages.get("remoteStr.noPermission"), result.getMsg());
	}

	private void assertReadDenied() {
		String json = controller.getAsycPack(new String[] { "cert", "password" });
		JSONObject result = JSONUtil.parseObj(json);
		assertEquals(false, result.get("success"));
		assertEquals(messages.get("remoteStr.noPermission"), result.getStr("msg"));
		for (String field : List.of("pemStr", "keyStr", "pathStr")) assertFalse(json.contains(field));
		assertEquals(0, reads);
	}

	@Test
	void limitedGetAsycPackIsRejected() {
		assertReadDenied();
	}

	@Test
	void limitedSetAsycPackIsRejected() {
		assertDenied(controller.setAsycPack("{\"upstreamList\":[]}", "root"));
		assertEquals(0, writes);
	}

	/** E-1004：主備呼叫沒有帳號，只放行收同步資料 */
	@Test
	void pairedPeerMaySetButNotGetAsycPack() {
		peerCall = true;
		ContextHolder.currentSet(new FakeContext(PATH));
		assertTrue(controller.setAsycPack("{\"upstreamList\":[],\"upstreamServerList\":[]}", null).isSuccess());
		assertEquals(1, writes);
		assertReadDenied();
	}

	@Test
	void creditKeyOfLimitedAdminIsRejected() {
		ContextHolder.currentSet(new FakeContext(PATH).param("creditKey", "key-limited"));
		assertReadDenied();
		assertDenied(controller.setAsycPack("{}", "root"));
		assertEquals(0, writes);
	}

	@Test
	void creditKeyOfSuperAdminStillGetsPack() {
		ContextHolder.currentSet(new FakeContext(PATH).param("creditKey", "key-root"));
		assertTrue(RemoteController.isAsycPack(controller.getAsycPack(new String[] { "basic" })));
		assertEquals(1, reads);
	}

	@Test
	void rejectedPackIsNotAnAsycPack() {
		assertFalse(RemoteController.isAsycPack(controller.getAsycPack(new String[] { "basic" })));
	}

	private JsonResult<?> sync(String from, String... targets) {
		return controller.asyc(from, targets, new String[] { "basic" });
	}

	@Test
	void limitedLocalSourceIsRejected() {
		assertDenied(sync("local", "A"));
		assertEquals(0, reads);
		assertEquals(0, requests.get());
	}

	@Test
	void limitedLocalTargetIsRejected() {
		assertDenied(sync("A", "local"));
		assertDenied(sync("A", "本地"));
		assertDenied(sync("A", "B", "local"));
		assertEquals(0, requests.get());
		assertEquals(0, writes);
	}

	@Test
	void limitedRemoteToRemoteStillWorks() {
		assertTrue(sync("A", "B").isSuccess());
		assertEquals(1, pushes.get());
	}

	@Test
	void superAdminLocalToLocalStillWorks() {
		loginAs("root");
		assertTrue(sync("local", "local").isSuccess());
		assertEquals(1, reads);
		assertEquals(1, writes);
	}

	@Test
	void unknownSourceCountsAsLocal() {
		assertDenied(sync("gone", "A"));
		assertEquals(0, reads);
		assertEquals(0, requests.get());
	}

	@Test
	void sourceRejectedByNodeIsAsycFail() {
		loginAs("root");
		source = "{\"success\":false,\"msg\":\"x\"}";
		JsonResult<?> result = sync("A", "local");
		assertFalse(result.isSuccess());
		assertEquals(messages.get("remoteStr.asycFail"), result.getMsg());
		assertEquals(1, requests.get());
		assertEquals(0, writes);
	}
}
