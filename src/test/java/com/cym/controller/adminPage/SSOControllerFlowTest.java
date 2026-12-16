package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;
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

	private record IdpRequest(String method, String path, String query, String body) {}

	@BeforeEach
	void setUp() throws Exception {
		var sql = new InMemorySqlHelper();
		var admin = new Admin();
		admin.setName("alice");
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
						exchange.getRequestURI().getRawQuery(), new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)));
				String response = "/user".equals(exchange.getRequestURI().getPath()) ? "{\"user\":\"alice\"}" : "{\"access_token\":\"t\"}";
				byte[] body = response.getBytes(StandardCharsets.UTF_8);
				exchange.sendResponseHeaders(200, body.length);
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
}
