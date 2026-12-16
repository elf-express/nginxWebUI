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
				byte[] body = "{\"access_token\":\"test-token\"}".getBytes(StandardCharsets.UTF_8);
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
}
