package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.service.SettingService;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;
import com.cym.utils.OutboundUrlGuard;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

class SSOControllerFlowTest {
	private final SSOController controller = new SSOController();
	private final SettingService settings = new SettingService();
	private final MessageUtils messages = TestMessages.load();
	private final List<IdpRequest> requests = new CopyOnWriteArrayList<>();
	private HttpServer idp;
	private String origin;
	private volatile String tokenBody = "{\"access_token\":\"t+&1\"}";
	private volatile String userBody = "{\"user\":\"admin\"}";
	private volatile String redirectTarget;
	private volatile int tokenStatus = 200;
	private volatile int userStatus = 200;

	private record IdpRequest(String method, String path, String query, String body, String contentType) {}

	@BeforeEach
	void setUp() throws Exception {
		var sql = new InMemorySqlHelper();
		var admin = new Admin();
		admin.setName("admin");
		sql.insert(admin);
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		controller.settingService = settings;
		messages.setSettingService(settings);
		ReflectUtil.setFieldValue(controller, "m", messages);
		idp = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		idp.createContext("/", exchange -> {
			try (exchange) {
				requests.add(new IdpRequest(exchange.getRequestMethod(), exchange.getRequestURI().getPath(),
						exchange.getRequestURI().getRawQuery(), new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8), exchange.getRequestHeaders().getFirst("Content-Type")));
				boolean token = "/token".equals(exchange.getRequestURI().getPath());
				byte[] body = (token ? tokenBody : userBody).getBytes(StandardCharsets.UTF_8);
				int status = token ? tokenStatus : userStatus;
				if (status == 302) exchange.getResponseHeaders().set("Location", redirectTarget);
				exchange.sendResponseHeaders(status, body.length);
				exchange.getResponseBody().write(body);
			}
		});
		idp.start();
		origin = "http://127.0.0.1:" + idp.getAddress().getPort();
		settings.set("sso_codeUrl", origin + "/auth");
		settings.set("sso_clientID", "id");
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		idp.stop(0);
	}

	private FakeContext context(String action) {
		var ctx = new FakeContext("/adminPage/sso/" + action);
		ContextHolder.currentSet(ctx);
		return ctx;
	}

	private void assertNotConfigured(FakeContext ctx) {
		var json = JSONUtil.parseObj(ctx.outputText());
		assertEquals(Boolean.FALSE, json.getBool("success"));
		assertEquals(messages.get("ssoStr.notConfigured"), json.getStr("msg"));
		assertNull(ctx.redirectUrl());
	}

	@Test
	void redirectNotConfigured() {
		var ctx = context("redirect");
		controller.redirect(ctx);
		assertNotConfigured(ctx);
	}

	@Test
	void codeNotConfiguredSendsNothing() {
		settings.set("sso_tokenUrl", origin + "/token");
		var ctx = context("code").param("state", "y");
		controller.code("x", ctx);
		assertTrue(requests.isEmpty());
		assertNotConfigured(ctx);
	}

	@Test
	void secretNotRequired() {
		controller.save(origin + "/auth", origin + "/token", origin + "/user", "$.name", "id", "", "http://localhost:8080/adminPage/sso/code");
		var ctx = context("redirect");
		controller.redirect(ctx);
		assertNotNull(ctx.redirectUrl());
	}

	private static final String STATE = "NWUI_SSO_STATE";
	private static final String HOP = "https://nwui.example/adminPage/sso/redirect?hop=1";

	private void configure() {
		controller.save(origin + "/auth", origin + "/token", origin + "/user", "$.user", "a b&c", "", "http://localhost:8080/adminPage/sso/code");
	}

	@Test
	void redirectSetsStateCookie() {
		configure();
		var ctx = context("redirect");
		controller.redirect(ctx);
		var query = cn.hutool.http.HttpUtil.decodeParamMap(java.net.URI.create(ctx.redirectUrl()).getRawQuery(), StandardCharsets.UTF_8);
		assertEquals("a b&c", query.get("client_id"));
		assertTrue(ctx.redirectUrl().contains("client_id=a%20b%26c"));
		var cookie = ctx.setCookie(STATE);
		assertFalse(query.get("state").isBlank());
		assertEquals(query.get("state"), cookie.value);
		assertEquals("/", cookie.path);
		assertTrue(cookie.httpOnly);
		assertEquals(600, cookie.maxAge);
	}

	private void assertInvalid(String cookie, String param) {
		var ctx = context("code").cookie(STATE, cookie).param("state", param);
		controller.code("x", ctx);
		assertEquals(messages.get("ssoStr.stateInvalid"), JSONUtil.parseObj(ctx.outputText()).getStr("msg"));
		assertTrue(requests.isEmpty());
		assertEquals(0, ctx.setCookie(STATE).maxAge);
	}

	@Test
	void codeRejectsMissingOrWrongState() {
		configure();
		assertInvalid("abc", null);
		assertInvalid("abc", "xyz");
		assertInvalid(null, "abc");
	}

	@Test
	void stateCompareIsExact() {
		configure();
		assertInvalid("abc", " abc");
	}

	@Test
	void stateCookieClearedOnSuccessToo() {
		configure();
		var ctx = context("code").cookie(STATE, "abc").param("state", "abc");
		controller.code("x", ctx);
		assertTrue(ctx.outputText().contains("/adminPage/monitor"));
		assertEquals(0, ctx.setCookie(STATE).maxAge);
	}

	private FakeContext redirect(String host, String hop) {
		configure();
		settings.set("sso_callbackUrl", "https://nwui.example/adminPage/sso/code");
		var ctx = context("redirect").header("Host", host).param("hop", hop);
		controller.redirect(ctx);
		return ctx;
	}

	@Test
	void hopWhenHostDiffers() {
		var ctx = redirect("10.0.0.1:8080", null);
		assertEquals(HOP, ctx.redirectUrl());
		assertNull(ctx.setCookie(STATE));
		ctx = redirect("10.0.0.1:8080", "1");
		assertTrue(ctx.redirectUrl().startsWith(origin + "/auth?"));
		assertNotNull(ctx.setCookie(STATE));
		ctx = context("redirect").header("Host", "other").param("next", "http://example.org").param("hop", "2");
		controller.redirect(ctx);
		assertEquals(HOP, ctx.redirectUrl());
	}

	@Test
	void hopWhenHostMissing() {
		assertEquals(HOP, redirect(null, null).redirectUrl());
		assertNotNull(redirect(null, "1").setCookie(STATE));
	}

	@Test
	void sameHostIgnoringCaseAndDefaultPort() {
		assertNotNull(redirect("NWUI.example:443", null).setCookie(STATE));
	}

	@Test
	void nonDefaultPortIsDifferentHost() {
		assertEquals(HOP, redirect("nwui.example:8443", null).redirectUrl());
	}

	@Test
	void redirectRejectsStoredInvalidUrls() {
		for (String key : List.of("sso_codeUrl", "sso_callbackUrl")) {
			configure();
			settings.set(key, "javascript:alert(1)");
			var ctx = context("redirect");
			controller.redirect(ctx);
			assertNotConfigured(ctx);
			assertNull(ctx.setCookie(STATE));
		}
	}

	private FakeContext callback() {
		var ctx = context("code").cookie(STATE, "abc").param("state", "abc");
		controller.code("test-code", ctx);
		return ctx;
	}

	private static Map<String, String> decode(String encoded) {
		var fields = new HashMap<String, String>();
		for (String field : encoded.split("&")) {
			String[] pair = field.split("=", 2);
			if (pair.length == 2) fields.put(pair[0], URLDecoder.decode(pair[1], StandardCharsets.UTF_8));
		}
		return fields;
	}

	@Test
	void paddedUrlsWorkThroughoutLogin() {
		String callbackUrl = "http://localhost:8080/adminPage/sso/code";
		controller.save(" " + origin + "/auth ", " " + origin + "/token ", " " + origin + "/user ",
				"$.user", " id ", " secret ", " " + callbackUrl + " ");
		assertEquals(" " + origin + "/auth ", settings.get("sso_codeUrl"));
		assertEquals(" " + origin + "/token ", settings.get("sso_tokenUrl"));
		assertEquals(" " + origin + "/user ", settings.get("sso_userinfoUrl"));
		assertEquals(" " + callbackUrl + " ", settings.get("sso_callbackUrl"));
		var redirect = context("redirect");
		controller.redirect(redirect);
		var authorization = java.net.URI.create(redirect.redirectUrl());
		assertEquals(origin + "/auth", redirect.redirectUrl().split("\\?", 2)[0]);
		var query = decode(authorization.getRawQuery());
		assertEquals(callbackUrl, query.get("redirect_uri"));
		assertEquals(" id ", query.get("client_id"));
		var ctx = context("code").cookie(STATE, redirect.setCookie(STATE).value).param("state", query.get("state"));
		controller.code("x", ctx);
		assertTrue(ctx.outputText().contains("/adminPage/monitor"));
		assertEquals("/token", requests.get(0).path());
		assertEquals("/user", requests.get(1).path());
		var form = decode(requests.get(0).body());
		assertEquals(callbackUrl, form.get("redirect_uri"));
		assertEquals(" id ", form.get("client_id"));
		assertEquals(" secret ", form.get("client_secret"));
	}

	@Test
	void tokenRequestUsesFormBody() {
		configure();
		settings.set("sso_clientID", "a b&c=d+é");
		settings.set("sso_clientSecret", "s3cr3t");
		callback();
		var token = requests.get(0);
		assertEquals("POST", token.method());
		assertNull(token.query());
		assertTrue(token.contentType().startsWith("application/x-www-form-urlencoded"));
		var form = decode(token.body());
		assertEquals("authorization_code", form.get("grant_type"));
		assertEquals("a b&c=d+é", form.get("client_id"));
		assertEquals("s3cr3t", form.get("client_secret"));
		assertEquals("test-code", form.get("code"));
		assertEquals(settings.get("sso_callbackUrl"), form.get("redirect_uri"));
		assertTrue(form.containsKey("oauth_timestamp"));
	}

	@Test
	void blankSecretNotSent() {
		configure();
		callback();
		assertFalse(decode(requests.get(0).body()).containsKey("client_secret"));
		assertFalse(requests.get(0).body().contains("null"));
	}

	@Test
	void userinfoTokenEncodedAndQueryJoined() {
		configure();
		settings.set("sso_userinfoUrl", origin + "/u?x=1");
		callback();
		var user = requests.get(1);
		assertEquals("/u", user.path());
		assertTrue(user.query().startsWith("x=1&access_token="));
		assertEquals("t+&1", decode(user.query()).get("access_token"));
	}

	private void assertRejected(String message) {
		assertNotNull(message);
		var ctx = callback();
		assertEquals(message, JSONUtil.parseObj(ctx.outputText()).getStr("msg"));
		assertNull(ctx.session("isLogin", Boolean.class));
	}

	@Test
	void blockedEndpoints() {
		for (String stage : List.of("token", "userinfo")) {
			configure();
			String blocked = "http://169.254.169.254/" + (stage.equals("token") ? "t" : "u");
			assertEquals(OutboundUrlGuard.Verdict.BLOCKED_ADDRESS, OutboundUrlGuard.check(blocked, OutboundUrlGuard.Parser.URL));
			settings.set("sso_" + stage + "Url", blocked);
			assertRejected(messages.get("ssoStr.urlInvalid").replace("{0}", messages.get("ssoStr." + stage + "Addr")));
			assertEquals(stage.equals("token") ? 0 : 1, requests.size());
		}
	}

	@Test
	void unsuccessfulStatuses() throws Exception {
		configure();
		var redirects = new AtomicInteger();
		var target = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		target.createContext("/", exchange -> {
			try (exchange) {
				redirects.incrementAndGet();
				exchange.sendResponseHeaders(400, -1);
			}
		});
		target.start();
		try {
			redirectTarget = "http://127.0.0.1:" + target.getAddress().getPort() + "/redirect-target";
			for (int status : List.of(302, 500)) {
				tokenStatus = status;
				assertRejected(messages.get("ssoStr.loginFailed"));
				assertEquals(1, requests.size());
				requests.clear();
				tokenStatus = 200;
				userStatus = status;
				assertRejected(messages.get("ssoStr.loginFailed"));
				assertEquals(2, requests.size());
				assertEquals(0, redirects.get());
				requests.clear();
				userStatus = 200;
			}
		} finally {
			target.stop(0);
		}
	}

	@Test
	void badTokenResponsesAreLoginFailed() {
		configure();
		settings.set("sso_clientSecret", "s3cr3t");
		try (var logs = LogCapture.attach(SSOController.class)) {
			for (String body : List.of("not json", "{}", "{\"access_token\":123}", "x".repeat(1_048_576))) {
				tokenBody = body;
				assertRejected(messages.get("ssoStr.loginFailed"));
				var log = logs.messages().get(logs.messages().size() - 1);
				assertTrue(log.contains("token"));
				for (String sensitive : List.of("s3cr3t", origin, body, "xxxx")) assertFalse(log.contains(sensitive));
			}
		}
	}

	@Test
	void unsuccessfulUserinfoResponseLogsNoSensitiveData() {
		configure();
		settings.set("sso_clientSecret", "secret-marker");
		tokenBody = "{\"access_token\":\"access-token-marker\"}";
		userStatus = 500;
		userBody = "{\"error\":\"userinfo-error-marker\"}";
		try (var logs = LogCapture.attach(SSOController.class)) {
			assertRejected(messages.get("ssoStr.loginFailed"));
			assertEquals(2, requests.size());
			String log = String.join("\n", logs.messages());
			assertTrue(log.contains("userinfo"));
			for (String sensitive : List.of("secret-marker", "access-token-marker", "userinfo-error-marker", origin)) {
				assertFalse(log.contains(sensitive), sensitive);
			}
		}
	}

	@Test
	void jsonpathFailuresAreLoginFailed() {
		configure();
		try (var logs = LogCapture.attach(SSOController.class)) {
			for (String body : List.of("{\"user\":123}", "{\"other\":\"a\"}", "{\"user\":\"\"}")) {
				userBody = body;
				assertRejected(messages.get("ssoStr.loginFailed"));
				assertTrue(logs.messages().get(logs.messages().size() - 1).contains("jsonpath"));
			}
		}
	}

	@Test
	void accountNameMustMatchExactly() {
		configure();
		var sql = new InMemorySqlHelper() {
			@Override public <T> T findOneByQuery(ConditionWrapper query, Class<T> type) {
				return findById("1", type);
			}
		};
		var admin = new Admin();
		admin.setId("1");
		admin.setName("admin");
		sql.insert(admin);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		userBody = "{\"user\":\"Admin\"}";
		assertRejected(messages.get("ssoStr.userNotExist"));
		userBody = "{\"user\":\"admin\"}";
		assertEquals(Boolean.TRUE, callback().session("isLogin", Boolean.class));
	}

	/** SSO 登入不核發也不更換記住我，其他裝置的 autoKey 照常有效 */
	@Test
	void ssoLoginKeepsAutoKeyAndRenewsCsrf() {
		configure();
		var sql = (InMemorySqlHelper) ReflectUtil.getFieldValue(controller, "sqlHelper");
		var admin = sql.findAll(Admin.class).get(0);
		admin.setAutoKey("K");
		admin.setAutoKeyTime(1L);
		sql.updateById(admin);

		var ctx = context("code").cookie(STATE, "abc").param("state", "abc").session("csrfToken", "old");
		controller.code("test-code", ctx);

		assertEquals(Boolean.TRUE, ctx.session("isLogin", Boolean.class));
		var stored = sql.findById(admin.getId(), Admin.class);
		assertEquals("K", stored.getAutoKey());
		assertEquals(1L, stored.getAutoKeyTime());
		String token = ctx.session("csrfToken", String.class);
		assertNotNull(token);
		assertNotEquals("old", token);
		assertEquals(token, ctx.setCookie("NWUI_CSRF").value);
		assertEquals(1, ctx.sessionIdChanges());
	}

	@Test
	void needsResaveBlocksLogin() {
		configure();
		settings.set("sso_needsResave", "1");
		var ctx = context("redirect");
		controller.redirect(ctx);
		assertNotConfigured(ctx);
		assertNotConfigured(callback());
		assertTrue(requests.isEmpty());
		configure();
		ctx = context("redirect");
		controller.redirect(ctx);
		assertNotNull(ctx.redirectUrl());
	}
}
