package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.FilterChain;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.controller.adminPage.LoginController;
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
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** E-625：免登入的 login 家族只比對精確路徑，並檢查方法與 CSRF token。 */
class AppFilterLoginFamilyTest {
	private static final String TOKEN = "tok-1";
	private static final List<String> POST_ONLY = List.of("login", "getAuth", "getCredit", "autoLogin", "addAdmin",
			"changeLang", "loginOut");

	private InMemorySqlHelper sqlHelper;
	private MessageUtils m;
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
		CreditService creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(adminService, "creditService", creditService);

		VersionConfig versionConfig = new VersionConfig();
		versionConfig.currentVersion = "0.0.0";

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
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	/** 跑一次過濾器，回傳後面的 handler 被呼叫幾次 */
	private int run(FakeContext ctx) throws Throwable {
		return run(ctx, c -> {
		});
	}

	private int run(FakeContext ctx, FilterChain handler) throws Throwable {
		AtomicInteger calls = new AtomicInteger();
		filter.doFilter(ctx, c -> {
			calls.incrementAndGet();
			handler.doFilter(c);
		});
		return calls.get();
	}

	private static FakeContext post(String action) {
		return new FakeContext("/adminPage/login/" + action).method("POST");
	}

	private static FakeContext loggedIn(FakeContext ctx) {
		Admin admin = new Admin();
		admin.setName("root");
		admin.setType(0);
		return ctx.session("isLogin", true).session("admin", admin).session("csrfToken", TOKEN);
	}

	private void assertCsrfRejected(FakeContext ctx) throws Throwable {
		assertEquals(0, run(ctx), "請求不應送到 handler");
		assertTrue(ctx.getHandled());
		assertEquals(403, ctx.status());
		JSONObject body = JSONUtil.parseObj(ctx.outputText());
		assertFalse(body.getBool("success"));
		assertEquals("403", body.getStr("status"));
		assertEquals(m.get("commonStr.csrfRejected"), body.getStr("msg"));
	}

	@Test
	void loginFamilyPathsAreExact() {
		for (String path : List.of("/adminpage/login", "/adminpage/login/getcode", "/adminpage/sso/code",
				"/adminpage/sso/redirect")) {
			assertTrue(AppFilter.isLoginFamilyPath(path), path);
		}
		for (String path : List.of("/adminpage/loginlog", "/adminpage/basic/adminpage/login", "/adminpage/sso/codex",
				"/x/adminpage/login")) {
			assertFalse(AppFilter.isLoginFamilyPath(path), path);
		}
	}

	@Test
	void pathContainingLoginIsNotExempt() throws Throwable {
		for (String path : List.of("/adminPage/basic/adminpage/login", "/adminPage/login/../basic")) {
			FakeContext ctx = new FakeContext(path);
			assertEquals(0, run(ctx), path);
			assertTrue(ctx.getHandled(), path);
			assertEquals("/adminPage/login", ctx.redirectUrl(), path);
		}
	}

	@Test
	void postOnlyEndpointsRejectGet() throws Throwable {
		for (String action : POST_ONLY) {
			for (String method : List.of("GET", "HEAD", "PUT", "DELETE", "PATCH", "OPTIONS")) {
				String label = method + " " + action;
				FakeContext ctx = new FakeContext("/adminPage/login/" + action).method(method);
				assertEquals(0, run(ctx), label);
				assertTrue(ctx.getHandled(), label);
				assertEquals(405, ctx.status(), label);
				assertEquals("POST", ctx.headerOfResponse("Allow"), label);
				assertEquals(m.get("commonStr.methodNotAllowed"), JSONUtil.parseObj(ctx.outputText()).getStr("msg"), label);
			}
		}

		FakeContext login = new FakeContext("/adminPage/login/login").param("name", "bg==").param("pass", "cA==").param("code", "Yw==");
		assertEquals(0, run(login, c -> c.sessionSet("isLogin", true)));
		assertNull(login.session("isLogin"));
	}

	@Test
	void readOnlyLoginEndpointsAllowGet() throws Throwable {
		for (String suffix : List.of("", "/getCode", "/getRemoteCode", "/pageData", "/noServer")) {
			FakeContext ctx = new FakeContext("/adminPage/login" + suffix);
			assertEquals(1, run(ctx), suffix);
			assertEquals(200, ctx.status(), suffix);
		}
	}

