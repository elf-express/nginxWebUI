package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.ext.AsycPack;
import com.cym.ext.Tree;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.ConfService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

class RemoteControllerAsycReportTest {
	private final RemoteController controller = new RemoteController();
	private final InMemorySqlHelper db = new InMemorySqlHelper();
	private final MessageUtils messages = TestMessages.load();
	private final AtomicInteger pushes = new AtomicInteger();
	private String lang = "en_US";
	private HttpServer online, failing;
	private Remote a, b, c;
	private int localWrites;
	private Runnable onReadSource = () -> {};
	private volatile int status = 500;
	private volatile String body = "{\"success\":true}";

	@BeforeEach
	void setUp() throws IOException {
		RemoteService service = new RemoteService();
		ReflectUtil.setFieldValue(service, "sqlHelper", db);
		ReflectUtil.setFieldValue(controller, "remoteService", service);
		ReflectUtil.setFieldValue(controller, "sqlHelper", db);
		messages.setSettingService(new SettingService() {
			@Override
			public String get(String key) {
				return lang;
			}
		});
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "confService", new ConfService() {
			// A fixed local source avoids needing a database-backed ConfService.
			@Override
			public AsycPack getAsycPack(String[] data) {
				onReadSource.run();
				return new AsycPack();
			}

			@Override
			public void setAsycPack(AsycPack pack) {
				localWrites++;
			}
		});
		Admin admin = new Admin();
		admin.setName("admin");
		admin.setType(0);
		ContextHolder.currentSet(new FakeContext("/adminPage/remote/asyc").session("admin", admin));

