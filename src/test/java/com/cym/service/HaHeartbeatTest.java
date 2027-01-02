package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.ext.HaConfig;
import com.cym.ext.HaHost;
import com.cym.model.Remote;
import com.cym.testsupport.InMemorySqlHelper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;

/** 主機量備機的心跳與兩台狀態（E-1018），值的寫法照 E-1003 的契約補充；接到 status 與排程的部分另外測 */
class HaHeartbeatTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String VERSION = "/adminPage/remote/version";
	private static final String HOST = "/adminPage/remote/ha/host";
	private static final String SELF_IP = "192.0.2.10";
	private static final String PEER_IP = "192.0.2.11";
	private static final long START = Instant.parse("2027-01-02T05:00:00Z").toEpochMilli();

	private HaConfig config = config("master", "peer-1");
	private HaHost localHost;
	private String localState = "MASTER";
	private boolean localNginx = true;

	/** 過了多久；牆上時間與計時用的時鐘一起走 */
	private long elapsedMs;
	private double requestMs = 2.44;
	private String versionReply = "{\"version\":\"1.0.0\",\"nginx\":1}";
	private String hostReply = hostReply("true", "true", "\"BACKUP\"");
	private final List<String> calls = new CopyOnWriteArrayList<>();

	private static final String PAIR_KEY = "test-pair-key";
	/** 配對設定；預設是有專用授權的配對，拿掉 ha.pairKey 就是升級前用節點啟用的 */
	private SettingService settings;
	private HaHeartbeat heartbeat;

	@BeforeEach
	void setUp() {
		heartbeat = wire(new HaHeartbeat() {
			@Override
			JsonNode call(Remote peer, String path) {
				return reply(path);
			}
		});
	}

	private HaHeartbeat wire(HaHeartbeat created) {
		localHost = new HaHost(START, List.of());
		created.haService = new HaService() {
			@Override
			public HaConfig load() {
				return config;
			}

			@Override
			public HaHost readHost() {
				return localHost;
			}

			@Override
			public String readState() {
				return localState;
			}
		};
		InMemorySqlHelper sql = new InMemorySqlHelper();
		Remote node = remote(80);
		node.setId("peer-1");
		sql.insertOrUpdate(node);
		settings = new SettingService();
		settings.sqlHelper = sql;
		created.haPeerService = new HaPeerService();
		created.haPeerService.sqlHelper = sql;
		created.haPeerService.settingService = settings;
		settings.set("ha.peerId", "peer-1");
		settings.set("ha.peerIp", "127.0.0.1");
		settings.set("ha.peerProtocol", "http");
		settings.set("ha.peerPort", "80");
		settings.set("ha.pairKey", PAIR_KEY);
		created.nginxRunning = () -> localNginx;
		created.clock = () -> START + elapsedMs;
		created.nanos = () -> TimeUnit.MILLISECONDS.toNanos(elapsedMs) + extraNanos;
		return created;
	}

	private long extraNanos;

	private JsonNode reply(String path) {
		calls.add(path);
		if (VERSION.equals(path)) {
			extraNanos += (long) (requestMs * 1_000_000);
		}
		String body = VERSION.equals(path) ? versionReply : hostReply;
		try {
			return body == null ? null : JSON.readTree(body);
		} catch (Exception e) {
			throw new IllegalStateException(e);
		}
	}

	private static Remote remote(int port) {
		Remote remote = new Remote();
		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(port);
		remote.setCreditKey("test-credit-key");
		return remote;
	}

	private static HaConfig config(String role, String peerId) {
		return new HaConfig(role, "192.0.2.20", peerId, PEER_IP, SELF_IP, "eth0", 24, 7, "abcd1234");
	}

	private static String hostReply(String exists, String fresh, String state) {
		return "{\"success\":true,\"obj\":{\"hostExists\":" + exists + ",\"hostFresh\":" + fresh
				+ ",\"interfaces\":[{\"name\":\"eth0\",\"address\":\"192.0.2.11\",\"prefix\":24}],\"enabled\":true,\"role\":\"backup\","
				+ "\"state\":" + state + ",\"version\":\"1.0.0\"}}";
	}

	/** 每 5 秒一輪；host.json 一直有更新 */
	private void nextRound() {
		elapsedMs += 5_000;
		if (localHost != null) {
			localHost = new HaHost(START + elapsedMs, List.of());
		}
		heartbeat.run();
	}

	private void disconnect() {
		versionReply = null;
		hostReply = null;
	}

	@SuppressWarnings("unchecked")
	private static Map<String, Object> beat(Map<String, Object> status) {
		return (Map<String, Object>) status.get("heartbeat");
	}

	@SuppressWarnings("unchecked")
	private static List<Map<String, Object>> nodes(Map<String, Object> status) {
		return (List<Map<String, Object>>) status.get("nodes");
	}

	/** 現在的心跳裡的一個欄位；沒有心跳就是失敗 */
	private Object beatNow(String field) {
		Map<String, Object> beat = beat(heartbeat.status());
		assertNotNull(beat, "沒有心跳");
		return beat.get(field);
	}

	private Map<String, Object> peerNode() {
		List<Map<String, Object>> nodes = nodes(heartbeat.status());
		assertEquals(2, nodes.size(), "要有兩台");
		return nodes.get(1);
	}

	/** Map.of 不收 null */
	private static Map<String, Object> map(Object... pairs) {
		Map<String, Object> map = new LinkedHashMap<>();
		for (int i = 0; i < pairs.length; i += 2) {
			map.put((String) pairs[i], pairs[i + 1]);
		}
		return map;
	}

	@Test
	void successReportsConnectedWithMsAndBothNodes() {
		heartbeat.run();
		Map<String, Object> status = heartbeat.status();

		assertEquals(map("connected", true, "ms", 2.4, "downSeconds", 0L), beat(status));
		assertEquals(List.of(
				map("ip", SELF_IP, "local", true, "reachable", true, "nginx", true, "keepalived", true, "vipHere", true, "updatedAt",
						"2027-01-02T05:00:00Z"),
				map("ip", PEER_IP, "local", false, "reachable", true, "nginx", true, "keepalived", true, "vipHere", false, "updatedAt",
						"2027-01-02T05:00:00Z")),
				nodes(status));
		assertEquals("primary", status.get("vipAt"));
		assertEquals(List.of(VERSION, HOST), calls);
	}

	@Test
	void disconnectsOnTheSecondFailureAndCountsFromTheLastSuccess() {
		heartbeat.run();
		Map<String, Object> before = heartbeat.status();

		disconnect();
		localNginx = false;
		nextRound();
		assertEquals(before, heartbeat.status(), "第一次失敗要保留上一次的結果");

		nextRound();
		Map<String, Object> status = heartbeat.status();
		assertEquals(map("connected", false, "ms", null, "downSeconds", 10L), beat(status));
		assertEquals(map("ip", PEER_IP, "reachable", false, "updatedAt", "2027-01-02T05:00:00Z"), nodes(status).get(1));
		assertEquals(false, nodes(status).get(0).get("nginx"));
		assertEquals("2027-01-02T05:00:10Z", nodes(status).get(0).get("updatedAt"));

		// 兩輪之間讀到的秒數也要往前走
		elapsedMs += 3_000;
		assertEquals(13L, beatNow("downSeconds"));
	}

	@Test
	void recoversOnTheFirstSuccess() {
		heartbeat.run();
		String version = versionReply;
		String host = hostReply;
		disconnect();
		nextRound();
		nextRound();
		assertEquals(false, beatNow("connected"));

		versionReply = version;
		hostReply = host;
		requestMs = 11.96;
		nextRound();
		assertEquals(map("connected", true, "ms", 12.0, "downSeconds", 0L), beat(heartbeat.status()));
		assertEquals(true, peerNode().get("reachable"));
		assertEquals("2027-01-02T05:00:15Z", peerNode().get("updatedAt"));

		// 失敗次數要重新算
		disconnect();
		nextRound();
		assertEquals(true, beatNow("connected"));
	}

	@Test
	void neverMeasuredShowsOnlyTheLocalNodeUntilTheSecondFailure() {
		Map<String, Object> first = heartbeat.status();
		assertEquals(1, nodes(first).size());
		assertEquals(SELF_IP, nodes(first).get(0).get("ip"));
		assertNull(beat(first));
		assertEquals("primary", first.get("vipAt"));

		disconnect();
		nextRound();
		assertEquals(1, nodes(heartbeat.status()).size());
		assertNull(beat(heartbeat.status()));

		nextRound();
		assertEquals(map("connected", false, "ms", null, "downSeconds", 5L), beat(heartbeat.status()));
		assertEquals(map("ip", PEER_IP, "reachable", false, "updatedAt", null), peerNode());
	}

	@Test
	void nothingWhenNotAnEnabledPrimary() {
		heartbeat.run();
		calls.clear();

		for (HaConfig other : Arrays.asList(null, config("backup", ""))) {
			config = other;
			// 停用之後、下一輪之前就不可以再給舊的
			assertEquals(map("vipAt", "unknown", "heartbeat", null, "nodes", List.of()), heartbeat.status());
			nextRound();
			assertEquals(map("vipAt", "unknown", "heartbeat", null, "nodes", List.of()), heartbeat.status());
		}
		assertEquals(List.of(), calls);
	}

	@Test
	void aNewPairDoesNotInheritTheOldResult() {
		heartbeat.run();
		disconnect();
		nextRound();

		config = config("master", "peer-2");
		assertNull(beat(heartbeat.status()));
		assertEquals(1, nodes(heartbeat.status()).size());
		// 前一組已經失敗一次，不可以算進來
		nextRound();
		assertNull(beat(heartbeat.status()));
	}

	private Object vipAt(String local, String peer) {
		localState = local;
		hostReply = hostReply("true", "true", peer);
		nextRound();
		return heartbeat.status().get("vipAt");
	}

	@Test
	void vipAtFollowsWhoReportsHoldingIt() {
		assertEquals("primary", vipAt("MASTER", "\"BACKUP\""));
		assertEquals("standby", vipAt("BACKUP", "\"MASTER\""));
		assertEquals("unknown", vipAt("BACKUP", "\"BACKUP\""));

		assertEquals("unknown", vipAt("MASTER", "\"MASTER\""));
		assertEquals(true, nodes(heartbeat.status()).get(0).get("vipHere"));
		assertEquals(true, nodes(heartbeat.status()).get(1).get("vipHere"));

		// 只有一台說自己持有，另一台是未知
		assertEquals("standby", vipAt(null, "\"MASTER\""));
		assertEquals("primary", vipAt("MASTER", "null"));
		assertEquals("unknown", vipAt("BACKUP", "null"));
		assertEquals("unknown", vipAt(null, "null"));

		// 連不到對方：自己持有才說得準
		localState = "BACKUP";
		disconnect();
		nextRound();
		nextRound();
		assertEquals("unknown", heartbeat.status().get("vipAt"));
		localState = "MASTER";
		nextRound();
		assertEquals("primary", heartbeat.status().get("vipAt"));
	}

	private static Object[] services(Map<String, Object> node) {
		return new Object[] { node.get("keepalived"), node.get("vipHere") };
	}

	private static void assertServices(Boolean keepalived, Boolean vipHere, Map<String, Object> node) {
		assertArrayEquals(new Object[] { keepalived, vipHere }, services(node), node.toString());
	}

	private Map<String, Object> localNode() {
		List<Map<String, Object>> nodes = nodes(heartbeat.status());
		assertFalse(nodes.isEmpty(), "沒有這一台");
		return nodes.get(0);
	}

	/** host.json 過期、不存在或壞掉時，就算最後的狀態是 MASTER 也不知道 VIP 還在不在 */
	@Test
	void staleHostMeansStoppedAndUnknownVip() {
		for (String exists : List.of("true", "false")) {
			for (String state : List.of("\"MASTER\"", "\"BACKUP\"", "\"FAULT\"", "null")) {
				hostReply = hostReply(exists, "false", state);
				nextRound();
				assertServices(false, null, peerNode());
				assertEquals("primary", heartbeat.status().get("vipAt"));
			}
		}

		hostReply = hostReply("true", "true", "\"BACKUP\"");
		for (String state : Arrays.asList("MASTER", "BACKUP", "FAULT", null)) {
			localState = state;
			// readHost 對不存在與壞掉的檔案都回 null
			localHost = null;
			nextRound();
			assertServices(false, null, localNode());
			assertEquals("unknown", heartbeat.status().get("vipAt"));

			localHost = new HaHost(START + elapsedMs, List.of());
			elapsedMs += 60_000;
			heartbeat.run();
			assertServices(false, null, localNode());
			assertEquals("unknown", heartbeat.status().get("vipAt"));
		}
	}

	/** 升級前用節點啟用的配對：備機這時只放行 version，問 host 會被拒絕；換好授權的下一輪才問 */
	@Test
	void anOldPairIsOnlyAskedForItsVersionUntilItHasAKey() {
		settings.remove("ha.pairKey");
		for (int round = 1; round <= 2; round++) {
			nextRound();
			assertEquals(Collections.nCopies(round, VERSION), calls);
			assertEquals(map("connected", true, "ms", 2.4, "downSeconds", 0L), beat(heartbeat.status()));
			assertEquals(true, peerNode().get("nginx"));
			assertServices(null, null, peerNode());
			assertEquals("primary", heartbeat.status().get("vipAt"));
		}

		calls.clear();
		settings.set("ha.pairKey", PAIR_KEY);
		nextRound();
		assertEquals(List.of(VERSION, HOST), calls);
		assertServices(true, false, peerNode());
	}

	@Test
	void freshHostFollowsTheReportedState() {
		for (String state : List.of("BACKUP", "FAULT")) {
			localState = state;
			hostReply = hostReply("true", "true", "\"" + state + "\"");
			nextRound();
			assertServices(true, false, localNode());
			assertServices(true, false, peerNode());
		}

		localState = null;
		hostReply = hostReply("true", "true", "null");
		nextRound();
		assertServices(true, null, localNode());
		assertServices(true, null, peerNode());

		hostReply = hostReply("true", "true", "\"OTHER\"");
		nextRound();
		assertServices(true, null, peerNode());

		localState = "MASTER";
		hostReply = hostReply("true", "true", "\"MASTER\"");
		nextRound();
		assertServices(true, true, localNode());
		assertServices(true, true, peerNode());

		// 備機已經解除：服務還在，但和這一組無關
		hostReply = hostReply.replace("\"enabled\":true", "\"enabled\":false");
		nextRound();
		assertServices(true, null, peerNode());
	}

	@Test
	void nginxComesFromTheVersionReply() {
		versionReply = "{\"version\":\"1.0.0\",\"nginx\":0}";
		nextRound();
		assertEquals(false, peerNode().get("nginx"));

		versionReply = "{\"version\":\"1.0.0\"}";
		nextRound();
		assertNull(peerNode().get("nginx"));
	}

	/** 心跳只看 version：host 問不到時仍是連線，而且不沿用上一輪的服務狀態 */
	@Test
	void failedHostQueryIsStillAHeartbeat() {
		localState = "BACKUP";
		hostReply = hostReply("true", "true", "\"MASTER\"");
		heartbeat.run();
		assertEquals("standby", heartbeat.status().get("vipAt"));

		// 先失敗一次，下面 version 成功要把它清掉
		String version = versionReply;
		disconnect();
		nextRound();

		versionReply = version;
		for (String reply : Arrays.asList(null, "{\"success\":false,\"obj\":{\"hostFresh\":true,\"enabled\":true,\"state\":\"MASTER\"}}",
				"{\"success\":true}", "[]")) {
			hostReply = reply;
			nextRound();
			assertEquals(map("connected", true, "ms", 2.4, "downSeconds", 0L), beat(heartbeat.status()));
			assertEquals(map("ip", PEER_IP, "local", false, "reachable", true, "nginx", true, "keepalived", null, "vipHere", null,
					"updatedAt", Instant.ofEpochMilli(START + elapsedMs).toString()), peerNode());
			assertEquals("unknown", heartbeat.status().get("vipAt"));
		}

		// host 失敗不算在連續失敗裡，接著 version 失敗是第一次
		disconnect();
		nextRound();
		assertEquals(true, beatNow("connected"));
		nextRound();
		assertEquals(map("connected", false, "ms", null, "downSeconds", 10L), beat(heartbeat.status()));
	}

	/** host 很慢時，updatedAt 是 version 成功的時間 */
	@Test
	void updatedAtIsWhenTheVersionSucceeded() {
		heartbeat = wire(new HaHeartbeat() {
			@Override
			JsonNode call(Remote peer, String path) {
				JsonNode reply = reply(path);
				if (HOST.equals(path)) {
					elapsedMs += 2_000;
				}
				return reply;
			}
		});
		heartbeat.run();
		assertEquals("2027-01-02T05:00:00Z", peerNode().get("updatedAt"));
	}

	/** 回的不是 nginxWebUI 的版本（登入頁、別的服務）不算連得到 */
	@Test
	void unexpectedVersionReplyIsAFailure() {
		heartbeat.run();
		for (String reply : List.of("{}", "[]", "\"1.0.0\"", "{\"version\":1}")) {
			versionReply = reply;
			nextRound();
		}
		assertEquals(false, beatNow("connected"));
	}

	/** nodes 給所有登入的人看，不可以帶網卡清單或授權 */
	@Test
	void nodesNeverCarryInterfacesOrKeys() {
		heartbeat.run();
		String text = heartbeat.status().toString();
		assertFalse(text.contains("interfaces"));
		for (String secret : List.of("test-credit-key", PAIR_KEY, "abcd1234")) {
			assertFalse(text.contains(secret));
		}
	}

	@Test
	void aStuckRoundDoesNotPileUp() throws Exception {
		CountDownLatch entered = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		heartbeat = wire(new HaHeartbeat() {
			@Override
			JsonNode call(Remote peer, String path) {
				entered.countDown();
				try {
					release.await(20, TimeUnit.SECONDS);
				} catch (InterruptedException e) {
					Thread.currentThread().interrupt();
				}
				return reply(path);
			}
		});
		ExecutorService pool = Executors.newFixedThreadPool(2);
		try {
			var stuck = pool.submit(heartbeat::run);
			assertTrue(entered.await(10, TimeUnit.SECONDS));
			for (int i = 0; i < 5; i++) {
				var skipped = pool.submit(heartbeat::run);
				assertDoesNotThrow(() -> skipped.get(5, TimeUnit.SECONDS), "上一輪還沒做完，這一輪要馬上略過");
			}
			// 量測卡住時仍讀得到狀態
			assertNull(beat(heartbeat.status()));
			assertEquals(List.of(), calls);

			release.countDown();
			stuck.get(10, TimeUnit.SECONDS);
			assertEquals(List.of(VERSION, HOST), calls);
			heartbeat.run();
			assertEquals(4, calls.size());
		} finally {
			release.countDown();
			pool.shutdownNow();
		}
	}

	@Test
	void aFailingRoundDoesNotBlockTheNextOne() {
		List<String> thrown = new ArrayList<>();
		localNginx = true;
		heartbeat.nginxRunning = () -> {
			if (thrown.isEmpty()) {
				thrown.add("once");
				throw new IllegalStateException("ps failed");
			}
			return true;
		};
		try {
			heartbeat.run();
		} catch (IllegalStateException expected) {
			thrown.add("propagated");
		}
		assertEquals(List.of("once", "propagated"), thrown);
		heartbeat.run();
		assertEquals(true, beatNow("connected"));
	}

	/** 真的 HTTP：帶上授權送到兩個端點，重新導向與錯誤狀態不算成功，對方不回應時在逾時內結束 */
	@Test
	void callsThePeerOverHttp() throws Exception {
		HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		CountDownLatch done = new CountDownLatch(1);
		List<String> requests = new CopyOnWriteArrayList<>();
		ExecutorService pool = Executors.newCachedThreadPool();
		server.setExecutor(pool);
		server.createContext("/", exchange -> {
			String path = exchange.getRequestURI().getPath();
			String form = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
			requests.add(exchange.getRequestMethod() + " " + path + " " + form.contains("creditKey=test-credit-key"));
			if ("/hang".equals(path)) {
				try {
					done.await(20, TimeUnit.SECONDS);
				} catch (InterruptedException e) {
					Thread.currentThread().interrupt();
				}
			}
			byte[] body = "{\"version\":\"1.0.0\"}".getBytes(StandardCharsets.UTF_8);
			if ("/redirect".equals(path)) {
				exchange.getResponseHeaders().set("Location", VERSION);
			}
			exchange.sendResponseHeaders("/redirect".equals(path) ? 302 : "/error".equals(path) ? 500 : 200, body.length);
			exchange.getResponseBody().write(body);
			exchange.close();
		});
		server.start();
		try {
			HaHeartbeat real = new HaHeartbeat();
			Remote peer = remote(server.getAddress().getPort());
			assertEquals("1.0.0", real.call(peer, VERSION).path("version").textValue());
			assertEquals(List.of("POST " + VERSION + " true"), requests);
			assertNull(real.call(peer, "/redirect"));
			assertNull(real.call(peer, "/error"));

			long started = System.nanoTime();
			assertNull(real.call(peer, "/hang"));
			long tookMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
			// 每 5 秒一輪，一個請求最多等 2 秒；下限確認真的等到逾時，不是一開始就連不上
			assertTrue(tookMs >= 1_500 && tookMs < 4_000, tookMs + " ms");
			assertNull(real.call(null, VERSION));
		} finally {
			done.countDown();
			server.stop(0);
			pool.shutdownNow();
		}
	}
}