	@Test
	void changeLangNeedsToken() throws Throwable {
		assertCsrfRejected(loggedIn(post("changeLang")));
		assertCsrfRejected(loggedIn(post("changeLang")).header("X-CSRF-Token", "wrong"));
		assertCsrfRejected(loggedIn(post("changeLang")).param("_csrf", "wrong"));
		assertCsrfRejected(post("changeLang"));

		assertEquals(1, run(loggedIn(post("changeLang")).header("X-CSRF-Token", TOKEN)));
		assertEquals(1, run(loggedIn(post("changeLang")).param("_csrf", TOKEN)));
	}

	@Test
	void logoutNeedsTokenOnlyWhenLoggedIn() throws Throwable {
		assertCsrfRejected(loggedIn(post("loginOut")));
		assertCsrfRejected(loggedIn(post("loginOut")).param("_csrf", "wrong"));
		assertEquals(1, run(loggedIn(post("loginOut")).param("_csrf", TOKEN)));
		assertEquals(1, run(post("loginOut")));
	}

	@Test
	void anonymousInitCanChangeLangWithPageToken() throws Throwable {
		LoginController controller = new LoginController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(controller, "settingService", filter.settingService);
		ReflectUtil.setFieldValue(controller, "m", m);

		FakeContext page = new FakeContext("/adminPage/login");
		ContextHolder.currentSet(page);
		assertEquals(1, run(page, c -> controller.admin(new ModelAndView())));
		assertNotNull(page.setCookie(AdminCsrfGuard.COOKIE), "未初始化的登入頁要發 token");
		String token = page.setCookie(AdminCsrfGuard.COOKIE).value;
		assertEquals(page.session("csrfToken"), token);

		FakeContext denied = post("changeLang").session("csrfToken", token).param("lang", "en_US");
		ContextHolder.currentSet(denied);
		assertCsrfRejected(denied);
		assertNull(filter.settingService.get("lang"));

		FakeContext allowed = post("changeLang").session("csrfToken", token).header("X-CSRF-Token", token).param("lang", "en_US");
		ContextHolder.currentSet(allowed);
		JsonResult<?>[] result = new JsonResult<?>[1];
		assertEquals(1, run(allowed, c -> result[0] = controller.changeLang(c.param("lang"))));
		assertTrue(result[0].isSuccess());
		assertEquals("en_US", filter.settingService.get("lang"));
	}

	@Test
	void loginFamilyNeverForwards() throws Throwable {
		Remote remote = new Remote();
		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(1);
		remote.setCreditKey("k");
		for (String action : List.of("loginOut", "changeLang")) {
			FakeContext ctx = loggedIn(post(action)).header("X-CSRF-Token", TOKEN).session("localType", "remote")
					.session("remote", remote);
			assertEquals(1, run(ctx), action);
			assertNotEquals("/adminPage/login/noServer", ctx.redirectUrl(), action);
		}
	}

	@Test
	void jsrandomIsRandomHex() throws Throwable {
		FakeContext ctx = new FakeContext("/adminPage/login");
		assertEquals(1, run(ctx));
		String jsrandom = ctx.attr("jsrandom");
		assertTrue(jsrandom.matches("^[0-9a-f]{8}$"), jsrandom);
		assertNotEquals(filter.versionConfig.currentVersion, jsrandom);
		assertEquals(filter.jsrandom, jsrandom);
		assertNotEquals(new AppFilter().jsrandom, new AppFilter().jsrandom, "重啟後改變");
	}

	@Test
	void renewCsrfTokenReplacesToken() {
		FakeContext ctx = new FakeContext("/adminPage/login").session("csrfToken", TOKEN).cookie(AdminCsrfGuard.COOKIE, TOKEN);
		AppFilter.renewCsrfToken(ctx);
		String token = ctx.session("csrfToken", String.class);
		assertNotNull(token);
		assertNotEquals(TOKEN, token);
		assertEquals(token, ctx.setCookie(AdminCsrfGuard.COOKIE).value);
	}
}
