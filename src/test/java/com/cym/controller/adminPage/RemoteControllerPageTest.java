package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.controller.api.NginxApiController;
import com.cym.model.Admin;
import com.cym.model.Group;
import com.cym.model.Remote;
import com.cym.service.AdminService;
import com.cym.service.GroupService;
import com.cym.service.HaService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

class RemoteControllerPageTest {
	private static final String PROPERTY = "nginxwebui.remoteContentTimeoutSeconds";
	private final RemoteController controller = new RemoteController();
	private final InMemorySqlHelper db = new InMemorySqlHelper();
	private final FakeContext ctx = new FakeContext("/adminPage/remote");
	private final Admin admin = new Admin();
	private final MessageUtils messages = TestMessages.load();
	private final Remote node = new Remote();
	private List<String> startCommands = List.of("nginx");
	private HttpServer server;
	private final CountDownLatch release = new CountDownLatch(1);
	private String originalTimeout;

	@BeforeEach
	void setUp() {
		originalTimeout = System.getProperty(PROPERTY);
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", db);
		ReflectUtil.setFieldValue(messages, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "sqlHelper", db);
		ReflectUtil.setFieldValue(controller, "m", messages);
		controller.remoteService = new RemoteService();
		controller.groupService = new GroupService();
		ReflectUtil.setFieldValue(controller.groupService, "sqlHelper", db);
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = "target/no-ha-home/";
		controller.haService = new HaService();
		ReflectUtil.setFieldValue(controller.haService, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(controller.haService, "settingService", settings);
		controller.versionConfig = new VersionConfig();
		controller.versionConfig.currentVersion = "test";
		controller.nginxApiController = new NginxApiController() {
			@Override
			public JsonResult<List<String>> getNginxStartCmd() { return renderSuccess(startCommands); }
			@Override
			public JsonResult<List<String>> getNginxStopCmd() { return renderSuccess(null); }
		};
		admin.setType(0);
		ctx.session("admin", admin);
		ContextHolder.currentSet(ctx);
		node.setIp("127.0.0.1");
		node.setProtocol("http");
		node.setPort(1);
		node.setPass("stored-pass");
		node.setCreditKey("stored-credit-key");
		db.insertOrUpdate(node);
	}

	@AfterEach
	void tearDown() {
		release.countDown();
		if (server != null) server.stop(0);
		if (originalTimeout == null) System.clearProperty(PROPERTY);
		else System.setProperty(PROPERTY, originalTimeout);
		ContextHolder.currentRemove();
	}

	private Map<?, ?> page() {
		JsonResult<?> result = controller.pageData();
		assertTrue(result.isSuccess());
		return (Map<?, ?>) result.getObj();
	}

	@Test
	void pageDataWithoutAdminIsNotSuperAdmin() {
		ContextHolder.currentSet(new FakeContext("/adminPage/remote"));
		ReflectUtil.setFieldValue(controller, "adminService", new AdminService() {
			@Override public Admin getByToken(String token) { return null; }
			@Override public Admin getByCreditKey(String creditKey) { return null; }
		});
		assertEquals(Boolean.FALSE, page().get("superAdmin"));
	}

	@Test
	void pageDataHasExactlyFourFields() {
		Map<?, ?> page = page();
		assertEquals(List.of("projectVersion", "startCmds", "stopCmds", "superAdmin"), new ArrayList<>(page.keySet()));
		assertEquals("test", page.get("projectVersion"));
		assertEquals(List.of("nginx"), page.get("startCmds"));
		assertEquals(true, page.get("superAdmin"));
	}

	@Test
	void pageDataRestrictedAdmin() {
		admin.setType(1);
		assertEquals(false, page().get("superAdmin"));
	}

	@Test
	void pageDataNullCmdsBecomeEmpty() {
		startCommands = null;
		assertEquals(List.of(), page().get("startCmds"));
		assertEquals(List.of(), page().get("stopCmds"));
	}

	@Test
	void pageDataHasNoSecrets() {
		String json = JSONUtil.toJsonStr(page());
		for (String secret : List.of("creditKey", "pass", node.getCreditKey(), node.getPass())) {
			assertFalse(json.contains(secret));
		}
	}

	private Group group(String id, String parent) {
		Group group = new Group();
		group.setId(id);
		group.setParentId(parent);
		return group;
	}

	@Test
	void parentCannotBeDescendant() {
		db.insertOrUpdate(group("G", null));
		db.insertOrUpdate(group("G2", "G"));
		JsonResult<?> result = controller.addGroupOver(group("G", "G2"));
		assertFalse(result.isSuccess());
		assertEquals(messages.get("remoteStr.parentGroupDescendant"), result.getMsg());
		assertNull(db.findById("G", Group.class).getParentId());
		assertEquals(messages.get("remoteStr.parentGroupMsg"), controller.addGroupOver(group("G", "G")).getMsg());
	}

	@Test
	void addGroupOverStopsOnExistingCycle() {
		db.insertOrUpdate(group("G3", "G4"));
		db.insertOrUpdate(group("G4", "G3"));
		db.insertOrUpdate(group("G5", null));
		assertTimeoutPreemptively(Duration.ofSeconds(2), () -> {
			ContextHolder.currentSet(ctx);
			try {
				assertFalse(controller.groupService.isSelfOrDescendant("G3", "G5"));
				assertTrue(controller.addGroupOver(group("G5", "G3")).isSuccess());
			} finally { ContextHolder.currentRemove(); }
		});
	}

	@Test
	void contentTimeoutDefaultIs30() {
		System.clearProperty(PROPERTY);
		assertEquals(30, RemoteController.contentTimeoutSeconds());
		for (String value : List.of("0", "-1", "abc", "2147483647")) {
			System.setProperty(PROPERTY, value);
			assertEquals(30, RemoteController.contentTimeoutSeconds());
		}
	}

	private void startStub(boolean hang) throws Exception {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/adminPage/remote/readContent", exchange -> {
			try (exchange) {
				if (hang) {
					try { release.await(); } catch (InterruptedException ex) { Thread.currentThread().interrupt(); }
				} else {
					byte[] body = "worker_processes 1;".getBytes(StandardCharsets.UTF_8);
					exchange.sendResponseHeaders(200, body.length);
					exchange.getResponseBody().write(body);
				}
			}
		});
		server.start();
		node.setPort(server.getAddress().getPort());
		db.insertOrUpdate(node);
	}

	@Test
	void contentTimeoutHonoursProperty() throws Exception {
		startStub(true);
		System.setProperty(PROPERTY, "1");
		JsonResult<?> result = assertTimeoutPreemptively(Duration.ofSeconds(5), () -> {
			ContextHolder.currentSet(ctx);
			try { return controller.content(node.getId()); } finally { ContextHolder.currentRemove(); }
		});
		assertFalse(result.isSuccess());
		assertEquals(messages.get("remoteStr.contentTimeout").replace("{0}", "127.0.0.1:" + node.getPort()), result.getMsg());
	}

	@Test
	void contentReturnsBody() throws Exception {
		startStub(false);
		JsonResult<?> result = controller.content(node.getId());
		assertTrue(result.isSuccess());
		assertEquals("worker_processes 1;", result.getObj());
	}

	@Test
	void contentTimeoutEscapesAddress() {
		node.setIp("<b>x</b>");
		db.insertOrUpdate(node);
		JsonResult<?> result = controller.content(node.getId());
		assertFalse(result.isSuccess());
		assertTrue(result.getMsg().contains("&lt;b&gt;x&lt;/b&gt;"));
		assertFalse(result.getMsg().contains("<b>"));
	}

	@Test
	void delCurrentNodeSwitchesToLocal() {
		ctx.session("localType", "remote").session("remote", node);
		assertTrue(controller.del(node.getId()).isSuccess());
		assertEquals("local", ctx.session("localType"));
		assertNull(ctx.session("remote"));
	}

	@Test
	void delOtherNodeKeepsSession() {
		ctx.session("localType", "remote").session("remote", node);
		Remote other = new Remote();
		db.insertOrUpdate(other);
		assertTrue(controller.del(other.getId()).isSuccess());
		assertEquals("remote", ctx.session("localType"));
		assertSame(node, ctx.session("remote"));
	}
}
