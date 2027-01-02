package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertAll;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.controller.adminPage.AdminController;
import com.cym.ext.GeoipDbInfo;
import com.cym.model.Admin;
import com.cym.model.Message;
import com.cym.model.Remote;
import com.cym.model.Version;
import com.sun.net.httpserver.HttpServer;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.GeoipService;
import com.cym.service.HaPeerService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;
import com.cym.testsupport.TestEnv;

/**
 * AppFilter 的兩道認證閘門：
 * /api/** 只放行未逾期且有接口權限的 token；/adminPage/** 沒登入時只放行已知的 creditKey。
 */
class AppFilterTest {
	private InMemorySqlHelper sqlHelper;
	private MessageUtils m;
	private CreditService creditService;
	private AppFilter filter;

	@BeforeEach
	void setUp() {
		sqlHelper = new InMemorySqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);

		AdminService adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sqlHelper);
		creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(adminService, "creditService", creditService);

		VersionConfig versionConfig = new VersionConfig();
		versionConfig.currentVersion = "0.0.0";

		filter = new AppFilter();
		HaPeerService peers = new HaPeerService();
		ReflectUtil.setFieldValue(peers, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(peers, "settingService", settingService);
		filter.haPeerService = peers;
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
		// 節點固定回報和主控同版，轉發測試只看轉發本身；版本比對由 AppFilterNodeVersionTest 驗（E-820）
		filter.nodeVersionGate = new NodeVersionGate() {
			@Override
			String probe(Remote remote) {
				return "0.0.0";
			}
		};
		filter.nodeVersionGate.versionConfig = versionConfig;
	}

	@Test
	void unknownLangFallsBackToDefault() throws Throwable {
		filter.settingService.set("lang", "xx");
		FakeContext ctx = new FakeContext("/adminPage/login");
		assertEquals(1, run(ctx));
		assertEquals(filter.m.getProperties().getProperty(LANG_KEY), pageMessage(ctx, LANG_KEY));
		assertNull(ctx.attr("lang"));
		assertEquals("xx", filter.settingService.findSetting("lang").getValue());
	}

	/** 三份字典的值都不同的鍵，用來分辨頁面拿到哪一份 */
	private static final String LANG_KEY = "loginStr.repeatPass";

	/** frontInterceptor 放進 messages 的字典裡，某個鍵的值 */
	private static String pageMessage(FakeContext ctx, String key) {
		List<Message> messages = ctx.attr("messages");
		assertNotNull(messages, "frontInterceptor 沒有執行");
		return messages.stream().filter(message -> key.equals(message.getKey())).findFirst().orElseThrow().getValue();
	}

	private Admin apiAdmin(String token, long tokenTimeout, boolean api) {
		Admin admin = new Admin();
		admin.setName("api-" + token);
		admin.setType(0);
		admin.setApi(api);
		admin.setToken(token);
		admin.setTokenTimeout(tokenTimeout);
		sqlHelper.insertOrUpdate(admin);
		return admin;
	}

	/** 跑一次過濾器，回傳後面的 handler 被呼叫幾次 */
	private int run(FakeContext ctx) throws Throwable {
		AtomicInteger calls = new AtomicInteger();
		filter.doFilter(ctx, c -> calls.incrementAndGet());
		return calls.get();
	}

	private void assertApiRejected(FakeContext ctx) throws Throwable {
		assertEquals(0, run(ctx), "請求不應送到 API handler");
		assertTrue(ctx.getHandled());
		JSONObject body = JSONUtil.parseObj(ctx.outputText());
		assertFalse(body.getBool("success"));
		assertEquals("401", body.getStr("status"));
		assertEquals(m.get("apiStr.wrongToken"), body.getStr("msg"));
	}

	private static final String API_WRITE = "/api/server/insertOrUpdate";
	private static final long FUTURE = System.currentTimeMillis() + 60 * 60 * 1000L;

	@Test
	void apiWithoutTokenIsRejected() throws Throwable {
		apiAdmin("good", FUTURE, true);
		assertApiRejected(new FakeContext(API_WRITE));
	}

	@Test
	void apiWithUnknownTokenIsRejected() throws Throwable {
		apiAdmin("good", FUTURE, true);
		assertApiRejected(new FakeContext(API_WRITE).header("token", "guess"));
	}

	@Test
	void apiWithExpiredTokenIsRejected() throws Throwable {
		apiAdmin("old", System.currentTimeMillis() - 1000, true);
		assertApiRejected(new FakeContext(API_WRITE).header("token", "old"));
	}

	@Test
	void apiWithTokenOfAdminWithoutApiPermissionIsRejected() throws Throwable {
		apiAdmin("noapi", FUTURE, false);
		assertApiRejected(new FakeContext(API_WRITE).header("token", "noapi"));
	}

	@Test
	void apiWithValidTokenReachesHandler() throws Throwable {
		apiAdmin("good", FUTURE, true);
		FakeContext ctx = new FakeContext(API_WRITE).header("token", "good");

		assertEquals(1, run(ctx));
		assertEquals("", ctx.outputText());
	}

	@Test
	void apiPathMatchIsCaseInsensitive() throws Throwable {
		apiAdmin("good", FUTURE, true);
		assertApiRejected(new FakeContext("/API/server/insertOrUpdate"));
	}

	private static final String ADMIN_PAGE = "/adminPage/server";

	private void assertRedirectedToLogin(FakeContext ctx) throws Throwable {
		assertEquals(0, run(ctx), "請求不應送到後台 handler");
		assertTrue(ctx.getHandled());
		assertEquals("/adminPage/login", ctx.redirectUrl());
	}

	@Test
	void adminPageWithoutLoginOrCreditKeyRedirectsToLogin() throws Throwable {
		assertRedirectedToLogin(new FakeContext(ADMIN_PAGE));
	}

	@Test
	void adminPageWithEmptyCreditKeyRedirectsToLogin() throws Throwable {
		creditService.make("1");
		assertRedirectedToLogin(new FakeContext(ADMIN_PAGE).param("creditKey", ""));
	}

	@Test
	void adminPageWithUnknownCreditKeyRedirectsToLogin() throws Throwable {
		creditService.make("1");
		assertRedirectedToLogin(new FakeContext(ADMIN_PAGE).param("creditKey", "guess"));
	}

	@Test
	void adminPageWithKnownCreditKeyReachesHandler() throws Throwable {
		String key = creditService.make(storedAdmin("credit", 0).getId());
		FakeContext ctx = new FakeContext(ADMIN_PAGE).param("creditKey", key);

		assertEquals(1, run(ctx));
		assertNull(ctx.redirectUrl());
	}

	/** E-906（E-828 條件 25）：節點間轉發（key 有效）時，頁面的網址來源是轉發來的 ctx */
	@Test
	void creditForwardUsesForwardedCtx() throws Throwable {
		String key = creditService.make(storedAdmin("credit", 0).getId());
		FakeContext ctx = new FakeContext(ADMIN_PAGE).param("creditKey", key)
				.param("ctx", Base64.encode("//master.test:8080"));

		assertEquals(1, run(ctx), "key 有效才會送到 handler");
		assertEquals("//master.test:8080", ctx.attr("ctx"));
	}

	/** E-906（E-828 條件 25）：key 有效但 ctx 格式不符或不是 Base64 時，改用請求標頭的 Host */
	@Test
	void creditForwardWithBadCtxFallsBackToHeaders() throws Throwable {
		String key = creditService.make(storedAdmin("credit", 0).getId());
		for (String param : List.of(Base64.encode("not a ctx"), "%%%")) {
			FakeContext ctx = new FakeContext(ADMIN_PAGE).param("creditKey", key).param("ctx", param);

			assertEquals(1, run(ctx), param);
			assertEquals("//localhost:8080", ctx.attr("ctx"), param);
		}
	}

	@Test
	void adminPageWithLoginSessionReachesHandler() throws Throwable {
		FakeContext ctx = new FakeContext(ADMIN_PAGE).session("isLogin", true);

		assertEquals(1, run(ctx));
		assertNull(ctx.redirectUrl());
	}

	@Test
	void dashboardSnapshotStaysLocalWhenViewingRemoteNode() throws Throwable {
		com.cym.model.Remote remote = new com.cym.model.Remote();
		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(1);
		remote.setCreditKey("k");
		FakeContext ctx = new FakeContext("/adminPage/dashboard/snapshot").session("isLogin", true)
				.session("localType", "remote").session("remote", remote);

		assertEquals(1, run(ctx));
		assertNull(ctx.redirectUrl());
	}

	@Test
	void dashboardQpsStaysLocalWhenViewingRemoteNode() throws Throwable {
		com.cym.model.Remote remote = new com.cym.model.Remote();
		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(1);
		remote.setCreditKey("k");
		FakeContext ctx = new FakeContext("/adminPage/dashboard/qps").session("isLogin", true)
				.session("localType", "remote").session("remote", remote);

		assertEquals(1, run(ctx));
		assertNull(ctx.redirectUrl());
	}

	@Test
	void dashboardQpsActionsStayLocalWhenViewingRemoteNode() throws Throwable {
		com.cym.model.Remote remote = new com.cym.model.Remote();
		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(1);
		remote.setCreditKey("k");
		for (String action : List.of("qpsRetry", "qpsDisable")) {
			// E-739：qpsRetry／qpsDisable 限超管，session 補一個超管，照舊驗不轉發
			Admin root = new Admin();
			root.setName("root");
			root.setType(0);
			FakeContext ctx = new FakeContext("/adminPage/dashboard/" + action).method("POST").session("isLogin", true)
					.session("admin", root).session("csrfToken", "tok-1").header("X-CSRF-Token", "tok-1")
					.session("localType", "remote").session("remote", remote);

			assertEquals(1, run(ctx), action);
			assertNull(ctx.redirectUrl(), action);
		}
	}

	private static final List<String> AUTO_UPDATE_PATHS = List.of(
			"/adminPage/main/autoUpdate", "/adminPage/Main/AutoUpdate", "/adminPage/main/autoUpdate/",
			"/adminPage/main/autoUpdate;x=1", "/adminPage/main/autoUpdate;", "/adminPage/x/../main/autoUpdate",
			"/adminPage/./main/autoUpdate", "/adminPage/main\\autoUpdate", "/adminPage//main/autoUpdate",
			"/adminPage/main/autoUpdate ", "/adminPage/main/autoUpdate\0");

	@Test
	void normalizedPathSteps() {
		for (String path : AUTO_UPDATE_PATHS) {
			assertEquals("/adminpage/main/autoupdate", AppFilter.normalizedPath(path), path);
		}
		assertEquals("/adminpage/conf/update", AppFilter.normalizedPath("/adminPage/conf/update/"));
		assertEquals("/adminpage/export/dataimport", AppFilter.normalizedPath("/adminPage\\export\\dataImport"));
		assertEquals("/adminpage/export/dataexport", AppFilter.normalizedPath("/adminPage/x/../export/./dataExport/"));
	}

	@Test
	void normalizedPathEdgeValues() {
		assertEquals("", AppFilter.normalizedPath(null));
		assertEquals("", AppFilter.normalizedPath(""));
		assertEquals("/", AppFilter.normalizedPath("/"));
		assertEquals("/adminpage/conf/update", AppFilter.normalizedPath("/adminPage/conf/update\0"));
		assertFalse(AppFilter.isLocalUpdatePath(null));
		assertFalse(AppFilter.isLocalUpdatePath(""));
		assertFalse(AppFilter.isLocalUpdatePath("/"));
	}

	@Test
	void dotDotAboveRootStillMatches() {
		assertTrue(AppFilter.isLocalUpdatePath("/../adminPage/main/autoUpdate"));
		assertTrue(AppFilter.isLocalUpdatePath("/adminPage/../../adminPage/conf/update"));
	}

	@Test
	void similarPathsAreNotUpdatePaths() {
		for (String path : List.of("/adminPage/conf/updateX", "/adminPage/conf/checkBase",
				"/adminPage/main/autoUpdateX", "/adminPage/main/autoupdate.json", "adminPage/conf/update")) {
			assertFalse(AppFilter.isLocalUpdatePath(path), path);
		}
	}

	private static class TestNode implements AutoCloseable {
		final Remote remote = new Remote();
		final AtomicInteger calls = new AtomicInteger();
		final List<URI> paths = new CopyOnWriteArrayList<>();
		final List<String> bodies = new CopyOnWriteArrayList<>();
		/** 每次請求帶的操作者角色標頭，沒有時是空 List */
		final List<List<String>> operatorHeaders = new CopyOnWriteArrayList<>();
		final HttpServer server;

		TestNode() throws java.io.IOException {
			server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
			server.createContext("/", exchange -> {
				calls.incrementAndGet();
				paths.add(exchange.getRequestURI());
				bodies.add(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
				List<String> operatorHeader = exchange.getRequestHeaders().get(AppFilter.OPERATOR_SUPER_HEADER);
				operatorHeaders.add(operatorHeader == null ? List.of() : List.copyOf(operatorHeader));
				exchange.sendResponseHeaders(200, -1);
				exchange.close();
			});
			server.start();
			remote.setProtocol("http");
			remote.setIp("127.0.0.1");
			remote.setPort(server.getAddress().getPort());
			remote.setCreditKey("k");
		}

		public void close() {
			server.stop(0);
		}
	}

	private FakeContext remotePost(String path, Remote remote) {
		return loggedIn(path).method("POST").header("X-CSRF-Token", "tok-1")
				.session("localType", "remote").session("remote", remote);
	}

	@Test
	void updatePathsStayLocalWhenViewingRemoteNode() throws Throwable {
		try (TestNode node = new TestNode()) {
			List<String> paths = new java.util.ArrayList<>(AUTO_UPDATE_PATHS);
			paths.add("/adminPage/conf/update");
			paths.add("/adminPage/conf/update/");
			for (String path : paths) {
				FakeContext ctx = remotePost(path, node.remote).param("url", "http://127.0.0.1/x.jar");
				assertEquals(1, run(ctx), path);
				assertNull(ctx.redirectUrl(), path);
				assertEquals(0, node.calls.get(), path);
			}
		}
	}

	@Test
	void updatePathWithoutCsrfIsRejected() throws Throwable {
		try (TestNode node = new TestNode()) {
			assertCsrfRejected(new FakeContext("/adminPage/main/autoUpdate").method("POST")
					.session("isLogin", true).session("localType", "remote").session("remote", node.remote));
			assertEquals(0, node.calls.get());
		}
	}

	// 轉發的正向對照使用真實 HTTP session，在 81-disable-online-update.spec.js 驗證。

	@Test
	void dashboardQpsEndpointsRequireLogin() throws Throwable {
		assertRedirectedToLogin(new FakeContext("/adminPage/dashboard/qps"));
		assertRedirectedToLogin(new FakeContext("/adminPage/dashboard/qpsRetry").method("POST"));
		assertRedirectedToLogin(new FakeContext("/adminPage/dashboard/qpsDisable").method("POST"));
	}

	@Test
	void loginPageIsReachableWithoutLogin() throws Throwable {
		FakeContext ctx = new FakeContext("/adminPage/login");

		assertEquals(1, run(ctx));
		assertNull(ctx.redirectUrl());
	}

	// ===== E-161：後台變更端點的方法限制與 CSRF token =====

	private void assertMethodNotAllowed(FakeContext ctx) throws Throwable {
		assertEquals(0, run(ctx), "GET 不得執行變更端點");
		assertTrue(ctx.getHandled());
		assertEquals(405, ctx.status());
	}

	private void assertCsrfRejected(FakeContext ctx) throws Throwable {
		assertEquals(0, run(ctx), "缺少或錯誤的 CSRF token 不得執行變更端點");
		assertTrue(ctx.getHandled());
		assertEquals(403, ctx.status());
		JSONObject body = JSONUtil.parseObj(ctx.outputText());
		assertFalse(body.getBool("success"));
		assertEquals(m.get("commonStr.csrfRejected"), body.getStr("msg"));
	}

	private FakeContext loggedIn(String path) {
		return new FakeContext(path).session("isLogin", true).session("csrfToken", "tok-1");
	}

	@Test
	void getToDelAllIsMethodNotAllowed() throws Throwable {
		assertMethodNotAllowed(loggedIn("/adminPage/bak/delAll"));
	}

	@Test
	void getToChangePassOverIsMethodNotAllowed() throws Throwable {
		assertMethodNotAllowed(loggedIn("/adminPage/admin/changePassOver").param("id", "1").param("pass", "x").param("auth", "false"));
	}

	@Test
	void postWithoutTokenIsRejected() throws Throwable {
		assertCsrfRejected(loggedIn("/adminPage/bak/delAll").method("POST"));
	}

	@Test
	void postWithWrongTokenIsRejected() throws Throwable {
		assertCsrfRejected(loggedIn("/adminPage/bak/delAll").method("POST").header("X-CSRF-Token", "tok-2"));
	}

	@Test
	void postWithTokenInHeaderReachesHandler() throws Throwable {
		// E-743：bak/delAll 限超管，session 要有超管帳號
		Admin admin = new Admin();
		admin.setType(0);
		FakeContext ctx = loggedIn("/adminPage/bak/delAll").session("admin", admin).method("POST")
				.header("X-CSRF-Token", "tok-1");
		assertEquals(1, run(ctx));
	}

	@Test
	void postWithTokenInFormFieldReachesHandler() throws Throwable {
		FakeContext ctx = loggedIn("/adminPage/server").method("POST").param("_csrf", "tok-1");
		assertEquals(1, run(ctx));
	}

	@Test
	void postWithCreditKeySkipsToken() throws Throwable {
		String key = creditService.make(storedAdmin("credit", 0).getId());
		FakeContext ctx = new FakeContext("/adminPage/bak/delAll").method("POST").param("creditKey", key);
		assertEquals(1, run(ctx));
	}

	@Test
	void getToReadOnlyPageIssuesTokenCookie() throws Throwable {
		FakeContext ctx = new FakeContext(ADMIN_PAGE).session("isLogin", true);

		assertEquals(1, run(ctx));
		String token = (String) ctx.session("csrfToken");
		assertTrue(token != null && token.length() >= 40, "登入後的第一個請求要產生 session token");
		assertEquals(token, ctx.setCookie("NWUI_CSRF").value);
		assertFalse(ctx.setCookie("NWUI_CSRF").httpOnly, "前端要讀得到 token cookie");
	}

	@Test
	void tokenCookieIsNotRewrittenWhenAlreadyCurrent() throws Throwable {
		FakeContext ctx = loggedIn(ADMIN_PAGE).cookie("NWUI_CSRF", "tok-1");

		assertEquals(1, run(ctx));
		assertNull(ctx.setCookie("NWUI_CSRF"));
	}

	@Test
	void remoteModeDoesNotForwardGetToMutatingEndpoint() throws Throwable {
		// 遠端模式下 AppFilter 會把請求轉成 POST 送到遠端節點，所以方法檢查必須在轉發之前
		FakeContext ctx = loggedIn("/adminPage/bak/delAll").session("localType", "remote");
		assertMethodNotAllowed(ctx);
		assertNull(ctx.redirectUrl(), "不應嘗試轉發到遠端");
	}

	@Test
	void loginEndpointsAreNotGuarded() throws Throwable {
		FakeContext ctx = new FakeContext("/adminPage/login/login").method("POST");
		assertEquals(1, run(ctx));
	}

	// ───────────── 管理員管理頁只給超管（E-64） ─────────────

	private static final String ORIGINAL_HASH = "original-hash";
	private static final String MAIL_PASS = TestEnv.fixturePass("mail");

	private Admin storedAdmin(String name, int type) {
		Admin admin = new Admin();
		admin.setName(name);
		admin.setType(type);
		admin.setPass(ORIGINAL_HASH);
		admin.setAuth(false);
		admin.setApi(false);
		sqlHelper.insertOrUpdate(admin);
		return admin;
	}

	/**
	 * 已登入、以 POST 帶正確 CSRF token 的請求（與畫面送出的方式相同，才會走到授權檢查）；
	 * session 裡的 admin 是另一個物件，避免測試改到資料庫那一筆
	 */
	private FakeContext loggedIn(String path, Admin admin) {
		Admin sessionAdmin = new Admin();
		sessionAdmin.setId(admin.getId());
		sessionAdmin.setName(admin.getName());
		sessionAdmin.setType(admin.getType());
		return new FakeContext(path).method("POST").session("isLogin", true).session("admin", sessionAdmin)
				.session("csrfToken", "tok-admin").header("X-CSRF-Token", "tok-admin");
	}

	private AdminController adminController() {
		SettingService settingService = filter.settingService;
		ReflectUtil.setFieldValue(filter.adminService, "creditService", creditService);
		AdminController controller = new AdminController();
		ReflectUtil.setFieldValue(controller, "creditService", creditService);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(controller, "adminService", filter.adminService);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "settingService", settingService);
		return controller;
	}

	/** 過濾器放行後由真的 AdminController 處理，回應寫回 ctx，回傳 handler 被呼叫幾次 */
	private int runAdminAction(FakeContext ctx, String action, Admin target) throws Throwable {
		AdminController controller = adminController();
		AtomicInteger calls = new AtomicInteger();
		ContextHolder.currentSet(ctx);
		try {
			filter.doFilter(ctx, c -> {
				calls.incrementAndGet();
				JsonResult result = switch (action) {
				case "addOver" -> controller.addOver(target.getId(), target.getName(), false, 0, null);
				case "changePassOver" -> controller.changePassOver(target.getId(), "hacked", false);
				case "del" -> controller.del(target.getId());
				case "getMailSetting" -> controller.getMailSetting();
				default -> throw new IllegalArgumentException(action);
				};
				c.output(JSONUtil.toJsonStr(result));
			});
		} finally {
			ContextHolder.currentRemove();
		}
		return calls.get();
	}

	private static final String[] ADMIN_ACTIONS = { "addOver", "changePassOver", "del", "getMailSetting" };

	private void assertNotPermission(FakeContext ctx) {
		assertTrue(ctx.getHandled());
		JSONObject body = JSONUtil.parseObj(ctx.outputText());
		assertFalse(body.getBool("success"));
		assertEquals("401", body.getStr("status"));
		assertEquals(m.get("loginStr.notPermission"), body.getStr("msg"));
	}

	@Test
	void restrictedAdminCannotUseAdminActionsEvenWithShowAdmin() throws Throwable {
		filter.settingService.set("mail_pass", MAIL_PASS);

		for (String showAdmin : new String[] { null, "true" }) {
			for (String action : ADMIN_ACTIONS) {
				String label = action + " showAdmin=" + showAdmin;
				Admin superAdmin = storedAdmin("root-" + label, 0);
				Admin restricted = storedAdmin("limited-" + label, 1);
				// 受限帳號把自己升為超管；其餘動作都對超管下手
				Admin target = "addOver".equals(action) ? restricted : superAdmin;

				FakeContext ctx = loggedIn("/adminPage/admin/" + action, restricted);
				if (showAdmin != null) {
					ctx.param("showAdmin", showAdmin);
				}

				assertEquals(0, runAdminAction(ctx, action, target), label + "：請求不應送到 AdminController");
				assertNotPermission(ctx);
				assertFalse(ctx.outputText().contains(MAIL_PASS), label + "：不應回傳郵件密碼");

				Admin storedTarget = sqlHelper.findById(target.getId(), Admin.class);
				assertNotNull(storedTarget, label + "：帳號不應被刪除");
				assertEquals(ORIGINAL_HASH, storedTarget.getPass(), label + "：密碼不應被改");
				assertEquals(target.getType(), storedTarget.getType(), label + "：角色不應被改");
			}
		}
	}

	@Test
	void restrictedAdminIsRejectedRegardlessOfPathCase() throws Throwable {
		Admin restricted = storedAdmin("limited", 1);
		Admin superAdmin = storedAdmin("root", 0);
		FakeContext ctx = loggedIn("/ADMINPAGE/ADMIN/del", restricted).param("showAdmin", "true");

		assertEquals(0, runAdminAction(ctx, "del", superAdmin));
		assertNotPermission(ctx);
		assertNotNull(sqlHelper.findById(superAdmin.getId(), Admin.class));
	}

	@Test
	void creditKeyWithoutSessionAdminCannotUseAdminActions() throws Throwable {
		Admin superAdmin = storedAdmin("root", 0);
		String key = creditService.make(superAdmin.getId());
		// 主控端轉發給節點一律用 POST
		FakeContext ctx = new FakeContext("/adminPage/admin/del").method("POST").param("creditKey", key).param("showAdmin", "true");

		assertEquals(0, runAdminAction(ctx, "del", superAdmin));
		assertNotPermission(ctx);
		assertNotNull(sqlHelper.findById(superAdmin.getId(), Admin.class));
	}

	@Test
	void superAdminCanUseAdminActions() throws Throwable {
		filter.settingService.set("mail_pass", MAIL_PASS);

		for (String showAdmin : new String[] { null, "true" }) {
			for (String action : ADMIN_ACTIONS) {
				String label = action + " showAdmin=" + showAdmin;
				Admin superAdmin = storedAdmin("root-" + label, 0);
				Admin other = storedAdmin("other-" + label, 1);

				FakeContext ctx = loggedIn("/adminPage/admin/" + action, superAdmin);
				if (showAdmin != null) {
					ctx.param("showAdmin", showAdmin);
				}

				assertEquals(1, runAdminAction(ctx, action, other), label + "：超管請求應送到 AdminController");
				JSONObject body = JSONUtil.parseObj(ctx.outputText());
				assertTrue(body.getBool("success"), label);

				Admin storedOther = sqlHelper.findById(other.getId(), Admin.class);
				switch (action) {
				case "addOver" -> assertEquals(0, storedOther.getType(), label);
				case "changePassOver" -> assertNotEquals(ORIGINAL_HASH, storedOther.getPass(), label);
				case "del" -> assertNull(storedOther, label);
				default -> {
					// E-561：超管也只拿到「是否已設定」，不回傳密碼
					assertTrue(body.getJSONObject("obj").getBool("mail_passSet"), label);
					assertFalse(ctx.outputText().contains(MAIL_PASS), label);
				}
				}
			}
		}
	}

	@Test
	void getToAdminActionIsRejectedBeforeAuthorization() throws Throwable {
		// 方法檢查（AppFilter.adminInterceptor）在超管檢查之前：GET 一律 405，不論帳號類型
		Admin restricted = storedAdmin("limited", 1);
		Admin superAdmin = storedAdmin("root", 0);
		FakeContext ctx = loggedIn("/adminPage/admin/del", restricted).method("GET");

		assertEquals(0, runAdminAction(ctx, "del", superAdmin));
		assertEquals(405, ctx.status());
		assertNotNull(sqlHelper.findById(superAdmin.getId(), Admin.class));
	}

	@Test
	void restrictedAdminIsRejectedOnReadOnlyAdminGets() throws Throwable {
		// GET 白名單內的管理員頁與查詢會通過 CSRF 檢查，超管檢查是唯一防線
		Admin restricted = storedAdmin("limited", 1);
		for (String path : new String[] { "/adminPage/admin", "/adminPage/admin/detail", "/adminPage/admin/getGroupTree" }) {
			FakeContext ctx = loggedIn(path, restricted).method("GET");

			assertEquals(0, run(ctx), path);
			assertNotPermission(ctx);
		}
	}

	@Test
	void restrictedAdminStillReachesOtherAdminPages() throws Throwable {
		Admin restricted = storedAdmin("limited", 1);
		FakeContext ctx = loggedIn(ADMIN_PAGE, restricted);

		assertEquals(1, run(ctx));
		assertEquals("", ctx.outputText());
	}

	@Test
	void frontInterceptorSetsNoUnreadAttrs() throws Throwable {
		Admin admin = storedAdmin("credit", 0);
		String key = creditService.make(admin.getId());
		filter.settingService.set("lang", "zh_TW");
		filter.settingService.set("brandLogoExt", "png");
		FakeContext ctx = new FakeContext(ADMIN_PAGE).method("POST").param("creditKey", key).param("showAdmin", "true")
				.session("admin", admin);

		assertEquals(1, run(ctx));
		assertEquals(filter.m.getPropertiesTW().getProperty(LANG_KEY), pageMessage(ctx, LANG_KEY), "frontInterceptor 有執行");
		assertAll(List.of("currentVersion", "brandLogoUrl", "geoipDbInfos", "admin", "newVersion", "hasNewVersion", "lang")
				.stream().map(name -> () -> assertNull(ctx.attr(name), name)));
		assertAll(() -> assertNull(ctx.attr("showAdmin"), "showAdmin"), () -> assertNull(ctx.attr("langType"), "langType"));
	}

	@Test
	void shellBootstrapStaysLocalInRemoteMode() throws Throwable {
		Admin root = storedAdmin("root-shell-bootstrap", 0);
		try (TestNode node = new TestNode()) {
			for (String path : new String[] { "/adminPage/shell/bootstrap", "/adminPage/Shell/Bootstrap/" }) {
				FakeContext ctx = loggedIn(path, root).method("GET").session("localType", "remote")
						.session("remote", node.remote);
				assertEquals(1, run(ctx), path);
				assertNull(ctx.redirectUrl(), path);
			}
			FakeContext ctx = loggedIn("/adminPage/shell/bootstrap;x=1", root).session("localType", "remote")
					.session("remote", node.remote);
			assertEquals(1, run(ctx));
			assertNull(ctx.redirectUrl());
			assertEquals(0, node.calls.get());
		}
	}

	@Test
	void shellBootstrapRequiresLogin() throws Throwable {
		assertRedirectedToLogin(new FakeContext("/adminPage/shell/bootstrap").method("GET"));
	}

	@Test
	void logoReadableByRestrictedAdmin() throws Throwable {
		Admin restricted = storedAdmin("limited-logo", 1);
		FakeContext ctx = loggedIn("/adminPage/admin/logo", restricted).method("GET");
		assertEquals(1, run(ctx));
		assertEquals("", ctx.outputText());

		FakeContext upload = loggedIn("/adminPage/admin/uploadLogo", restricted);
		assertEquals(0, run(upload));
		assertNotPermission(upload);
	}

	@Test
	void logoExemptionIsExactPathAndReadOnly() throws Throwable {
		assertTrue(AppFilter.isPublicLogoRead("GET", "/adminpage/admin/logo"));
		assertTrue(AppFilter.isPublicLogoRead("HEAD", "/adminpage/admin/logo"));
		assertTrue(AppFilter.isPublicLogoRead("GET", "/adminPage/Admin/Logo/"));
		assertFalse(AppFilter.isPublicLogoRead("POST", "/adminpage/admin/logo"));
		for (String path : new String[] { "/adminpage/admin/logox", "/adminpage/admin/logo/x",
				"/adminpage/admin/logo;x=1", "/adminpage/admin/logo/../del" }) {
			assertFalse(AppFilter.isPublicLogoRead("GET", path), path);
		}

		Admin restricted = storedAdmin("limited-logo-path", 1);
		// 變形路徑不在 GET 白名單，CSRF 檢查先擋下（405）；不論哪一道擋，handler 都不能被呼叫
		FakeContext ctx = loggedIn("/adminPage/admin/logo/../del", restricted).method("GET");
		assertEquals(0, run(ctx));
		assertTrue(ctx.getHandled());
		assertEquals(405, ctx.status());
	}

	// ───────────── E-556：網址來源驗證與轉發網址 ─────────────

	private static final String LOCAL_CTX = "//localhost:8080";
	private static final String BAD_CTX = "//a\"><script>";

	private void assertCtx(String expected, FakeContext ctx) throws Throwable {
		assertEquals(1, run(ctx));
		assertEquals(expected, ctx.attr("ctx"));
	}

	private FakeContext loginPage() {
		return new FakeContext("/adminPage/login");
	}

	@Test
	void ctxParamIgnoredWithoutCreditKey() throws Throwable {
		assertCtx(LOCAL_CTX, loginPage().param("ctx", Base64.encode("//evil.example")));
		assertCtx(LOCAL_CTX, loggedIn(ADMIN_PAGE).param("ctx", Base64.encode(BAD_CTX)));
	}

	@Test
	void ctxParamAcceptedWithValidCreditKey() throws Throwable {
		String key = creditService.make(storedAdmin("credit", 0).getId());
		assertCtx("//master.test:8080",
				new FakeContext(ADMIN_PAGE).param("creditKey", key).param("ctx", Base64.encode("//master.test:8080")));
		assertCtx(LOCAL_CTX, new FakeContext(ADMIN_PAGE).param("creditKey", key).param("ctx", Base64.encode(BAD_CTX)));
	}

	@Test
	void forwardedHostLayers() throws Throwable {
		assertCtx(LOCAL_CTX, loginPage().header("X-Forwarded-Host", "a\"><script>"));
		assertCtx("//proxy.test", loginPage().header("X-Forwarded-Host", "proxy.test, other"));
		assertCtx("//x:8443", loginPage().header("Host", "x").header("X-Forwarded-Port", "8443"));
		assertCtx("//x", loginPage().header("Host", "x").header("X-Forwarded-Port", "99999"));
		assertCtx("//my_node.test", loginPage().header("X-Forwarded-Host", "my_node.test"));
	}

	@Test
	void ctxLayerEdgeCases() throws Throwable {
		assertCtx("//[::1]:8443", loginPage().header("Host", "[::1]").header("X-Forwarded-Port", "8443"));
		assertCtx("//[::1]:9000", loginPage().header("Host", "[::1]:9000").header("X-Forwarded-Port", "8443"));
		for (String port : List.of("0", "65536", "8a")) {
			assertCtx("//x", loginPage().header("Host", "x").header("X-Forwarded-Port", port));
		}
		for (String host : List.of(" , proxy.test", ",")) {
			assertCtx(LOCAL_CTX, loginPage().header("X-Forwarded-Host", host));
		}
		// 埠超出範圍時整層不合格；Host 不合格時改用請求網址的主機
		assertCtx(LOCAL_CTX, loginPage().header("X-Forwarded-Host", "proxy.test:65536"));
		assertCtx("//real.test:8443",
				loginPage().header("Host", "a b").header("X-Forwarded-Port", "8443").url("http://real.test/adminPage/login"));
		assertCtx(LOCAL_CTX, loginPage().header("Host", null));
		String key = creditService.make(storedAdmin("credit", 0).getId());
		assertCtx(LOCAL_CTX, new FakeContext(ADMIN_PAGE).param("creditKey", key).param("ctx", "%%%"));
	}

	@Test
	void allLayersInvalidGiveEmptyCtx() throws Throwable {
		FakeContext ctx = loggedIn(ADMIN_PAGE).header("X-Forwarded-Host", "a b").header("Host", "a b")
				.url("http://a b/adminPage/server");
		assertCtx("", ctx);
		assertEquals(200, ctx.status());

		assertCtx("", loginPage().header("Host", "a b").url("/adminPage/login"));
	}

	@Test
	void buildUrlUsesRequestPath() {
		Remote remote = new Remote();
		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(9);
		FakeContext ctx = new FakeContext("/adminPage/basic");

		String url = filter.buildUrl("", ctx, remote);
		assertTrue(url.matches("^http://127\\.0\\.0\\.1:9/adminPage/basic\\?jsrandom=\\d+&protocol=http&ctx=$"), url);
		String proxied = filter.buildUrl("//proxy.test", ctx, remote);
		assertTrue(proxied.startsWith("http://127.0.0.1:9/adminPage/basic?jsrandom="), proxied);
		assertTrue(proxied.endsWith("&ctx=" + Base64.encode("//proxy.test")), proxied);

		String encoded = filter.buildUrl("", ctx.url("https://proxy.test/adminPage/conf%2Fa%20b"), remote);
		assertTrue(encoded.startsWith("http://127.0.0.1:9/adminPage/conf%2Fa%20b?jsrandom="), encoded);
		// Host 標頭夾帶路徑與 ? 時，轉發路徑要與 ctx.path()（權限檢查看的路徑）一致
		String injected = filter.buildUrl("", ctx.url("http://x/adminPage/basic?/adminPage/geoip/download"), remote);
		assertTrue(injected.startsWith("http://127.0.0.1:9/adminPage/basic?jsrandom="), injected);
	}

	/** 轉發分支的 BaseController.getAdmin() 讀 Context.current()，所以要先設 ContextHolder */
	private int runForward(FakeContext ctx) throws Throwable {
		ContextHolder.currentSet(ctx);
		try {
			return run(ctx);
		} finally {
			ContextHolder.currentRemove();
		}
	}

	private FakeContext forwardGet(String path, Admin admin, TestNode node) {
		sqlHelper.insertOrUpdate(node.remote);
		return loggedIn(path, admin).method("GET").session("localType", "remote").session("remote", node.remote);
	}

	@Test
	void remoteForwardIgnoresForwardedHost() throws Throwable {
		Admin root = storedAdmin("root-forward-host", 0);
		try (TestNode node = new TestNode()) {
			int expected = 0;
			for (String host : List.of("proxy.test", "my_node.test")) {
				assertEquals(0, runForward(forwardGet("/adminPage/basic", root, node).header("X-Forwarded-Host", host)), host);
				assertEquals(++expected, node.calls.get(), host);
				assertEquals("/adminPage/basic", node.paths.get(node.paths.size() - 1).getPath(), host);
			}
		}
	}

	@Test
	void ctxForwardedWithoutShowAdminForSuperAdmin() throws Throwable {
		Admin root = storedAdmin("root-forward-ctx", 0);
		try (TestNode node = new TestNode()) {
			assertEquals(0, runForward(forwardGet("/adminPage/basic", root, node)));
			assertEquals(1, node.calls.get());
			String query = node.paths.get(0).getQuery();
			for (String part : List.of("jsrandom=", "protocol=", "&ctx=")) {
				assertTrue(query.contains(part), query);
			}
			assertFalse(query.contains("showAdmin"), query);
			assertEquals(LOCAL_CTX, Base64.decodeStr(query.substring(query.indexOf("&ctx=") + 5)));
		}
	}

	// ───────────── E-767：轉發用資料庫裡的節點，不用 session 的副本 ─────────────

	/** 切換節點當時放進 session 的副本：與資料庫的列同一個 id，key 是舊的 */
	private static Remote sessionCopy(Remote stored) {
		Remote copy = new Remote();
		copy.setId(stored.getId());
		copy.setProtocol(stored.getProtocol());
		copy.setIp(stored.getIp());
		copy.setPort(stored.getPort());
		copy.setCreditKey("k1");
		return copy;
	}

	@Test
	void forwardUsesDatabaseCreditKey() throws Throwable {
		Admin root = storedAdmin("root-latest-key", 0);
		try (TestNode node = new TestNode()) {
			node.remote.setCreditKey("k2");
			FakeContext ctx = forwardGet("/adminPage/basic", root, node).session("remote", sessionCopy(node.remote));

			assertEquals(0, runForward(ctx));
			assertNull(ctx.redirectUrl());
			assertEquals(1, node.calls.get());
			List<String> fields = List.of(node.bodies.get(0).split("&"));
			assertTrue(fields.contains("creditKey=k2"), "表單要帶資料庫裡的 key");
			assertFalse(fields.contains("creditKey=k1"), "表單不可帶 session 的舊 key");
		}
	}

	@Test
	void forwardUsesDatabaseAddress() throws Throwable {
		Admin root = storedAdmin("root-latest-address", 0);
		try (TestNode old = new TestNode(); TestNode moved = new TestNode()) {
			FakeContext ctx = forwardGet("/adminPage/basic", root, moved);
			Remote copy = sessionCopy(moved.remote);
			copy.setPort(old.remote.getPort());

			assertEquals(0, runForward(ctx.session("remote", copy)));
			assertNull(ctx.redirectUrl());
			assertEquals(1, moved.calls.get());
			assertEquals(0, old.calls.get());
		}
	}

	@Test
	void deletedNodeStopsForwarding() throws Throwable {
		Admin root = storedAdmin("root-deleted-node", 0);
		try (TestNode node = new TestNode()) {
			FakeContext ctx = forwardGet("/adminPage/basic", root, node);
			sqlHelper.deleteById(node.remote.getId(), Remote.class);
			assertForwardingStopped(ctx, node);

			// session 裡沒有節點也算查不到
			assertForwardingStopped(loggedIn("/adminPage/basic", root).session("localType", "remote"), node);
		}
	}

	private void assertForwardingStopped(FakeContext ctx, TestNode node) throws Throwable {
		assertEquals(0, runForward(ctx));
		assertEquals("/adminPage/login/noServer", ctx.redirectUrl());
		assertEquals(0, node.calls.get());
		assertEquals("local", ctx.session("localType"));
		assertNull(ctx.session("remote"));
	}

	@Test
	void requiresSuperAdminCoversSsoSettings() {
		for (String suffix : List.of("", "/", "/pagedata", "/pagedata/", "/save", "/code/", "/redirect/")) {
			assertTrue(AppFilter.requiresSuperAdmin("/adminpage/sso" + suffix), suffix);
		}
	}

	@Test
	void requiresSuperAdminExemptsSsoLogin() {
		assertFalse(AppFilter.requiresSuperAdmin("/adminpage/sso/redirect"));
		assertFalse(AppFilter.requiresSuperAdmin("/adminpage/sso/code"));
	}

	private void checkSsoSettings(int type, boolean remoteMode) throws Throwable {
		Admin admin = storedAdmin("tester", type);
		for (String path : List.of("/adminPage/sso", "/adminPage/sso/", "/adminPage/sso/pageData",
				"/adminPage/sso/pageData/", "/adminPage/SSO/save", "/adminPage/sso/save")) {
			FakeContext ctx = loggedIn(path, admin).param("showAdmin", "true");
			if (!path.endsWith("/save")) {
				ctx.method("GET");
			}
			if (remoteMode) {
				com.cym.model.Remote remote = new com.cym.model.Remote();
				remote.setProtocol("http");
				remote.setIp("127.0.0.1");
				remote.setPort(1);
				remote.setCreditKey("k");
				ctx.session("localType", "remote").session("remote", remote);
			}
			assertEquals(type == 0 ? 1 : 0, run(ctx), path);
			assertNull(ctx.redirectUrl(), path);
			if (type != 0) {
				assertNotPermission(ctx);
			}
		}
	}

	@Test
	void restrictedAdminCannotUseSsoSettings() throws Throwable {
		checkSsoSettings(1, false);
	}

	@Test
	void superAdminCanUseSsoSettings() throws Throwable {
		checkSsoSettings(0, false);
	}

	@Test
	void restrictedAdminReachesSsoCode() throws Throwable {
		Admin admin = storedAdmin("tester", 1);
		for (String path : List.of("/adminPage/sso/code", "/adminPage/sso/redirect")) {
			assertEquals(1, run(loggedIn(path, admin).method("GET")));
			assertEquals(1, run(new FakeContext(path)));
		}
	}

	@Test
	void ssoStaysLocalWhenViewingRemoteNode() throws Throwable {
		checkSsoSettings(0, true);
	}

	/** E-561：SMTP 設定（含測試信）是本機設定，遠端模式下不轉發；既有行為的回歸測試 */
	@Test
	void mailSettingStaysLocalWhenViewingRemoteNode() throws Throwable {
		Admin root = storedAdmin("root", 0);
		for (String path : List.of("/adminPage/admin/getMailSetting", "/adminPage/admin/updateMailSetting", "/adminPage/admin/testMail")) {
			com.cym.model.Remote remote = new com.cym.model.Remote();
			remote.setProtocol("http");
			remote.setIp("127.0.0.1");
			remote.setPort(1);
			remote.setCreditKey("k");
			FakeContext ctx = loggedIn(path, root)
					.session("localType", "remote").session("remote", remote);
			assertEquals(1, run(ctx), path);
			assertNull(ctx.redirectUrl(), path);
		}
	}

	@Test
	void restrictedAdminIsRejectedOnSsoInRemoteMode() throws Throwable {
		checkSsoSettings(1, true);
	}

	@Test
	void onlySuperAdminSsoDictionaryGetsLocalRouting() throws Throwable {
		Admin root = storedAdmin("root", 0);
		Admin limited = storedAdmin("limited", 1);
		String path = "/adminPage/i18n";
		String header = "X-SSO-Local";
		FakeContext dictionary = loggedIn(path, root).method("GET").header(header, "1").session("localType", "remote");
		assertEquals(1, run(dictionary));
		assertFalse(AppFilter.isLocalSsoDictionary(loggedIn(path, root).method("GET")));
		assertFalse(AppFilter.isLocalSsoDictionary(loggedIn(path, limited).method("GET").header(header, "1")));
		assertFalse(AppFilter.isLocalSsoDictionary(loggedIn(path).header(header, "1")));
		assertFalse(AppFilter.isLocalSsoDictionary(loggedIn(path, root).header(header, "1")));
		assertFalse(AppFilter.isLocalSsoDictionary(loggedIn("/adminPage/log", root).method("GET").header(header, "1")));
		assertRedirectedToLogin(new FakeContext(path).header(header, "1"));
		assertCsrfRejected(loggedIn("/adminPage/log/del", root).header(header, "1").header("X-CSRF-Token", "bad"));
	}

	private FakeContext viewingRemote(String path, int type) {
		com.cym.model.Remote node = new com.cym.model.Remote();
		node.setProtocol("http");
		node.setIp("127.0.0.1");
		node.setPort(1);
		node.setCreditKey("test");
		sqlHelper.insertOrUpdate(node);
		return loggedIn(path, storedAdmin("admin" + type, type)).method("GET")
				.session("remote", node).session("localType", "remote");
	}

	@Test
	void remotePageDictionaryStaysLocalForSuperAdmin() throws Throwable {
		assertLocalDictionary(0);
	}

	@Test
	void remotePageDictionaryStaysLocalForRestrictedAdmin() throws Throwable {
		assertLocalDictionary(1);
	}

	private void assertLocalDictionary(int type) throws Throwable {
		FakeContext ctx = viewingRemote("/adminPage/i18n", type).header("X-Local-Page", "remote");
		assertEquals(1, run(ctx));
		assertNull(ctx.redirectUrl());
	}

	@Test
	void dictionaryWithoutHeaderIsForwarded() throws Throwable {
		assertForwarded(viewingRemote("/adminPage/i18n", 0));
	}

	private void assertForwarded(FakeContext ctx) throws Throwable {
		assertEquals(0, run(ctx));
		assertEquals("/adminPage/login/noServer", ctx.redirectUrl());
	}

	@Test
	void remotePageHeaderWithoutLoginRedirectsToLogin() throws Throwable {
		assertRedirectedToLogin(new FakeContext("/adminPage/i18n").header("X-Local-Page", "remote"));
	}

	@Test
	void localPageHeaderOnlyAffectsDictionaryGet() throws Throwable {
		assertForwarded(viewingRemote("/adminPage/basic", 0).header("X-Local-Page", "remote"));
		assertForwarded(viewingRemote("/adminPage/i18n", 0).method("POST").header("X-Local-Page", "remote"));
		for (String value : List.of("Remote", "1")) {
			assertForwarded(viewingRemote("/adminPage/i18n", 0).header("X-Local-Page", value));
		}
	}

	// ───────────── E-739：監控首頁的字典取自主控端，pageData 照常轉發 ─────────────

	@Test
	void monitorPageDictionaryStaysLocalForSuperAdmin() throws Throwable {
		assertLocalMonitorDictionary(0);
	}

	@Test
	void monitorPageDictionaryStaysLocalForRestrictedAdmin() throws Throwable {
		assertLocalMonitorDictionary(1);
	}

	private void assertLocalMonitorDictionary(int type) throws Throwable {
		FakeContext ctx = viewingRemote("/adminPage/i18n", type).header("X-Local-Page", "monitor");
		assertEquals(1, run(ctx));
		assertNull(ctx.redirectUrl());
	}

	@Test
	void monitorHeaderOnlyAffectsDictionaryGet() throws Throwable {
		assertForwarded(viewingRemote("/adminPage/basic", 0).header("X-Local-Page", "monitor"));
		assertForwarded(viewingRemote("/adminPage/i18n", 0).method("POST").header("X-Local-Page", "monitor"));
		assertForwarded(viewingRemote("/adminPage/i18n", 0).header("X-Local-Page", "Monitor"));
	}

	@Test
	void monitorPageDataIsForwarded() throws Throwable {
		for (int type : new int[] { 0, 1 }) {
			assertForwarded(viewingRemote("/adminPage/monitor/pageData", type));
		}
	}

	// ───────────── E-606：匯出／匯入限超管（遠端模式轉發前檢查） ─────────────

	private com.cym.model.Remote exportRemote() {
		com.cym.model.Remote remote = new com.cym.model.Remote();
		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(1);
		remote.setCreditKey("k");
		sqlHelper.insertOrUpdate(remote);
		return remote;
	}

	private FakeContext viewingRemoteNode(FakeContext ctx) {
		return ctx.session("localType", "remote").session("remote", exportRemote());
	}

	/** 以有效 creditKey 通過登入與 CSRF、但 session 保留指定角色的 POST */
	private FakeContext creditPost(String path, String key, Admin admin) {
		FakeContext ctx = new FakeContext(path).method("POST").param("creditKey", key);
		if (admin != null) {
			Admin sessionAdmin = new Admin();
			sessionAdmin.setId(admin.getId());
			sessionAdmin.setName(admin.getName());
			sessionAdmin.setType(admin.getType());
			ctx.session("admin", sessionAdmin);
		}
		return ctx;
	}

	private void assertExportRejected(FakeContext ctx) throws Throwable {
		assertEquals(0, run(ctx), ctx.path() + "：請求不應轉發");
		assertTrue(ctx.getHandled(), ctx.path());
		assertNull(ctx.redirectUrl(), ctx.path() + "：不應導向 noServer");
		JSONObject body = JSONUtil.parseObj(ctx.outputText());
		assertFalse(body.getBool("success"), ctx.path());
		assertEquals("401", body.getStr("status"), ctx.path());
		assertEquals(m.get("exportStr.noPermission"), body.getStr("msg"), ctx.path());
	}

	@Test
	void normalizedPathCases() {
		assertEquals("", AppFilter.normalizedPath(null));
		assertEquals("/adminpage/export/dataexport", AppFilter.normalizedPath("/adminPage/Export/DataExport;x=1"));
		assertEquals("/adminpage/export/dataimport", AppFilter.normalizedPath("/adminPage\\export\\dataImport"));
		assertEquals("/adminpage/export/dataexport", AppFilter.normalizedPath("/adminPage/x/../export/./dataExport/"));
		assertEquals("/adminpage/export/dataexport", AppFilter.normalizedPath("/../adminPage/export/dataExport"));
		assertEquals("/adminpage/export/dataexport", AppFilter.normalizedPath("/adminPage/export/dataExport "));
		assertEquals("/adminpage/export/dataexport", AppFilter.normalizedPath("/adminPage/export/dataExport\u0000"));
		assertEquals("/", AppFilter.normalizedPath("/"));
	}

	@Test
	void requiresLocalSuperAdminMatches() {
		for (String path : new String[] { "/adminPage/export/dataExport", "/adminpage/export/dataimport",
				"/ADMINPAGE/EXPORT/DATAIMPORT", "/adminPage/export/dataExport/", "/adminPage//export/dataImport",
				"//adminPage/export/dataExport", "/adminPage/export/dataImport;x=1", "/adminPage/export/dataImport;",
				"/adminPage/export/x/../dataExport", "/adminPage/./export/dataImport",
				"/adminPage/export\\dataExport", "/adminPage/export/dataExport " }) {
			assertTrue(AppFilter.requiresLocalSuperAdmin(path), path);
		}
		for (String path : new String[] { "/adminpage/export/logexport", "/adminpage/export/pagedata",
				"/adminpage/export", "/adminpage/export/dataexportx", "/adminpage/export/dataimport/x" }) {
			assertFalse(AppFilter.requiresLocalSuperAdmin(path), path);
		}
	}

	@Test
	void limitedRemoteExportIsRejectedBeforeForward() throws Throwable {
		Admin limited = storedAdmin("limited-remote-export", 1);
		assertExportRejected(viewingRemoteNode(loggedIn("/adminPage/export/dataExport", limited).method("GET")));
		for (String path : new String[] { "/adminPage/export/dataImport;x=1", "/adminPage//export/dataImport",
				"/adminPage/export/dataExport/", "/adminPage/Export/DataImport" }) {
			assertExportRejected(viewingRemoteNode(loggedIn(path, limited)));
		}
	}

	@Test
	void limitedRemoteExportWithOwnCreditKeyIsRejected() throws Throwable {
		Admin limited = storedAdmin("limited-remote-credit", 1);
		String key = creditService.make(limited.getId());
		assertExportRejected(viewingRemoteNode(
				loggedIn("/adminPage/export/dataExport", limited).method("GET").param("creditKey", key)));
		for (String path : new String[] { "/adminPage/export/dataImport;x=1", "/adminPage//export/dataImport",
				"/adminPage/export/dataExport/", "/adminPage/Export/DataImport" }) {
			assertExportRejected(viewingRemoteNode(creditPost(path, key, limited)));
		}
	}

	@Test
	void pageDataStaysLocalInRemoteMode() throws Throwable {
		Admin root = storedAdmin("root-page-data", 0);
		for (String path : new String[] { "/adminPage/export/pageData", "/adminPage/export/pageData/" }) {
			FakeContext ctx = viewingRemoteNode(loggedIn(path, root).method("GET"));
			assertEquals(1, run(ctx), path);
			assertNull(ctx.redirectUrl(), path);
		}
		FakeContext ctx = viewingRemoteNode(loggedIn("/adminPage/Export/PageData;x=1", root));
		assertEquals(1, run(ctx));
		assertNull(ctx.redirectUrl());
	}

	@Test
	void logExportStillForwards() throws Throwable {
		Admin root = storedAdmin("root-log-export", 0);
		assertForwarded(viewingRemoteNode(loggedIn("/adminPage/export/logExport", root)));
	}

	@Test
	void superAdminRemoteExportStillForwards() throws Throwable {
		Admin root = storedAdmin("root-remote-export", 0);
		assertForwarded(viewingRemoteNode(loggedIn("/adminPage/export/dataExport", root)));
	}

	private FakeContext versionPage() throws Throwable {
		FakeContext ctx = new FakeContext(ADMIN_PAGE).session("isLogin", true);
		assertEquals(1, run(ctx));
		return ctx;
	}

	@Test
	void noNewVersionAttrsWhenResult() throws Throwable {
		Version version = new Version("9.9.9", VersionConfigCheckTest.URL);
		filter.versionConfig.newVersion = version;
		FakeContext ctx = versionPage();
		assertNull(ctx.attr("hasNewVersion"));
		assertNull(ctx.attr("newVersion"));
	}

	private void assertNoHint() throws Throwable {
		FakeContext ctx = versionPage();
		assertNull(ctx.attr("newVersion"));
		assertNull(ctx.attr("hasNewVersion"));
	}

	@Test
	void noAttrsWithoutResult() throws Throwable {
		assertNoHint();
	}

	@Test
	void snapshotCurrentDoesNotThrow() throws Throwable {
		filter.versionConfig = new VersionConfigCheckTest.FakeConfig();
		filter.versionConfig.currentVersion = "5.9.0-SNAPSHOT";
		filter.versionConfig.checkVersion();
		assertNoHint();
	}

	@Test
	void clearedResultHidesHint() throws Throwable {
		var config = new VersionConfigCheckTest.FakeConfig();
		filter.versionConfig = config;
		config.checkAgain(VersionConfigCheckTest.BODY.replace("9.9.9", "5.8.9"));
		assertNoHint();
	}

	@Test
	void failedCheckSetsNoHint() throws Throwable {
		var config = new VersionConfigCheckTest.FakeConfig();
		filter.versionConfig = config;
		config.checkAgain(null);
		assertNoHint();
	}

	// ───────────── E-825：五個舊頁網址由主控轉到 Vue 頁 ─────────────

	/** 舊頁網址 → Vue 頁 */
	private static final Map<String, String> LEGACY_PAGES = Map.of(
			"/adminPage/cert", "/adminPage/protectionCert",
			"/adminPage/denyAllow", "/adminPage/protectionCert",
			"/adminPage/bak", "/adminPage/conf",
			"/adminPage/www", "/adminPage/siteResource",
			"/adminPage/password", "/adminPage/siteResource");

	private void assertLegacyRedirect(String target, FakeContext ctx) throws Throwable {
		String label = ctx.method() + " " + ctx.path();
		assertEquals(0, runForward(ctx), label + "：請求不應送到 handler");
		assertEquals(target, ctx.redirectUrl(), label);
		assertTrue(ctx.getHandled(), label);
		assertEquals("", ctx.outputText(), label);
	}

	@Test
	void legacyPageUrlsRedirectToVuePages() throws Throwable {
		for (Admin admin : List.of(storedAdmin("e825-root", 0), storedAdmin("e825-limited", 1))) {
			for (Map.Entry<String, String> page : LEGACY_PAGES.entrySet()) {
				assertLegacyRedirect(page.getValue(), loggedIn(page.getKey(), admin).method("GET")
						.param("keywords", "x").param("legacy", "1"));
				assertLegacyRedirect(page.getValue(), loggedIn(page.getKey(), admin));
			}
			assertLegacyRedirect("/adminPage/protectionCert", loggedIn("/ADMINPAGE/CERT", admin).method("GET"));
			assertLegacyRedirect("/adminPage/conf", loggedIn("/adminPage/bak/", admin).method("GET"));
			assertLegacyRedirect("/adminPage/siteResource", loggedIn("/adminPage/www;x=1", admin));
		}
	}

	@Test
	void legacyPagePostWithoutTokenIsRejectedBeforeRedirect() throws Throwable {
		for (String path : LEGACY_PAGES.keySet()) {
			FakeContext ctx = loggedIn(path).method("POST");
			assertCsrfRejected(ctx);
			assertNull(ctx.redirectUrl(), path);
		}
	}

	@Test
	void legacyPageUrlsRedirectWithoutForwardingInRemoteMode() throws Throwable {
		Admin root = storedAdmin("e825-root-remote", 0);
		try (TestNode node = new TestNode()) {
			for (Map.Entry<String, String> page : LEGACY_PAGES.entrySet()) {
				assertLegacyRedirect(page.getValue(), forwardGet(page.getKey(), root, node));
				assertEquals(0, node.calls.get(), page.getKey());
			}
			// 節點紀錄已刪除：仍轉到 Vue 頁，不是 noServer
			for (Map.Entry<String, String> page : LEGACY_PAGES.entrySet()) {
				FakeContext ctx = forwardGet(page.getKey(), root, node);
				sqlHelper.deleteById(node.remote.getId(), Remote.class);
				assertLegacyRedirect(page.getValue(), ctx);
				assertEquals(0, node.calls.get(), page.getKey());
			}
		}
	}

	@Test
	void dataEndpointsUnderLegacyPrefixesAreNotRedirected() throws Throwable {
		Admin root = storedAdmin("e825-root-data", 0);
		for (FakeContext ctx : List.of(loggedIn("/adminPage/cert/detail", root).method("GET"),
				loggedIn("/adminPage/bak/pageData", root).method("GET"), loggedIn("/adminPage/www/addOver", root),
				loggedIn("/adminPage/certx", root))) {
			assertEquals(1, run(ctx), ctx.path());
			assertNull(ctx.redirectUrl(), ctx.path());
		}
	}

	@Test
	void anonymousLegacyPageUrlGoesToLogin() throws Throwable {
		for (String path : LEGACY_PAGES.keySet()) {
			assertRedirectedToLogin(new FakeContext(path));
		}
	}

	// ───────────── E-900：登入後開 API 說明頁，不套後台的 GET 白名單，也不轉發到節點 ─────────────

	private static final String API_DOC = "/doc/api.html";
	private static final String OLD_API_DOC = "/doc.html";

	private void assertApiDocPasses(FakeContext ctx) throws Throwable {
		int calls = run(ctx);
		String label = ctx.method() + " " + ctx.path() + "，狀態 " + ctx.status();
		assertEquals(1, calls, label);
		assertNotEquals(405, ctx.status(), label);
		assertFalse(ctx.getHandled(), label);
	}

	@Test
	void apiDocGetPassesAfterLogin() {
		assertAll(() -> assertApiDocPasses(loggedIn(API_DOC)), () -> assertApiDocPasses(loggedIn(API_DOC).method("HEAD")),
				() -> assertApiDocPasses(loggedIn("/DOC/API.HTML/")), () -> assertApiDocPasses(loggedIn(OLD_API_DOC)));
	}

	@Test
	void apiDocGetPassesWithCreditKey() throws Throwable {
		String key = creditService.make(storedAdmin("credit", 0).getId());
		assertApiDocPasses(new FakeContext(API_DOC).param("creditKey", key));
	}

	@Test
	void apiDocReadableByRestrictedAdmin() throws Throwable {
		assertApiDocPasses(loggedIn(API_DOC, storedAdmin("limited-api-doc", 1)).method("GET"));
	}

	private void assertApiDocNotForwarded(String path, Admin admin, TestNode node) throws Throwable {
		FakeContext ctx = forwardGet(path, admin, node);
		int calls = runForward(ctx);
		String label = path + "，狀態 " + ctx.status();
		assertEquals(1, calls, label);
		assertEquals(0, node.calls.get(), label);
		assertNull(ctx.redirectUrl(), label);
	}

	@Test
	void apiDocIsNotForwardedInRemoteMode() throws Throwable {
		Admin root = storedAdmin("root-api-doc", 0);
		try (TestNode node = new TestNode()) {
			assertAll(() -> assertApiDocNotForwarded(API_DOC, root, node), () -> assertApiDocNotForwarded(OLD_API_DOC, root, node));
		}
	}

	@Test
	void apiDocStillRequiresLogin() throws Throwable {
		assertRedirectedToLogin(new FakeContext(API_DOC));
		assertRedirectedToLogin(new FakeContext(OLD_API_DOC));
	}

	@Test
	void apiDocVariantsStayMethodNotAllowed() throws Throwable {
		for (String path : List.of("/doc/api.html;x=1", "/doc/api.html/x", "/doc/api.htmlx", "/x/doc/api.html")) {
			assertMethodNotAllowed(loggedIn(path));
		}
	}

	@Test
	void apiDocPostWithoutTokenIsRejected() throws Throwable {
		assertCsrfRejected(loggedIn(API_DOC).method("POST"));
	}

	// ───────────── E-974：轉發 targets/apply 時帶上操作者是不是超管 ─────────────

	private static final String TARGETS_APPLY = "/adminPage/crowdsecGuard/targets/apply";

	/** 在節點檢視下送出請求（keyValues 為參數的鍵值交錯），節點剛好收到一次 */
	private void forwardOnce(TestNode node, FakeContext ctx, String... keyValues) throws Throwable {
		sqlHelper.insertOrUpdate(node.remote);
		ctx.session("localType", "remote").session("remote", node.remote);
		for (int i = 0; i < keyValues.length; i += 2) {
			ctx.paramMap().put(keyValues[i], keyValues[i + 1]);
		}
		assertEquals(0, runForward(ctx), ctx.path());
		assertEquals(1, node.calls.get(), ctx.path());
	}

	/** 以 POST 轉發後，節點收到的本文欄位 */
	private List<String> forwardedFields(String path, Admin admin, String... keyValues) throws Throwable {
		try (TestNode node = new TestNode()) {
			forwardOnce(node, loggedIn(path, admin), keyValues);
			return List.of(node.bodies.get(0).split("&"));
		}
	}

	/** 以 POST 轉發後，節點收到的操作者角色標頭 */
	private List<String> forwardedOperatorHeader(String path, Admin admin) throws Throwable {
		try (TestNode node = new TestNode()) {
			forwardOnce(node, loggedIn(path, admin));
			return node.operatorHeaders.get(0);
		}
	}

	@Test
	void forwardCarriesOperatorRole() throws Throwable {
		Admin root = storedAdmin("root-operator", 0);
		Admin limited = storedAdmin("limited-operator", 1);
		assertAll(
				() -> assertEquals(List.of("true"), forwardedOperatorHeader(TARGETS_APPLY, root)),
				() -> assertEquals(List.of("false"), forwardedOperatorHeader(TARGETS_APPLY, limited)),
				() -> assertEquals(List.of("true"), forwardedOperatorHeader("/adminPage/CrowdsecGuard/Targets/Apply/", root)));
	}

	@Test
	void forwardIgnoresClientOperatorRole() throws Throwable {
		Admin limited = storedAdmin("limited-spoof", 1);
		try (TestNode node = new TestNode()) {
			forwardOnce(node, loggedIn(TARGETS_APPLY, limited).header(AppFilter.OPERATOR_SUPER_HEADER, "true"),
					"operatorSuperAdmin", "true", "targets", "198.18.0.0/28");

			assertEquals(List.of("false"), node.operatorHeaders.get(0));
			List<String> fields = List.of(node.bodies.get(0).split("&"));
			assertTrue(fields.contains("targets=198.18.0.0%2F28"), fields.toString());
			assertTrue(fields.contains("operatorSuperAdmin=true"), fields.toString());
		}
	}

	@Test
	void forwardLeavesOtherPathsAlone() throws Throwable {
		Admin root = storedAdmin("root-other-paths", 0);
		for (String path : List.of("/adminPage/crowdsecGuard/targets/preview", "/adminPage/basic")) {
			assertEquals(List.of(), forwardedOperatorHeader(path, root), path);
		}

		// 本文格式每個路徑都一樣：帳號名與鍵名照原樣，只有值編碼
		Admin spaced = storedAdmin("root other/paths", 0);
		for (String path : List.of("/adminPage/basic", TARGETS_APPLY)) {
			assertEquals(List.of("creditKey=k", "adminName=root other/paths", "a b/c[0]=1%2F2+3"),
					forwardedFields(path, spaced, "a b/c[0]", "1/2 3"), path);
		}
	}

	// ---- 主備授權（E-1004） ----

	private static final String PAIR_KEY = "0123456789abcdef".repeat(4);
	private static final String PRIMARY_IP = "192.0.2.11";

	/** 這一台是備機，主機是 PRIMARY_IP */
	private void pairAsStandby() {
		Map.of("ha.enabled", "true", "ha.role", "backup", "ha.peerIp", PRIMARY_IP, "ha.pairKey", PAIR_KEY)
				.forEach(filter.settingService::set);
	}

	private static FakeContext from(String source, String path) {
		return new FakeContext(path) {
			@Override
			public String remoteIp() {
				return source;
			}
		}.method("POST");
	}

	@Test
	void pairKeyOnlyOpensPeerPaths() throws Throwable {
		pairAsStandby();
		List<String> open = List.of("/adminPage/remote/version", "/adminPage/remote/setAsycPack", "/adminPage/remote/ha/host",
				"/adminPage/remote/ha/probe", "/adminPage/remote/ha/apply", "/adminPage/remote/ha/release",
				"/adminPage/remote/ha/applyConf", "/adminPage/remote/ha/syncState");
		for (String path : open) {
			FakeContext ctx = from(PRIMARY_IP, path).param("haKey", PAIR_KEY);
			assertEquals(1, run(ctx), path);
			assertNull(ctx.redirectUrl(), path);
			for (String wrong : List.of("", "x", PAIR_KEY.toUpperCase(), PAIR_KEY + "0", PAIR_KEY.substring(1))) {
				assertRedirectedToLogin(from(PRIMARY_IP, path).param("haKey", wrong));
			}
			assertRedirectedToLogin(from(PRIMARY_IP, path));
		}
		FakeContext get = from(PRIMARY_IP, "/adminPage/remote/ha/release").method("GET").param("haKey", PAIR_KEY);
		assertEquals(0, run(get));
		assertEquals(405, get.status());

		Admin root = storedAdmin("root-pair", 0);
		for (String path : List.of("/adminPage/remote/ha/status", "/adminPage/remote/ha/request", "/adminPage/remote/ha/cancelRequest",
				"/adminPage/remote/ha/confirm", "/adminPage/remote/ha/enable", "/adminPage/remote/ha/disable",
				"/adminPage/remote/ha/host2", "/adminPage/remote/ha/host/x", "/adminPage/remote/ha", "/adminPage/remote",
				"/adminPage/remote/getAsycPack", "/adminPage/remote/readContent", "/adminPage/conf/replace", "/adminPage/conf/reload",
				"/adminPage/server/addOver", "/adminPage/admin/addOver", "/adminPage/remote/ha/host/../../../conf/replace")) {
			assertRedirectedToLogin(from(PRIMARY_IP, path).param("haKey", PAIR_KEY));
			// 已登入時也當沒帶：不可以因此略過 CSRF 檢查
			FakeContext noToken = from(PRIMARY_IP, path).param("haKey", PAIR_KEY).session("isLogin", true).session("admin", root);
			assertEquals(0, run(noToken), path);
			assertEquals(403, noToken.status(), path);
		}
	}

	@Test
	void pairKeyNeedsThePeerSocketAddress() throws Throwable {
		pairAsStandby();
		String path = "/adminPage/remote/ha/host";
		for (String source : Arrays.asList("192.0.2.12", "::ffff:192.0.2.12", "::1", "127.0.0.1", "", null)) {
			assertRedirectedToLogin(from(source, path).param("haKey", PAIR_KEY).header("X-Forwarded-For", PRIMARY_IP)
					.header("X-Real-IP", PRIMARY_IP).header("Forwarded", "for=" + PRIMARY_IP));
		}
		assertEquals(1, run(from("::ffff:" + PRIMARY_IP, path).param("haKey", PAIR_KEY).header("X-Forwarded-For", "192.0.2.12")
				.header("X-Real-IP", "192.0.2.12")), "IPv4 對應的 IPv6 寫法是同一個位址");
	}

	/** 接上備機的守門（E-1018），並照目前的設定決定要不要關閉 */
	private HaPortGuard guardPort() {
		HaPortGuard guard = new HaPortGuard();
		guard.settingService = filter.settingService;
		guard.refresh();
		filter.haPortGuard = guard;
		return guard;
	}

	/** 守門要在 MCP、靜態檔、轉址與登入檢查之前：其他來源不可以收到任何內容，已登入也一樣 */
	@Test
	void closedStandbyOnlyServesThePrimary() throws Throwable {
		pairAsStandby();
		guardPort();
		Admin root = storedAdmin("root-standby", 0);

		for (String path : List.of("/", "/mcp", "/js/spa/adminShell.js", "/adminPage/login", "/adminPage/login/login",
				"/adminPage/monitor", "/adminPage/remote/ha/status", "/adminPage/remote/ha/invite", "/api/nginx/check")) {
			for (String method : List.of("GET", "POST")) {
				for (String source : List.of("192.0.2.99", "127.0.0.1", PRIMARY_IP)) {
					FakeContext ctx = from(source, path).method(method).param("haKey", PAIR_KEY).session("isLogin", true)
							.session("admin", root);
					String name = method + " " + path + " " + source;
					assertEquals(0, run(ctx), name);
					assertTrue(ctx.getHandled(), name);
					assertEquals("", ctx.outputText(), name);
					assertNull(ctx.redirectUrl(), name);
					assertNull(ctx.setCookie(AdminCsrfGuard.COOKIE), name);
					assertEquals("127.0.0.1".equals(source) ? 200 : 403, ctx.status(), name);
				}
			}
		}

		// 守門只看來源與路徑，授權照舊由後面檢查
		String host = "/adminPage/remote/ha/host";
		assertEquals(1, run(from(PRIMARY_IP, host).param("haKey", PAIR_KEY)));
		assertRedirectedToLogin(from(PRIMARY_IP, host));
	}

	/** 備機關閉前登入的頁面，重新開放後要重新登入；關閉期間不動 session，開放後登入的不受影響 */
	@Test
	void reopenedPortSignsOutOldSessions() throws Throwable {
		HaPortGuard guard = guardPort();
		Admin root = storedAdmin("root-reopen", 0);
		String page = "/adminPage/monitor";
		FakeContext before = from("192.0.2.99", page).method("GET").session("isLogin", true).session("admin", root)
				.session("remote", "node-a").session(HaPortGuard.SESSION_EPOCH, "");
		assertEquals(1, run(before), "從來沒關過，照常使用");

		pairAsStandby();
		guard.refresh();
		assertEquals(0, run(before));
		filter.settingService.applyChanges(Map.of(), Set.of("ha.enabled", "ha.role", "ha.peerIp", "ha.pairKey"));
		guard.refresh();

		assertEquals(0, run(before));
		assertEquals("/adminPage/login", before.redirectUrl());
		for (String key : List.of("isLogin", "admin", "remote")) {
			assertNull(before.session(key), key);
		}
		FakeContext after = from("192.0.2.99", page).method("GET").session("isLogin", true).session("admin", root)
				.session(HaPortGuard.SESSION_EPOCH, guard.sessionEpoch());
		assertEquals(1, run(after));
	}

	@Test
	void publicPairEndpointsOnlyTakePost() throws Throwable {
		for (String action : List.of("invite", "withdraw", "accept")) {
			String path = "/adminPage/remote/ha/" + action;
			FakeContext post = from("192.0.2.12", path);
			assertEquals(1, run(post), path);
			assertNull(post.redirectUrl(), path);
			for (String method : List.of("GET", "HEAD", "PUT", "DELETE")) {
				FakeContext other = from("192.0.2.12", path).method(method);
				assertEquals(0, run(other), path);
				assertEquals(405, other.status(), path + " " + method);
			}
			assertRedirectedToLogin(from("192.0.2.12", path + "2"));
		}
	}

	// ---- 換授權（E-1018） ----

	/** creditKey 可能已經過期，所以免登入；但只有備機收，而且只收主機送來的 POST */
	@Test
	void rekeyIsOnlyOpenToThePrimaryOfThisStandby() throws Throwable {
		String path = "/adminPage/remote/ha/rekey";
		pairAsStandby();
		FakeContext post = from(PRIMARY_IP, path);
		assertEquals(1, run(post));
		assertNull(post.redirectUrl());
		for (String method : List.of("GET", "HEAD", "PUT", "DELETE")) {
			FakeContext other = from(PRIMARY_IP, path).method(method);
			assertEquals(0, run(other), method);
			assertEquals(405, other.status(), method);
		}
		for (String source : Arrays.asList("192.0.2.12", "127.0.0.1", "", null)) {
			assertRedirectedToLogin(from(source, path).header("X-Forwarded-For", PRIMARY_IP).header("X-Real-IP", PRIMARY_IP));
		}
		assertRedirectedToLogin(from(PRIMARY_IP, path + "2"));

		filter.settingService.set("ha.role", "master");
		assertRedirectedToLogin(from(PRIMARY_IP, path));
		filter.settingService.applyChanges(Map.of(), Set.of("ha.enabled", "ha.role"));
		assertRedirectedToLogin(from(PRIMARY_IP, path));
	}

	/** 換好授權之後，節點的 creditKey 與關閉前登入的 session 都不可以再用；換好之前 creditKey 照舊 */
	@Test
	void pairedStandbyOnlyAcceptsThePairKey() throws Throwable {
		pairAsStandby();
		filter.settingService.remove("ha.pairKey");
		HaPortGuard guard = guardPort();
		Admin root = storedAdmin("root-rekey", 0);
		String creditKey = creditService.make(root.getId());
		String version = "/adminPage/remote/version";
		assertEquals(1, run(from(PRIMARY_IP, version).param("creditKey", creditKey)));

		filter.settingService.set("ha.pairKey", PAIR_KEY);
		guard.refresh();
		assertRedirectedToLogin(from(PRIMARY_IP, version).param("creditKey", creditKey));
		assertRedirectedToLogin(from(PRIMARY_IP, version).session("isLogin", true).session("admin", root));
		assertEquals(1, run(from(PRIMARY_IP, version).param("haKey", PAIR_KEY)));
	}
}
