package com.cym.service;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Remote;
import com.cym.sqlhelper.bean.Update;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.testsupport.LogCapture;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

/** 主控端每 24 小時向節點換新 creditKey；資料庫用真的 SQLite，節點用本機 HttpServer。 */
class RemoteServiceRenewCreditTest {
	private static final long NOW = 1767225600000L;
	private static final long HOUR = 3600000L;
	private static final long DAY = 86400000L;
	private static final String RENEWED = "{\"success\":true,\"obj\":{\"creditKey\":\"k2\"}}";
	private static final String REJECTED = "{\"success\":false,\"msg\":\"invalid\"}";

	private record Call(String method, String uri, String body) {}

	/** 假節點：照設定回應，並記下每個請求 */
	private static class Node {
		final List<Call> calls = new CopyOnWriteArrayList<>();
		final ExecutorService pool = Executors.newCachedThreadPool();
		final HttpServer server;
		volatile int status = 200;
		volatile String reply = RENEWED;
		volatile String location;
		volatile long delayMillis;
		volatile Runnable beforeReply = () -> {};

		Node() throws IOException {
			server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
			server.setExecutor(pool);
			server.createContext("/", exchange -> {
				try (exchange) {
					calls.add(new Call(exchange.getRequestMethod(), exchange.getRequestURI().toString(),
							new String(exchange.getRequestBody().readAllBytes(), UTF_8)));
					beforeReply.run();
					Thread.sleep(delayMillis);
					if (location != null) exchange.getResponseHeaders().set("Location", location);
					byte[] bytes = reply.getBytes(UTF_8);
					exchange.sendResponseHeaders(status, bytes.length);
					exchange.getResponseBody().write(bytes);
				} catch (InterruptedException e) {
					Thread.currentThread().interrupt();
				}
			});
			server.start();
		}

		int port() {
			return server.getAddress().getPort();
		}

		void answer(int status, String reply) {
			this.status = status;
			this.reply = reply;
		}

		void stop() {
			server.stop(0);
			pool.shutdownNow();
		}
	}

	private final List<Node> nodes = new ArrayList<>();
	private final RemoteService service = new RemoteService();
	private WafDatabaseFixture db;
	private Node node;

	@BeforeEach
	void setUp() throws Exception {
		db = WafDatabaseFixture.open();
		db.tableUtils.initTable(Remote.class);
		ReflectUtil.setFieldValue(service, "sqlHelper", db.sqlHelper);
		node = node();
	}

	@AfterEach
	void tearDown() {
		nodes.forEach(Node::stop);
		db.close();
	}

	private Node node() throws IOException {
		Node created = new Node();
		nodes.add(created);
		return created;
	}

	private String save(int port, String key, Long renewTime) {
		Remote remote = new Remote();
		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(port);
		remote.setCreditKey(key);
		remote.setCreditRenewTime(renewTime);
		remote.setDescr("before");
		return db.sqlHelper.insertOrUpdate(remote);
	}

	private void assertRow(String id, String key, Long renewTime) {
		Remote remote = db.sqlHelper.findById(id, Remote.class);
		assertEquals(key, remote.getCreditKey());
		assertEquals(renewTime, remote.getCreditRenewTime());
	}

	@Test
	void successStoresNewKeyAndTime() {
		String id = save(node.port(), "k1", null);

		service.renewCreditKeys(NOW);

		assertRow(id, "k2", NOW);
		assertEquals(List.of(new Call("POST", "/adminPage/login/renewCredit", "creditKey=k1")), node.calls);
	}

	@Test
	void notFoundKeepsKeyAndWaitsADay() {
		node.answer(404, "not found");
		String id = save(node.port(), "k1", null);

		service.renewCreditKeys(NOW);
		assertRow(id, "k1", NOW);
		assertEquals(1, node.calls.size());

		service.renewCreditKeys(NOW + HOUR);
		assertEquals(1, node.calls.size());
		service.renewCreditKeys(NOW + DAY);
		assertEquals(2, node.calls.size());
	}

	@Test
	void rejectedKeepsKeyAndWaitsADay() {
		node.answer(200, REJECTED);
		String id = save(node.port(), "k1", null);

		service.renewCreditKeys(NOW);
		assertRow(id, "k1", NOW);

		service.renewCreditKeys(NOW + HOUR);
		assertEquals(1, node.calls.size());
	}

	@Test
	void otherFailuresChangeNothing() {
		String id = save(node.port(), "k1", NOW - DAY);
		try (LogCapture log = LogCapture.attach(RemoteService.class)) {
			node.answer(500, RENEWED);
			service.renewCreditKeys(NOW);
			assertRow(id, "k1", NOW - DAY);

			// 不是 JSON 物件的內容；「<」開頭的不可被當成 XML 解析出 success
			String[] bodies = { "", "k2", "[]", "{\"success\":true,\"obj\":{\"creditKey\":\"k2\"}",
					"<success>true</success><obj><creditKey>k2</creditKey></obj>" };
			for (String body : bodies) {
				node.answer(200, body);
				service.renewCreditKeys(NOW);
				assertRow(id, "k1", NOW - DAY);
			}

			node.answer(200, RENEWED);
			node.delayMillis = 5000;
			long start = System.nanoTime();
			service.renewCreditKeys(NOW);
			long elapsed = (System.nanoTime() - start) / 1_000_000;
			assertTrue(elapsed >= 2900 && elapsed < 4500, "elapsed " + elapsed);
			assertRow(id, "k1", NOW - DAY);

			// 每次失敗一行：有 IP 與 port，沒有 key
			assertEquals(bodies.length + 2, log.messages().size());
			for (String message : log.messages()) {
				assertTrue(message.contains("127.0.0.1:" + node.port()), message);
				assertFalse(message.contains("k1") || message.contains("k2"), message);
			}
		}
		assertEquals(7, node.calls.size());
	}

