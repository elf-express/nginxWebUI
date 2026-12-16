package com.cym.controller.adminPage;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.RemoteService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.RemoteCaptchaFetcher;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

class RemoteControllerCodeIdTest {
	private static final String ID = "0123456789abcdef0123456789abcdef";
	private final FakeContext ctx = new FakeContext("/adminPage/remote");
	private final InMemorySqlHelper db = new InMemorySqlHelper();
	private final Remote node = new Remote();
	private HttpServer server;
	private String url;
	private volatile String query;
	private volatile List<String> creditFields;
	private Map<String, Object> authForm;
	private final RemoteController controller = new RemoteController() {
		@Override
		String postToRemote(String url, Map<String, Object> form, int timeoutMs) {
			authForm = form;
			return "{\"success\":true,\"obj\":{\"auth\":false}}";
		}
	};

	@BeforeEach
	void setUp() throws IOException {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext(RemoteCaptchaFetcher.CAPTCHA_PATH, ex -> {
			query = ex.getRequestURI().getRawQuery();
			respond(ex, "image/png", Base64.getDecoder().decode(
					"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII="));
		});
		server.createContext("/adminPage/login/getCredit", ex -> {
			creditFields = Arrays.asList(new String(ex.getRequestBody().readAllBytes(), UTF_8).split("&"));
			respond(ex, "application/json", "{\"success\":true,\"obj\":{\"creditKey\":\"stub\",\"system\":\"Linux\"}}".getBytes(UTF_8));
		});
		server.start();
		node.setProtocol("http");
		node.setIp("127.0.0.1");
		node.setPort(server.getAddress().getPort());
		node.setName("stub");
		node.setPass("test");
		url = RemoteService.nodeUrl(node, RemoteCaptchaFetcher.CAPTCHA_PATH) + "?t=123";

		controller.remoteService = new RemoteService();
		ReflectUtil.setFieldValue(controller.remoteService, "sqlHelper", db);
		ReflectUtil.setFieldValue(controller, "sqlHelper", db);
		Admin admin = new Admin();
		admin.setType(0);
		ctx.session("admin", admin);
		ContextHolder.currentSet(ctx);
	}

	private static void respond(HttpExchange ex, String type, byte[] body) throws IOException {
		try (ex) {
			ex.getResponseHeaders().set("Content-Type", type);
			ex.sendResponseHeaders(200, body.length);
			ex.getResponseBody().write(body);
		}
	}

	@AfterEach
	void tearDown() {
		server.stop(0);
		ContextHolder.currentRemove();
	}

	@Test
	void newCodeIdIs32LowerHex() {
		String id = RemoteController.newCodeId();
		assertTrue(id.matches("[0-9a-f]{32}"));
		assertNotEquals(id, RemoteController.newCodeId());
	}

	@Test
	void srcStoresCodeIdAndForwardsIt() throws Exception {
		controller.src(url);
		String id = ctx.session(RemoteController.CODE_ID_SESSION, String.class);
		assertTrue(id.matches("[0-9a-f]{32}"));
		assertEquals("codeId=" + id, query);
	}

	@Test
	void eachSrcCallMakesNewCodeId() throws Exception {
		controller.src(url);
		String first = query;
		assertNotNull(first);
		controller.src(url);
		assertNotEquals(first, query);
		assertEquals("codeId=" + ctx.session(RemoteController.CODE_ID_SESSION), query);
	}

	@Test
	void getAuthForwardsSessionCodeId() {
		ctx.session(RemoteController.CODE_ID_SESSION, ID);
		assertTrue(controller.getAuth(node, "1234").isSuccess());
		assertEquals(ID, authForm.get("codeId"));
	}

	@Test
	void addOverForwardsSessionCodeId() {
		ctx.session(RemoteController.CODE_ID_SESSION, ID);
		assertTrue(controller.addOver(node, "1234", "").isSuccess());
		assertTrue(creditFields.contains("codeId=" + ID));
	}

	@Test
	void noSessionCodeIdOmitsField() {
		assertTrue(controller.getAuth(node, "1234").isSuccess());
		assertFalse(authForm.containsKey("codeId"));
		assertTrue(controller.addOver(node, "1234", "").isSuccess());
		assertFalse(creditFields.stream().anyMatch(field -> field.startsWith("codeId=")));
	}

	@Test
	void addOverStoresEmptyPass() {
		node.setPass("secret");
		assertTrue(controller.addOver(node, "1234", "").isSuccess());

		String encoded = creditFields.stream().filter(field -> field.startsWith("pass="))
				.findFirst().orElseThrow().substring("pass=".length());
		Base64.Decoder decoder = Base64.getDecoder();
		assertEquals("secret", new String(decoder.decode(decoder.decode(URLDecoder.decode(encoded, UTF_8))), UTF_8));
		Remote stored = db.findById(node.getId(), Remote.class);
		assertEquals("stub", stored.getCreditKey());
		assertEquals("", stored.getPass());
	}

	@Test
	void editKeepsPassEmpty() {
		Remote existing = new Remote();
		existing.setIp(node.getIp());
		existing.setPort(node.getPort());
		existing.setPass("");
		String id = db.insertOrUpdate(existing);
		node.setId(id);
		node.setPass("secret2");

		assertTrue(controller.addOver(node, "1234", "").isSuccess());
		assertEquals(1L, db.findAllCount(Remote.class));
		assertEquals("stub", db.findById(id, Remote.class).getCreditKey());
		assertEquals("", db.findById(id, Remote.class).getPass());
	}
}