		online = server();
		online.createContext("/adminPage/remote/setAsycPack", exchange -> {
			pushes.incrementAndGet();
			reply(exchange, 200, "{\"success\":true}");
		});
		failing = server();
		failing.createContext("/adminPage/remote/setAsycPack", exchange -> reply(exchange, status, body));
		HttpServer offline = server();
		a = node(online, "A");
		b = node(failing, "B");
		c = node(offline, null);
		offline.stop(0);
	}

	private HttpServer server() throws IOException {
		HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/adminPage/remote/version", exchange -> reply(exchange, 200, "{}"));
		server.start();
		return server;
	}

	private void reply(HttpExchange exchange, int code, String payload) throws IOException {
		try (exchange) {
			exchange.getRequestBody().readAllBytes();
			byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
			exchange.sendResponseHeaders(code, bytes.length);
			exchange.getResponseBody().write(bytes);
		}
	}

	private Remote node(HttpServer server, String alias) {
		Remote node = new Remote();
		node.setProtocol("http");
		node.setIp("127.0.0.1");
		node.setPort(server.getAddress().getPort());
		node.setDescr(alias);
		node.setCreditKey("private");
		db.insertOrUpdate(node);
		return node;
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		online.stop(0);
		failing.stop(0);
	}

	private JsonResult<?> sync(String... targets) {
		return controller.asyc("local", targets, new String[] { "basic" });
	}

	@SuppressWarnings("unchecked")
	private List<Map<String, Object>> failed(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		return (List<Map<String, Object>>) ((Map<?, ?>) result.getObj()).get("failed");
	}

	@Test
	void reportsFailedNodesOnly() {
		JsonResult<?> result = sync(a.getId(), b.getId(), c.getId());
		List<Map<String, Object>> failed = failed(result);
		String addresses = "127.0.0.1:" + b.getPort() + ", 127.0.0.1:" + c.getPort();
		assertEquals(messages.get("remoteStr.asycPartialFail").replace("{0}", addresses), result.getMsg());
		assertEquals(List.of(b.getId(), c.getId()), failed.stream().map(item -> item.get("id")).toList());
		for (Map<String, Object> item : failed) {
			assertEquals(Set.of("id", "ip", "port", "descr"), item.keySet());
		}
		assertNull(failed.get(1).get("descr"));
		assertEquals(1, pushes.get());
	}

	@Test
	void deletedAfterAuthorizationIsReportedWithoutPushingAndLaterTargetsStillRun() {
		onReadSource = () -> db.deleteById(a.getId(), Remote.class);
		Remote next = node(online, "next");
		JsonResult<?> result = sync(a.getId(), next.getId());
		assertEquals(List.of(Map.of("id", a.getId(), "ip", a.getIp(), "port", a.getPort(), "descr", a.getDescr())), failed(result));
		assertEquals(1, pushes.get());
	}

	@Test
	void reportsTheAddressActuallyAttemptedIfItChangedAfterAuthorization() {
		onReadSource = () -> {
			Remote replacement = new Remote();
			replacement.setId(a.getId());
			replacement.setProtocol("http");
			replacement.setIp(a.getIp());
			replacement.setPort(b.getPort());
			replacement.setDescr("moved");
			db.insertOrUpdate(replacement);
		};
		JsonResult<?> result = sync(a.getId());
		Map<String, Object> node = failed(result).get(0);
		assertEquals(b.getPort(), node.get("port"));
		assertEquals("moved", node.get("descr"));
		assertTrue(result.getMsg().contains(a.getIp() + ":" + b.getPort()));
		assertEquals(0, pushes.get());
	}

	@Test
	void successFalseJsonCountsAsFailure() {
		status = 200;
		body = "{\"success\":false}";
		assertEquals(b.getId(), failed(sync(b.getId())).get(0).get("id"));
	}

	@Test
	void nonJsonCountsAsFailure() {
		status = 200;
		body = "ok";
		assertEquals(b.getId(), failed(sync(b.getId())).get(0).get("id"));
	}

	@Test
	void onlyBooleanTrueCountsAsSuccess() {
		status = 200;
		body = "{\"success\":\"true\"}";
		assertEquals(b.getId(), failed(sync(b.getId())).get(0).get("id"));
	}

	@Test
	void allSuccessKeepsSuccessTrue() {
		assertTrue(sync(a.getId()).isSuccess());
		assertEquals(1, pushes.get());
	}

	@Test
	void localTargetAlwaysSucceeds() {
		assertTrue(sync("local", "本地").isSuccess());
		assertEquals(2, localWrites);
	}

	@Test
	void aliasNotInMsg() {
		c.setDescr("<img src=x onerror=alert(1)>");
		db.insertOrUpdate(c);
		JsonResult<?> result = sync(c.getId());
		assertEquals(c.getDescr(), failed(result).get(0).get("descr"));
		assertFalse(result.getMsg().contains(c.getDescr()));
	}

	@Test
	void dirtyIpEscapedInMsg() {
		c.setIp("<b>x</b>");
		db.insertOrUpdate(c);
		JsonResult<?> result = sync(c.getId());
		assertFalse(result.isSuccess());
		assertTrue(result.getMsg().contains("&lt;b&gt;x&lt;/b&gt;"));
		assertFalse(result.getMsg().contains("<b>"));
	}

	@Test
	void sourceFetchFailureStillAsycFail() {
		JsonResult<?> result = controller.asyc(c.getId(), new String[] { "local" }, new String[] { "basic" });
		assertFalse(result.isSuccess());
		assertEquals(messages.get("remoteStr.asycFail"), result.getMsg());
		assertEquals(0, localWrites);
	}

	private String label(Remote node) {
		List<?> tree = (List<?>) controller.getCmdRemote().getObj();
		return tree.stream().map(Tree.class::cast).filter(t -> node.getId().equals(t.getValue()))
				.findFirst().orElseThrow().getName();
	}

	@Test
	void nodeLabelUsesI18n() {
		String english = label(a);
		assertTrue(english.contains(a.getIp()) && english.contains(a.getDescr()));
		assertFalse(english.contains("【") || english.contains("】"));
		lang = "zh_TW";
		assertEquals(messages.get("remoteStr.nodeLabel").replace("{0}", a.getIp()).replace("{1}", a.getDescr()), label(a));
		assertFalse(label(c).contains("null"));
	}

	@Test
	void nodeLabelWithBracesInAlias() {
		a.setDescr("{0}");
		db.insertOrUpdate(a);
		assertTrue(label(a).contains("{0}"));
	}
}
