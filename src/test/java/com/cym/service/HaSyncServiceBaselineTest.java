package com.cym.service;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.controller.adminPage.HaController;
import com.cym.model.Admin;
import com.cym.model.Basic;
import com.cym.model.Cert;
import com.cym.model.DenyAllow;
import com.cym.model.Http;
import com.cym.model.Param;
import com.cym.model.Password;
import com.cym.model.Remote;
import com.cym.model.Server;
import com.cym.model.Setting;
import com.cym.model.Stream;
import com.cym.model.UpstreamServer;
import com.cym.service.HaSyncService.PairState;
import com.cym.sqlhelper.bean.BaseModel;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

/** E-964：主機與備機的配對狀態。備機是另一個資料庫加上真的 HaController，經本機 HttpServer 呼叫；HaSyncServiceJudgeTest 共用這組環境 */
class HaSyncServiceBaselineTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final List<String> ALL = HaSyncService.CATEGORIES;
	/** 主機資料庫裡備機那個節點的 id */
	static final String BACKUP_ID = "backup-node";
	static final String OTHER = "11111111-2222-3333-4444-555555555555";
	/** 每一類拿一張表來改 */
	private static final Map<String, Class<? extends BaseModel>> TYPES = Map.of("basic", Basic.class, "http", Http.class, "server",
			Server.class, "password", Password.class, "upstream", UpstreamServer.class, "stream", Stream.class, "param", Param.class,
			"cert", Cert.class, "denyAllow", DenyAllow.class);

	record Call(String method, String uri, Map<String, String> form) {
	}

	/** 一台 nginxWebUI：自己的資料庫、設定與同步服務 */
	static final class Node {
		private final InMemorySqlHelper sql = new InMemorySqlHelper();
		final SettingService settings = new SettingService();
		final HaSyncService sync = new HaSyncService();

		Node() {
			settings.sqlHelper = sql;
			sync.sqlHelper = sql;
			sync.settingService = settings;
		}

		void add(String category, String id) {
			BaseModel row = ReflectUtil.newInstance(TYPES.get(category));
			row.setId(id);
			sql.insertOrUpdate(row);
		}

		/** 整張 setting 表；轉成字串，之後改了資料列也不會跟著變 */
		List<String> settingRows() {
			return sql.findAll(Setting.class).stream().map(row -> row.getKey() + "=" + row.getValue()).toList();
		}
	}

	final Node master = new Node();
	final Node backup = new Node();
	final Remote remote = new Remote();
	private final HaController backupController = new HaController();
	final List<Call> calls = new CopyOnWriteArrayList<>();
	volatile int replyStatus = 200;
	/** 不是 null 時直接回這個內容，不經過備機的 HaController */
	private volatile String replyBody;
	/** 送出前改備機的 obj */
	private volatile Consumer<ObjectNode> replyEdit = obj -> {
	};
	private HttpServer server;
	String masterId;

	@BeforeEach
	void setUp() throws IOException {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/", this::handle);
		server.start();

		Admin admin = new Admin();
		admin.setType(0);
		backup.sql.insertOrUpdate(admin);
		CreditService credits = new CreditService();
		credits.sqlHelper = backup.sql;
		AdminService admins = new AdminService();
		admins.sqlHelper = backup.sql;
		admins.creditService = credits;
		MessageUtils messages = TestMessages.load();
		messages.setSettingService(backup.settings);
		ReflectUtil.setFieldValue(backupController, "haSyncService", backup.sync);
		ReflectUtil.setFieldValue(backupController, "haPeerService", new HaPeerService());
		ReflectUtil.setFieldValue(backupController, "adminService", admins);
		ReflectUtil.setFieldValue(backupController, "m", messages);

		remote.setId(BACKUP_ID);
		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(server.getAddress().getPort());
		remote.setCreditKey(credits.make(admin.getId()));
		masterId = master.sync.ensureNodeId();
		for (String category : ALL) {
			master.add(category, "row1");
			backup.add(category, "row1");
		}
	}

	@AfterEach
	void tearDown() {
		server.stop(0);
	}

	@Test
	void pair_allSynced_same() {
		assertEquals(Set.copyOf(ALL), TYPES.keySet());
		sync(ALL);
		PairState state = pair();
		assertEquals(new PairState(true, "same", Map.of(), Map.of()), state);
		assertFalse(state.anyFailed());
		assertFalse(backup.sync.localChanged());
		assertEquals(1, calls.size(), "只問備機一次");

		// 各類分開同步，編號彼此不同也沒關係
		ALL.forEach(category -> sync(List.of(category)));
		assertBaseline("same", "分開同步");
	}

	@Test
	void pair_localChange_different() {
		sync(ALL);
		assertBaseline("same", "還沒改");
		for (String category : ALL) {
			master.add(category, "row2");
			assertBaseline("different", category);
			master.sql.deleteById("row2", TYPES.get(category));
			assertBaseline("same", category + " 改回來");
		}
		assertFalse(backup.sync.localChanged(), "只改了主機");
	}

	@Test
	void pair_peerChange_different() {
		sync(ALL);
		assertBaseline("same", "還沒改");
		for (String category : ALL) {
			backup.add(category, "row2");
			assertBaseline("different", category);
			assertTrue(backup.sync.localChanged(), category);
			backup.sql.deleteById("row2", TYPES.get(category));
			assertBaseline("same", category + " 改回來");
			assertFalse(backup.sync.localChanged(), category);
		}
	}

	@Test
	void pair_neverSynced_different() {
		assertEquals(new PairState(true, "different", Map.of(), Map.of()), pair());
		assertTrue(backup.sync.localChanged(), "沒有基準也算改過");

		sync(ALL.subList(0, 8));
		assertBaseline("different", "還有一類沒同步過");
		assertTrue(backup.sync.localChanged());
		sync(ALL.subList(8, 9));
		assertBaseline("same", "9 類都同步過");
		assertFalse(backup.sync.localChanged());

		// 只有一端有基準；看不懂的值等於沒有
		for (Node node : List.of(master, backup)) {
			String key = "ha.sync." + (node == master ? BACKUP_ID : "self") + ".cert";
			String saved = node.settings.get(key);
			node.settings.remove(key);
			assertBaseline("different", key);
			String fingerprint = saved.substring(saved.indexOf(':') + 1);
			for (String bad : List.of("", ":", fingerprint, ":" + fingerprint, "a.b:" + fingerprint, "s1:", "s1:" + fingerprint + "x")) {
				node.settings.set(key, bad);
				assertBaseline("different", key + "=" + bad);
				assertEquals(node == backup, backup.sync.localChanged(), key + "=" + bad);
			}
			node.settings.set(key, saved);
			assertBaseline("same", key + " 放回去");
		}

		// 備機回的內容不完整：不可以當成相符，也不可以丟例外
		for (Consumer<ArrayNode> edit : List.<Consumer<ArrayNode>>of(list -> list.remove(8), list -> list.add(list.get(0)),
				list -> list.set(3, list.nullNode()), list -> ((ObjectNode) list.get(3)).putNull("syncId"),
				list -> ((ObjectNode) list.get(3)).remove("changed"), list -> ((ObjectNode) list.get(3)).put("changed", "false"))) {
			replyEdit = obj -> edit.accept((ArrayNode) obj.get("categories"));
			assertEquals(new PairState(true, "different", Map.of(), Map.of()), pair());
		}
		replyEdit = obj -> {
		};
		assertBaseline("same", "完整的內容");
	}

	@Test
	void pair_idMismatch_different() {
		sync(ALL);
		assertBaseline("same", "還沒改");

		// 別的來源同步進備機：資料與指紋都沒變，只有編號不同
		backup.sync.commitSelf(OTHER, List.of("server"));
		assertFalse(backup.sync.localChanged());
		assertBaseline("different", "備機的編號不同");
		sync(List.of("server"));
		assertBaseline("same", "重新同步");

		master.sync.commitSource(BACKUP_ID, OTHER, master.sync.fingerprints(List.of("denyAllow")));
		assertBaseline("different", "主機的編號不同");
	}

	@Test
	void pair_resyncOneCategory_sameAgain() {
		sync(ALL);
		master.add("http", "row2");
		assertBaseline("different", "改了 http");

		backup.add("http", "row2");
		sync(List.of("http"));
		assertBaseline("same", "只重新同步 http");
	}

	@Test
	void pair_onlyMonitorStatus_same() {
		sync(ALL);
		for (Node node : List.of(master, backup)) {
			UpstreamServer row = node.sql.findById("row1", UpstreamServer.class);
			row.setMonitorStatus(0);
			node.sql.insertOrUpdate(row);
			assertBaseline("same", "monitorStatus 由各台自己更新");
			row.setWeight(5);
			node.sql.insertOrUpdate(row);
			assertBaseline("different", "同一列的其他欄位要算");
			row.setWeight(null);
			node.sql.insertOrUpdate(row);
			assertBaseline("same", "改回來");
		}
	}

	@Test
	void pair_peerDown_notReachable() throws IOException {
		sync(ALL);
		master.sync.markFailed(BACKUP_ID, List.of("cert"));
		PairState up = pair();
		assertEquals(new PairState(true, "same", Map.of("cert", "failed"), Map.of()), up);

		PairState down = new PairState(false, null, Map.of("cert", "failed"), null);
		// 內容仍是正確的回應，只有狀態碼不對
		replyStatus = 404;
		assertEquals(down, pair(), "舊版沒有這個端點");
		replyStatus = 200;
		for (String body : List.of("", "<html>login</html>", "[]", "{\"success\":true}", "{\"success\":true,\"obj\":{}}",
				"{\"success\":true,\"obj\":{\"categories\":{}}}", "{\"success\":false,\"obj\":{\"categories\":[]}}")) {
			replyBody = body;
			assertEquals(down, pair(), body);
		}
		replyBody = null;
		assertEquals(up, pair());
		// 看不到對方的待套用時不可以當成沒有
		for (Consumer<ObjectNode> edit : List.<Consumer<ObjectNode>>of(obj -> obj.remove("pending"), obj -> obj.putNull("pending"),
				obj -> obj.putArray("pending"))) {
			replyEdit = edit;
			assertEquals(down, pair());
		}
		replyEdit = obj -> {
		};
		assertEquals(up, pair());

		try (ServerSocket closed = new ServerSocket(0)) {
			remote.setPort(closed.getLocalPort());
		}
		PairState state = pair();
		assertEquals(down, state, "沒有服務在聽的埠");
		assertTrue(state.anyFailed(), "本機那端仍看得到");
		master.sync.markResynced(BACKUP_ID, List.of("cert"));
		assertFalse(pair().anyFailed());

		PairState deleted = master.sync.pairState(null);
		assertEquals(new PairState(false, null, Map.of(), null), deleted, "節點已刪除");
		assertFalse(deleted.anyFailed());
	}

	@Test
	void pair_baselineIgnoresPending() {
		sync(ALL);
		master.sync.markFailed(BACKUP_ID, List.of("server"));
		master.sync.markFailed(OTHER, List.of("param"));
		backup.sync.markFailed(masterId, List.of("cert", "http"));
		backup.sync.markResynced(masterId, List.of("http"));
		backup.sync.markFailed(OTHER, List.of("stream"));

		PairState state = pair();
		assertEquals(new PairState(true, "same", Map.of("server", "failed"), Map.of("http", "resynced", "cert", "failed")), state);

		// 等備機回應時本機才標記的失敗也要看得到
		replyEdit = obj -> master.sync.markFailed(BACKUP_ID, List.of("http"));
		assertEquals(Map.of("http", "failed", "server", "failed"), pair().localPending());

		// 順序照 CATEGORIES，不照備機回的順序
		replyEdit = obj -> obj.putObject("pending").put("cert", "resynced").put("basic", "failed");
		PairState edited = pair();
		assertEquals(Map.of("basic", "failed", "cert", "resynced"), edited.peerPending());
		assertEquals(List.of("basic", "cert"), new ArrayList<>(edited.peerPending().keySet()));

		// 有看不懂的類別或狀態時不可以略過，否則會把對方的失敗當成沒有
		for (Consumer<ObjectNode> edit : List.<Consumer<ObjectNode>>of(pending -> pending.put("http", "done"),
				pending -> pending.put("server", true), pending -> pending.putNull("cert"), pending -> pending.put("nope", "failed"))) {
			replyEdit = obj -> edit.accept(obj.putObject("pending").put("basic", "failed"));
			PairState unreadable = pair();
			assertFalse(unreadable.reachable());
			assertNull(unreadable.peerPending());
		}
	}

	@Test
	void pair_peerOnlyFailed_anyFailed() {
		sync(ALL);
		assertFalse(pair().anyFailed());

		backup.sync.markFailed(masterId, List.of("cert"));
		PairState state = pair();
		assertEquals(Map.of(), state.localPending());
		assertEquals(Map.of("cert", "failed"), state.peerPending());
		assertTrue(state.anyFailed());

		backup.sync.markResynced(masterId, List.of("cert"));
		PairState resynced = pair();
		assertEquals(Map.of("cert", "resynced"), resynced.peerPending());
		assertFalse(resynced.anyFailed(), "已重新同步不算失敗");
	}

	@Test
	void pair_sendsOwnNodeId() {
		sync(ALL);
		// 備機自己的識別不可以被拿來用
		backup.sync.ensureNodeId();
		List<String> before = master.settingRows();

		pair();
		assertEquals(List.of(new Call("POST", "/adminPage/remote/ha/syncState",
				Map.of("creditKey", remote.getCreditKey(), "sourceId", masterId))), calls);
		assertEquals(masterId, master.sync.nodeId());
		assertEquals(before, master.settingRows());
	}

	@Test
	void pair_noNodeId_differentWritesNothing() {
		Node empty = new Node();
		assertEquals(List.of(), empty.settingRows());
		assertEquals(new PairState(true, "different", Map.of(), Map.of()), empty.sync.pairState(remote));
		assertEquals(List.of(), empty.settingRows());
		assertEquals(List.of(), calls);

		// 識別是空白也一樣；本機的待套用照樣回
		empty.settings.set("ha.nodeId", " ");
		empty.sync.markFailed(BACKUP_ID, List.of("cert"));
		List<String> before = empty.settingRows();
		PairState state = empty.sync.pairState(remote);
		assertEquals(new PairState(true, "different", Map.of("cert", "failed"), Map.of()), state);
		assertTrue(state.anyFailed());
		assertEquals(before, empty.settingRows());
		assertEquals(List.of(), calls);

		// 有識別就會問備機：前面的 0 次不是因為連不到
		empty.sync.ensureNodeId();
		assertTrue(empty.sync.pairState(remote).reachable());
		assertEquals(1, calls.size());
	}

	private PairState pair() {
		return master.sync.pairState(remote);
	}

	private void assertBaseline(String expected, String reason) {
		PairState state = pair();
		assertTrue(state.reachable(), reason);
		assertEquals(expected, state.baseline(), reason);
	}

	/** 一次成功的同步在兩端留下的基準；資料本身由各測試準備 */
	void sync(List<String> categories) {
		String syncId = UUID.randomUUID().toString();
		backup.sync.commitSelf(syncId, categories);
		master.sync.commitSource(BACKUP_ID, syncId, master.sync.fingerprints(categories));
	}

	private void handle(HttpExchange exchange) throws IOException {
		try (exchange) {
			Map<String, String> form = form(new String(exchange.getRequestBody().readAllBytes(), UTF_8));
			calls.add(new Call(exchange.getRequestMethod(), exchange.getRequestURI().toString(), form));
			byte[] bytes = (replyBody != null ? replyBody : syncState(form)).getBytes(UTF_8);
			exchange.sendResponseHeaders(replyStatus, bytes.length);
			exchange.getResponseBody().write(bytes);
		}
	}

	/** 備機真的端點：creditKey 換成帳號，再照自己的資料庫回答 */
	private String syncState(Map<String, String> form) throws IOException {
		FakeContext context = new FakeContext("/adminPage/remote/ha/syncState").method("POST");
		form.forEach((name, value) -> context.param(name, value));
		ContextHolder.currentSet(context);
		try {
			backupController.syncState(form.get("sourceId"));
		} finally {
			ContextHolder.currentRemove();
		}
		ObjectNode json = (ObjectNode) JSON.readTree(context.outputText());
		replyEdit.accept((ObjectNode) json.get("obj"));
		return json.toString();
	}

	private static Map<String, String> form(String body) {
		Map<String, String> form = new HashMap<>();
		for (String pair : body.split("&")) {
			String[] parts = pair.split("=", 2);
			form.put(URLDecoder.decode(parts[0], UTF_8), parts.length < 2 ? "" : URLDecoder.decode(parts[1], UTF_8));
		}
		return form;
	}
}