	@Test
	void redirectIsNotFollowed() throws Exception {
		Node target = node();
		node.answer(302, "");
		node.location = "http://127.0.0.1:" + target.port() + "/adminPage/login/renewCredit";
		String id = save(node.port(), "k1", null);

		service.renewCreditKeys(NOW);

		assertRow(id, "k1", null);
		assertEquals(1, node.calls.size());
		assertEquals(0, target.calls.size());
	}

	@Test
	void successWithoutKeyChangesNothing() {
		String id = save(node.port(), "k1", null);
		String[] bodies = { "{\"success\":true}", "{\"success\":true,\"obj\":null}", "{\"success\":true,\"obj\":\"k2\"}",
				"{\"success\":true,\"obj\":{}}", "{\"success\":true,\"obj\":{\"creditKey\":null}}",
				"{\"success\":true,\"obj\":{\"creditKey\":\"\"}}", "{\"success\":true,\"obj\":{\"creditKey\":123}}",
				"{\"success\":true,\"obj\":{\"creditKey\":{\"a\":1}}}", "{\"obj\":{\"creditKey\":\"k2\"}}" };
		for (String body : bodies) {
			node.answer(200, body);
			service.renewCreditKeys(NOW);
			assertRow(id, "k1", null);
		}
		assertEquals(bodies.length, node.calls.size());
	}

	@Test
	void intervalBoundary() {
		String id = save(node.port(), "k1", NOW - DAY + 60000);
		service.renewCreditKeys(NOW);
		assertEquals(0, node.calls.size());
		assertRow(id, "k1", NOW - DAY + 60000);

		service.renewCreditKeys(NOW + 59999);
		assertEquals(0, node.calls.size());
		service.renewCreditKeys(NOW + 60000);
		assertEquals(1, node.calls.size());
		assertRow(id, "k2", NOW + 60000);
	}

	@Test
	void futureRenewTimeStillRenews() {
		String id = save(node.port(), "k1", NOW + 1);

		service.renewCreditKeys(NOW);

		assertRow(id, "k2", NOW);
	}

	@Test
	void emptyKeySkipped() {
		String empty = save(node.port(), "", null);
		String missing = save(node.port(), null, null);

		service.renewCreditKeys(NOW);

		assertEquals(0, node.calls.size());
		assertNull(db.sqlHelper.findById(empty, Remote.class).getCreditRenewTime());
		assertNull(db.sqlHelper.findById(missing, Remote.class).getCreditRenewTime());
	}

	@Test
	void nodeWithNullTypeRenews() {
		String id = save(node.port(), "k1", null);
		assertNull(db.sqlHelper.findById(id, Remote.class).getType());

		service.renewCreditKeys(NOW);

		assertRow(id, "k2", NOW);
	}

	@Test
	void oneNodeFailureDoesNotStopOthers() throws Exception {
		Node closed = node();
		int closedPort = closed.port();
		closed.stop();
		// 兩種順序都要驗：findAll 不保證先後
		String before = save(closedPort, "k0", null);
		String id = save(node.port(), "k1", null);
		String after = save(closedPort, "k0", null);

		service.renewCreditKeys(NOW);

		assertRow(id, "k2", NOW);
		assertRow(before, "k0", null);
		assertRow(after, "k0", null);
	}

	@Test
	void concurrentEditKeepsDescr() {
		String id = save(node.port(), "k1", null);
		node.beforeReply = () -> db.sqlHelper.updateMulti(new ConditionAndWrapper().eq("id", id),
				new Update().set("descr", "edited"), Remote.class);

		service.renewCreditKeys(NOW);

		assertRow(id, "k2", NOW);
		assertEquals("edited", db.sqlHelper.findById(id, Remote.class).getDescr());
	}

	/** 換新途中管理者重新授權：剛存進去的 key 不可被舊 key 的換新結果蓋掉 */
	@Test
	void reauthorizedDuringRenewKeepsItsKey() {
		String id = save(node.port(), "k1", null);
		node.beforeReply = () -> db.sqlHelper.updateMulti(new ConditionAndWrapper().eq("id", id),
				new Update().set("creditKey", "k3"), Remote.class);

		service.renewCreditKeys(NOW);
		assertRow(id, "k3", null);

		node.answer(404, "");
		node.beforeReply = () -> db.sqlHelper.updateMulti(new ConditionAndWrapper().eq("id", id),
				new Update().set("creditKey", "k4"), Remote.class);
		service.renewCreditKeys(NOW);
		assertRow(id, "k4", null);
	}

	/** GroupService.delete 以讀到的舊資料整列寫回，下一個小時以舊 key 拿回同一把新 key */
	@Test
	void staleWriteBackRecovers() {
		String id = save(node.port(), "k1", NOW - DAY);
		Remote stale = db.sqlHelper.findById(id, Remote.class);
		service.renewCreditKeys(NOW);
		assertRow(id, "k2", NOW);

		db.sqlHelper.updateAllColumnById(stale);
		assertRow(id, "k1", NOW - DAY);

		service.renewCreditKeys(NOW + HOUR);
		assertRow(id, "k2", NOW + HOUR);
		assertEquals(List.of("creditKey=k1", "creditKey=k1"), node.calls.stream().map(Call::body).toList());
	}
}
