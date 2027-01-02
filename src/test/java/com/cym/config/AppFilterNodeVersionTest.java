package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.ext.GeoipDbInfo;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.GeoipService;
import com.cym.service.HaPeerService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

/** 轉發後台頁面到遠端節點前先比對版本（E-820）；節點是真的 HTTP server，用真的 probe，主控是 5.8.9 */
class AppFilterNodeVersionTest {
	private static final String PROBE = "POST /adminPage/remote/version";
	private static final String NO_SERVER = "/adminPage/login/noServer";

	private InMemorySqlHelper sqlHelper;
	private AppFilter filter;

	@BeforeEach
	void setUp() {
		sqlHelper = new InMemorySqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		MessageUtils m = TestMessages.load();
		m.setSettingService(settingService);
		CreditService creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sqlHelper);
		AdminService adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(adminService, "creditService", creditService);
		VersionConfig versionConfig = new VersionConfig();
		versionConfig.currentVersion = "5.8.9";

		filter = new AppFilter();
		filter.haPeerService = new HaPeerService();
		filter.adminService = adminService;
		filter.m = m;
		filter.creditService = creditService;
		filter.projectName = "nginxWebUI";
		filter.versionConfig = versionConfig;
		filter.settingService = settingService;
		filter.sqlHelper = sqlHelper;
		filter.geoipService = new GeoipService() {
			@Override
			public List<GeoipDbInfo> getDbInfos() {
				return List.of();
			}
		};
		filter.nodeVersionGate = new NodeVersionGate();
		filter.nodeVersionGate.m = m;
		filter.nodeVersionGate.versionConfig = versionConfig;
	}

	/** 節點替身：版本端點回指定版本，其他路徑回一段內文；依序記下「方法 路徑」與請求內文 */
	private static class TestNode implements AutoCloseable {
		final Remote remote = new Remote();
		final List<String> requests = new CopyOnWriteArrayList<>();
		final List<String> bodies = new CopyOnWriteArrayList<>();
		final HttpServer server;

		TestNode(String version) throws IOException {
			server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
			server.createContext("/", exchange -> {
				String path = exchange.getRequestURI().getPath();
				requests.add(exchange.getRequestMethod() + " " + path);
				bodies.add(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
				String text = path.equals("/adminPage/remote/version") ? "{\"version\":\"" + version + "\"}" : "from-node";
				byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
				exchange.sendResponseHeaders(200, bytes.length);
				exchange.getResponseBody().write(bytes);
				exchange.close();
			});
			server.start();
			remote.setProtocol("http");
			remote.setIp("127.0.0.1");
			remote.setPort(server.getAddress().getPort());
			remote.setCreditKey("k");
		}

		@Override
		public void close() {
			server.stop(0);
		}
	}

	/** 已登入並切到節點的請求；POST 另外帶 token 才會通過 CSRF 檢查 */
	private FakeContext viewing(String method, String path, TestNode node) {
		sqlHelper.insertOrUpdate(node.remote);
		Admin admin = new Admin();
		admin.setName("root");
		admin.setType(0);
		return new FakeContext(path).method(method).session("isLogin", true).session("admin", admin).session("csrfToken", "tok-1")
				.session("localType", "remote").session("remote", node.remote);
	}

	/** 回傳 handler 執行次數。轉發時 BaseController.getAdmin() 讀 Context.current()，所以要先設 ContextHolder */
	private int run(FakeContext ctx) throws Throwable {
		AtomicInteger calls = new AtomicInteger();
		ContextHolder.currentSet(ctx);
		try {
			filter.doFilter(ctx, c -> calls.incrementAndGet());
		} finally {
			ContextHolder.currentRemove();
		}
		return calls.get();
	}

	@Test
	void outdatedNodeGetsNoticeNotPage() throws Throwable {
		assertNotice("GET", "/adminPage/server");
		assertNotice("POST", "/adminPage/server");
		assertNotice("POST", "/adminPage/x/../server");
		assertNotice("GET", "/adminPage/Server/");
	}

	private void assertNotice(String method, String path) throws Throwable {
		String request = method + " " + path;
		try (TestNode node = new TestNode("5.8.8")) {
			FakeContext ctx = viewing(method, path, node);
			if (method.equals("POST")) {
				ctx.header("X-CSRF-Token", "tok-1");
			}

			assertEquals(0, run(ctx), request);
			assertEquals(200, ctx.status(), request);
			assertEquals("text/html;charset=utf-8", ctx.contentType(), request);
			assertTrue(ctx.outputText().contains("data-node-outdated"), request);
			assertNull(ctx.redirectUrl(), request);
			assertEquals(List.of(PROBE), node.requests, request);
			assertEquals(List.of("creditKey=k"), node.bodies, request);
			assertEquals("remote", ctx.session("localType"), request);
		}
	}

	@Test
	void sameVersionForwardsDeadNodeGoesToNoServer() throws Throwable {
		try (TestNode node = new TestNode("5.8.9")) {
			FakeContext ctx = viewing("GET", "/adminPage/server", node);
			assertEquals(0, run(ctx));
			assertNull(ctx.redirectUrl());
			assertEquals("from-node", ctx.outputText());
			assertEquals(List.of(PROBE, "POST /adminPage/server"), node.requests);
		}

		TestNode dead = new TestNode("5.8.9");
		dead.close();
		assertNoServer(dead);
		assertEquals(List.of(), dead.requests);

		try (TestNode blank = new TestNode("")) {
			assertNoServer(blank);
			assertEquals(List.of(PROBE), blank.requests);
		}
	}

	private void assertNoServer(TestNode node) throws Throwable {
		FakeContext ctx = viewing("GET", "/adminPage/server", node);
		assertEquals(0, run(ctx));
		assertEquals(NO_SERVER, ctx.redirectUrl());
		assertEquals("", ctx.outputText());
		assertEquals("remote", ctx.session("localType"));
	}

	/** E-913：CrowdSec 防護頁和其他頁一樣先比對版本；底下的資料端點不比對 */
	@Test
	void crowdsecGuardPageIsCompared() throws Throwable {
		assertNotice("GET", "/adminPage/crowdsecGuard");
		assertNotice("GET", "/adminPage/CrowdSecGuard/");

		try (TestNode same = new TestNode("5.8.9")) {
			FakeContext ctx = viewing("GET", "/adminPage/crowdsecGuard", same);
			assertEquals(0, run(ctx));
			assertNull(ctx.redirectUrl());
			assertEquals("from-node", ctx.outputText());
			assertEquals(List.of(PROBE, "POST /adminPage/crowdsecGuard"), same.requests);
		}

		try (TestNode blank = new TestNode("")) {
			FakeContext ctx = viewing("GET", "/adminPage/crowdsecGuard", blank);
			assertEquals(0, run(ctx));
			assertEquals(NO_SERVER, ctx.redirectUrl());
			assertEquals(List.of(PROBE), blank.requests);
		}

		try (TestNode outdated = new TestNode("5.8.8")) {
			assertEquals(0, run(viewing("GET", "/adminPage/crowdsecGuard/servers", outdated)));
			assertEquals(List.of("POST /adminPage/crowdsecGuard/servers"), outdated.requests);
		}
	}

	@Test
	void otherRequestsAreNotProbed() throws Throwable {
		try (TestNode node = new TestNode("5.8.8")) {
			assertEquals(0, run(viewing("GET", "/adminPage/server/pageData", node)));
			assertEquals(List.of("POST /adminPage/server/pageData"), node.requests);
		}
		try (TestNode node = new TestNode("5.8.8")) {
			FakeContext ctx = viewing("POST", "/adminPage/server", node);
			assertEquals(0, run(ctx));
			assertEquals(403, ctx.status());
			assertEquals(List.of(), node.requests);
		}
	}
}
