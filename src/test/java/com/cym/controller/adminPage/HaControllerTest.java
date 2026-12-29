package com.cym.controller.adminPage;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import java.util.stream.Collectors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.ext.HaConfig;
import com.cym.ext.HaHost;
import com.cym.model.Admin;
import com.cym.model.Basic;
import com.cym.model.Remote;
import com.cym.model.Setting;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.HaService;
import com.cym.service.HaSyncService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

/** E-957：主備狀態與主機資訊端點。備機用本機 HttpServer 代替，斷言看實際送出的 JSON */
class HaControllerTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String VIP = "192.0.2.100";
	private static final String SELF_IP = "192.0.2.12";
	private static final String PEER_IP = "192.0.2.13";
	private static final String AUTH_PASS = "Ha957Xyz";
	private static final int ROUTER_ID = 251;
	private static final String SOURCE_A = "99999999-8888-7777-6666-555555555555";
	private static final String SOURCE_C = "11111111-2222-3333-4444-555555555555";
	private static final String INTERFACES = "[{\"name\":\"eth0\",\"address\":\"192.0.2.11\",\"prefix\":25},"
			+ "{\"name\":\"eth1\",\"address\":\"" + SELF_IP + "\",\"prefix\":24}]";
	/** 多帶 authPass、routerId：對方就算回了也不可轉出去 */
	private static final String PEER_OK = "{\"success\":true,\"status\":\"200\",\"obj\":{\"hostExists\":true,\"hostFresh\":true,"
			+ "\"interfaces\":[{\"name\":\"ens3\",\"address\":\"" + PEER_IP + "\",\"prefix\":24}],\"enabled\":true,"
			+ "\"role\":\"backup\",\"state\":\"BACKUP\",\"vipHere\":false,\"version\":\"9.9.8\","
			+ "\"authPass\":\"Peer957X\",\"routerId\":252}}";

	private static final String SYNC_STATE = "/adminPage/remote/ha/syncState";
	private static final List<String> CONFIG_FIELDS = List.of("configSame", "certPushPending", "applyPending", "changed",
			"localChanged");

	private record Call(String method, String uri, String body) {
	}

	@TempDir
	Path home;

	private final List<Call> calls = new CopyOnWriteArrayList<>();
	private volatile int replyStatus = 200;
	private volatile String replyBody = PEER_OK;
	/** 備機的 syncState 回的內容，其他端點用 replyBody */
	private volatile String syncReply = "";
	/** 開著時備機要等 4 秒才回，超過 3 秒的逾時；tearDown 會提早放開 */
	private volatile boolean slowReply;
	private final CountDownLatch release = new CountDownLatch(1);
	/** 預設的 HttpServer 只有一條執行緒，慢的那次會擋住後面的請求 */
	private final ExecutorService executor = Executors.newCachedThreadPool();
	private HttpServer server;

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final SettingService settings = new SettingService();
	private final CreditService credits = new CreditService();
	private final MessageUtils messages = TestMessages.load();
	private final Remote remote = new Remote();
	private final Admin superAdmin = new Admin();
	private final Admin limitedAdmin = new Admin();
	private final HaController controller = new HaController();
	private int hostReads;
	private final HaService service = new HaService() {
		@Override
		public HaHost readHost() {
			hostReads++;
			return super.readHost();
		}
	};
	private int syncReads;
	private final HaSyncService syncService = new HaSyncService() {
		@Override
		public String fingerprint(String category) {
			syncReads++;
			return super.fingerprint(category);
		}

		@Override
		public Map<String, String> pending(String owner) {
			syncReads++;
			return super.pending(owner);
		}
	};

	@BeforeEach
	void setUp() throws IOException {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/", exchange -> {
			try (exchange) {
				calls.add(new Call(exchange.getRequestMethod(), exchange.getRequestURI().toString(),
						new String(exchange.getRequestBody().readAllBytes(), UTF_8)));
				if (slowReply) {
					awaitRelease();
				}
				// 轉址的目的地一律回成功：跟著轉址就會被當成連得到
				String path = exchange.getRequestURI().getPath();
				boolean moved = "/moved".equals(path);
				byte[] bytes = (moved ? PEER_OK : SYNC_STATE.equals(path) ? syncReply : replyBody).getBytes(UTF_8);
				if (replyStatus == 302) {
					exchange.getResponseHeaders().set("Location", "/moved");
				}
				exchange.sendResponseHeaders(moved ? 200 : replyStatus, bytes.length);
				exchange.getResponseBody().write(bytes);
			}
		});
		server.setExecutor(executor);
		server.start();

		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(credits, "sqlHelper", sql);
		messages.setSettingService(settings);
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home + "/";
		VersionConfig versionConfig = new VersionConfig();
		versionConfig.currentVersion = "9.9.9";
		ReflectUtil.setFieldValue(service, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(service, "settingService", settings);
		ReflectUtil.setFieldValue(service, "versionConfig", versionConfig);
		AdminService adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(adminService, "creditService", credits);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "adminService", adminService);
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(syncService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(syncService, "settingService", settings);
		controller.haService = service;
		controller.haSyncService = syncService;
		controller.settingService = settings;
		controller.versionConfig = versionConfig;

		superAdmin.setType(0);
		limitedAdmin.setType(1);
		sql.insertOrUpdate(superAdmin);
		sql.insertOrUpdate(limitedAdmin);
		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(server.getAddress().getPort());
		remote.setCreditKey("k1");
		sql.insertOrUpdate(remote);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		release.countDown();
		server.stop(0);
		executor.shutdownNow();
	}

	@Test
	void status_master_includesPeer() throws Exception {
		enable("master");
		putHost(System.currentTimeMillis());
		put("state.json", "{\"time\":1790000000000,\"state\":\"MASTER\"}\n");

		String output = output(as(superAdmin), controller::status);
		// 整份相符：多出任何欄位都會失敗
		assertEquals(JSON.readTree("{\"enabled\":true,\"role\":\"master\",\"vip\":\"" + VIP + "\",\"peerId\":\"" + remote.getId()
				+ "\",\"peerIp\":\"" + PEER_IP + "\",\"selfIp\":\"" + SELF_IP + "\",\"mailMissing\":true,\"state\":\"MASTER\","
				+ "\"hostFresh\":true,\"vipHere\":true,\"version\":\"9.9.9\",\"superAdmin\":true,"
				+ "\"configSame\":\"different\",\"certPushPending\":false,\"applyPending\":[],\"changed\":[\"basic\",\"http\","
				+ "\"server\",\"password\",\"upstream\",\"stream\",\"param\",\"cert\",\"denyAllow\"],\"localChanged\":true,"
				+ "\"firstCertPending\":false,"
				+ "\"peer\":{\"reachable\":true,\"hostExists\":true,\"hostFresh\":true,"
				+ "\"interfaces\":[{\"name\":\"ens3\",\"address\":\"" + PEER_IP + "\",\"prefix\":24}],\"enabled\":true,"
				+ "\"role\":\"backup\",\"state\":\"BACKUP\",\"vipHere\":false,\"version\":\"9.9.8\"}}"), obj(output));
		assertFalse(output.contains("Peer957X"));
		assertEquals(List.of(new Call("POST", "/adminPage/remote/ha/host", "creditKey=k1")), calls);

		// 備機還沒啟用：沒有值的欄位是 null，不是少了鍵
		replyBody = "{\"success\":true,\"obj\":{\"hostExists\":false,\"hostFresh\":false,\"interfaces\":[],\"enabled\":false,"
				+ "\"role\":null,\"version\":\"9.9.8\"}}";
		assertEquals(JSON.readTree("{\"reachable\":true,\"hostExists\":false,\"hostFresh\":false,\"interfaces\":[],"
				+ "\"enabled\":false,\"role\":null,\"state\":null,\"vipHere\":null,\"version\":\"9.9.8\"}"),
				obj(output(as(superAdmin), controller::status)).get("peer"));
	}

	@Test
	void status_peerDown_reachableFalse() throws Exception {
		enable("master");
		putHost(System.currentTimeMillis());

		// 內容都是成功的回應，只有狀態碼不對
		replyStatus = 404;
		assertPeerUnreachable("舊版沒有這個端點");
		replyStatus = 302;
		assertPeerUnreachable("creditKey 失效會轉址到登入頁");
		assertEquals(2, calls.size(), "不可跟隨轉址");

		replyStatus = 200;
		for (String body : List.of("", "<html>login</html>", "[]", PEER_OK + "x", PEER_OK.replace("true,\"status\"", "false,\"status\""),
				"{\"success\":true}")) {
			replyBody = body;
			assertPeerUnreachable(body);
		}
		assertEquals(8, calls.size());

		// 內容是成功的回應，只是太慢：沒有設逾時就會等到它，變成連得到
		replyBody = PEER_OK;
		slowReply = true;
		assertPeerUnreachable("超過 3 秒才回");
		slowReply = false;
		assertEquals(9, calls.size());

		try (ServerSocket closed = new ServerSocket(0)) {
			remote.setPort(closed.getLocalPort());
		}
		assertPeerUnreachable("沒有服務在聽的埠");

		sql.deleteById(remote.getId(), Remote.class);
		assertPeerUnreachable("節點已刪除");
		assertEquals(9, calls.size());
	}

	@Test
	void status_backup_noPeer() throws Exception {
		enable("backup");
		// 就算留著節點 id，備機也不查對方
		settings.set("ha.peerId", remote.getId());
		putHost(System.currentTimeMillis());
		JsonNode backup = obj(output(as(superAdmin), controller::status));
		assertEquals("backup", backup.path("role").textValue());
		assertEquals(SELF_IP, backup.path("selfIp").textValue());
		assertFalse(backup.has("peer"));
		assertEquals(JSON.readTree("null"), backup.get("configSame"), "是 null，不是少了鍵");

		service.clear();
		assertEquals(JSON.readTree("{\"enabled\":false,\"role\":null,\"vip\":null,\"peerId\":null,\"peerIp\":null,\"selfIp\":null,"
				+ "\"mailMissing\":true,\"state\":null,\"hostFresh\":null,\"vipHere\":null,\"version\":\"9.9.9\",\"superAdmin\":true,"
				+ "\"configSame\":null,\"certPushPending\":false,\"applyPending\":[],\"changed\":[],\"localChanged\":false,"
				+ "\"firstCertPending\":false}"),
				obj(output(as(superAdmin), controller::status)));
		assertEquals(List.of(), calls);
	}

	@Test
	void status_staleHost_flagsNotFresh() throws Exception {
		enable("master");
		put("state.json", "{\"time\":1790000000000,\"state\":\"MASTER\"}\n");
		putHost(System.currentTimeMillis() - 60_000);
		JsonNode status = obj(output(as(superAdmin), controller::status));
		assertEquals(JSON.readTree("false"), status.get("hostFresh"));
		assertEquals(JSON.readTree("false"), status.get("vipHere"));
		assertEquals("MASTER", status.path("state").textValue());
		assertTrue(status.path("peer").path("reachable").booleanValue(), "本機服務停了仍要看得到備機");
	}

	@Test
	void status_limitedAdmin_readsWithoutSecrets() throws Exception {
		enable("master");
		putHost(System.currentTimeMillis());
		assertEquals(AUTH_PASS, settings.get("ha.authPass"));
		assertEquals(String.valueOf(ROUTER_ID), settings.get("ha.routerId"));

		String output = output(as(limitedAdmin), controller::status);
		JsonNode status = obj(output);
		assertEquals("master", status.path("role").textValue());
		assertEquals(JSON.readTree("false"), status.get("superAdmin"));
		// 逐欄相符：對方有回 interfaces，受限帳號不可看到
		assertEquals(JSON.readTree("{\"reachable\":true,\"hostExists\":true,\"hostFresh\":true,\"enabled\":true,"
				+ "\"role\":\"backup\",\"state\":\"BACKUP\",\"vipHere\":false,\"version\":\"9.9.8\"}"), status.get("peer"));
		for (String secret : List.of(AUTH_PASS, "authPass", String.valueOf(ROUTER_ID), "routerId", "Peer957X", "k1")) {
			assertFalse(output.contains(secret), secret);
		}
	}

	@Test
	void host_limitedAdmin_denied() throws Exception {
		enable("master");
		putHost(System.currentTimeMillis());
		String denied = messages.get("remoteStr.noPermission");
		assertNotNull(denied);
		for (FakeContext context : List.of(as(limitedAdmin), withKey(credits.make(limitedAdmin.getId())), withKey("unknown"))) {
			ContextHolder.currentSet(context);
			JsonResult<?> result = controller.host();
			assertFalse(result.isSuccess());
			assertEquals(denied, result.getMsg());
			assertNull(result.getObj());
			assertEquals("", context.outputText());
		}
		assertEquals(0, hostReads);
	}

	@Test
	void host_superAdmin_returnsInterfaces() throws Exception {
		enable("backup");
		put("state.json", "{\"time\":1790000000000,\"state\":\"MASTER\"}\n");
		putHost(System.currentTimeMillis());
		String enabled = "{\"hostExists\":true,\"hostFresh\":true,\"interfaces\":" + INTERFACES
				+ ",\"enabled\":true,\"role\":\"backup\",\"state\":\"MASTER\",\"vipHere\":true,\"version\":\"9.9.9\"}";
		// 主機帶 creditKey 來查，沒有 session
		for (FakeContext context : List.of(as(superAdmin), withKey(credits.make(superAdmin.getId())))) {
			hostReads = 0;
			assertEquals(JSON.readTree(enabled), obj(output(context, controller::host)));
			assertEquals(1, hostReads, "網卡與是否過期要來自同一份內容");
		}

		putHost(System.currentTimeMillis() - 60_000);
		assertEquals(JSON.readTree(enabled.replace("\"hostFresh\":true", "\"hostFresh\":false").replace("\"vipHere\":true",
				"\"vipHere\":false")), obj(output(as(superAdmin), controller::host)));

		// 啟用前檢查要用：沒有啟用也要算出 hostFresh
		service.clear();
		String disabled = "\"enabled\":false,\"role\":null,\"state\":null,\"vipHere\":null,\"version\":\"9.9.9\"}";
		assertEquals(JSON.readTree("{\"hostExists\":true,\"hostFresh\":false,\"interfaces\":" + INTERFACES + "," + disabled),
				obj(output(as(superAdmin), controller::host)));
		putHost(System.currentTimeMillis());
		assertEquals(JSON.readTree("{\"hostExists\":true,\"hostFresh\":true,\"interfaces\":" + INTERFACES + "," + disabled),
				obj(output(as(superAdmin), controller::host)));

		Files.delete(home.resolve("ha").resolve("host.json"));
		assertEquals(JSON.readTree("{\"hostExists\":false,\"hostFresh\":false,\"interfaces\":[]," + disabled),
				obj(output(as(superAdmin), controller::host)));
	}

	@Test
	void syncState_limitedAdmin_denied() throws Exception {
		syncService.commitSelf("sync-1", HaSyncService.CATEGORIES);
		syncService.markFailed(SOURCE_A, List.of("cert"));
		String denied = messages.get("remoteStr.noPermission");
		assertNotNull(denied);
		syncReads = 0;
		for (FakeContext context : List.of(as(limitedAdmin), withKey(credits.make(limitedAdmin.getId())), withKey("unknown"))) {
			ContextHolder.currentSet(context);
			JsonResult<?> result = controller.syncState(SOURCE_A);
			assertFalse(result.isSuccess());
			assertEquals(denied, result.getMsg());
			assertNull(result.getObj());
			assertEquals("", context.outputText());
		}
		assertEquals(0, syncReads);

		output(as(superAdmin), () -> controller.syncState(SOURCE_A));
		assertEquals(10, syncReads, "超管才會讀 9 類的指紋與待套用");
	}

	@Test
	void syncState_reportsChanged() throws Exception {
		// 沒有同步過：syncId 是 null，不是少了鍵
		assertEquals(JSON.readTree(expected(null, HaSyncService.CATEGORIES)), syncState(as(superAdmin), SOURCE_A));

		// 主機帶 creditKey 來查，沒有 session
		syncService.commitSelf("sync-1", HaSyncService.CATEGORIES);
		String creditKey = credits.make(superAdmin.getId());
		assertEquals(JSON.readTree(expected("sync-1", List.of())), syncState(withKey(creditKey), SOURCE_A));

		Basic basic = new Basic("worker_processes", "auto", 1L);
		sql.insertOrUpdate(basic);
		assertEquals(JSON.readTree(expected("sync-1", List.of("basic"))), syncState(as(superAdmin), SOURCE_A));
		sql.deleteById(basic.getId(), Basic.class);
		assertEquals(JSON.readTree(expected("sync-1", List.of())), syncState(as(superAdmin), SOURCE_A));

		enable("backup");
		String output = output(withKey(creditKey), () -> controller.syncState(SOURCE_A));
		for (String secret : List.of(AUTH_PASS, "authPass", "routerId", creditKey, "creditKey")) {
			assertFalse(output.contains(secret), secret);
		}
	}

	@Test
	void syncState_otherSource_notMixed() throws Exception {
		settings.set("ha.applyPending." + SOURCE_A, "http=resynced,cert=failed");
		settings.set("ha.applyPending." + SOURCE_C, "basic=failed");
		assertEquals(JSON.readTree("{\"http\":\"resynced\",\"cert\":\"failed\"}"),
				syncState(as(superAdmin), SOURCE_A).get("pending"));
		assertEquals(JSON.readTree("{\"basic\":\"failed\"}"), syncState(as(superAdmin), SOURCE_C).get("pending"));

		assertEquals(JSON.readTree("{}"), syncState(as(superAdmin), "never-seen").get("pending"));
		// 不合格的來源就算設定裡剛好有同名的鍵也不回
		for (String source : new String[] { null, "", " ", "a.b", "a".repeat(65) }) {
			settings.set("ha.applyPending." + source, "basic=failed");
			assertEquals(JSON.readTree("{}"), syncState(as(superAdmin), source).get("pending"), source);
		}
	}

	@Test
	void status_master_hasConfigFields() throws Exception {
		enable("master");
		pairSynced();
		List<String> expected = new ArrayList<>(settingRows());
		// 和備機一致，但從來沒有別人同步進這一台：兩種基準要分開看
		assertEquals(config("same", false, List.of(), List.of(), true), statusConfig());
		expected.add("ha.configSame=same");
		assertEquals(expected, settingRows(), "只存這次的結果");

		syncService.commitSelf("sync-9", HaSyncService.CATEGORIES);
		assertEquals(config("same", false, List.of(), List.of(), false), statusConfig());

		sql.insertOrUpdate(new Basic("worker_processes", "auto", 1L));
		assertEquals(config("different", false, List.of(), List.of("basic"), true), statusConfig());

		settings.set("ha.certPushPending", "true");
		assertEquals(config("different", true, List.of(), List.of("basic"), true), statusConfig());
	}

	@Test
	void status_master_rejudgesAfterSync() throws Exception {
		enable("master");
		pairSynced();
		settings.set("ha.configSame", "different");
		assertEquals("same", statusConfig().path("configSame").textValue());
		assertEquals("same", settings.get("ha.configSame"));

		// 反過來也不沿用存的結果
		sql.insertOrUpdate(new Basic("worker_processes", "auto", 1L));
		assertEquals("different", statusConfig().path("configSame").textValue());
		assertEquals("different", settings.get("ha.configSame"));
	}

	@Test
	void status_master_applyPendingIsUnionOfBothEnds() throws Exception {
		enable("master");
		pairSynced();
		syncService.markFailed(remote.getId(), List.of("server"));
		syncReply = syncOk("{\"cert\":\"failed\"}");
		assertEquals(config("different", false, List.of("server", "cert"), List.of(), true), statusConfig());
		assertEquals("different", settings.get("ha.configSame"));
	}

	@Test
	void status_master_oneSnapshotPerCall() throws Exception {
		enable("master");
		pairSynced();
		assertEquals("same", statusConfig().path("configSame").textValue());
		assertSyncStateCalls(1);

		syncService.markFailed(remote.getId(), List.of("server"));
		syncReply = syncOk("{\"cert\":\"failed\"}");
		assertEquals(config("different", false, List.of("server", "cert"), List.of(), true), statusConfig());
		assertSyncStateCalls(1);

		replyStatus = 404;
		assertEquals(config("unknown", false, List.of("server"), List.of(), true), statusConfig());
		assertSyncStateCalls(1);

		replyStatus = 200;
		settings.set("ha.certPushPending", "true");
		assertEquals(config("different", true, List.of("server"), List.of(), true), statusConfig());
		assertSyncStateCalls(0);
	}

	@Test
	void status_backup_hasLocalChangedAndPairPending() throws Exception {
		enable("backup");
		// 查得到對方也不可以查；存著的結果是當主機時留下的，不可以回
		pairSynced();
		settings.set("ha.peerId", remote.getId());
		settings.set("ha.configSame", "same");
		settings.set("ha.peerNodeId", SOURCE_A);
		syncService.markFailed(SOURCE_A, List.of("http", "cert"));
		syncService.markResynced(SOURCE_A, List.of("cert"));
		syncService.markFailed(SOURCE_C, List.of("basic"));
		List<String> pending = List.of("http", "cert");
		assertStatusReadsOnly(config(null, false, pending, HaSyncService.CATEGORIES, true));

		syncService.commitSelf("sync-9", HaSyncService.CATEGORIES);
		assertStatusReadsOnly(config(null, false, pending, List.of(), false));

		sql.insertOrUpdate(new Basic("worker_processes", "auto", 1L));
		settings.set("ha.certPushPending", "true");
		assertStatusReadsOnly(config(null, true, pending, List.of("basic"), true));

		// 不合格的識別就算設定裡剛好有同名的鍵也不列
		settings.set("ha.applyPending.a.b", "http=failed");
		settings.set("ha.peerNodeId", "a.b");
		assertStatusReadsOnly(config(null, true, List.of(), List.of("basic"), true));
		settings.set("ha.applyPending.null", "http=failed");
		settings.remove("ha.peerNodeId");
		assertStatusReadsOnly(config(null, true, List.of(), List.of("basic"), true));

		// 停用後：留下的設定都不影響，也不算指紋
		service.clear();
		settings.set("ha.peerNodeId", SOURCE_A);
		syncReads = 0;
		assertStatusReadsOnly(config(null, false, List.of(), List.of(), false));
		assertEquals(0, syncReads);
	}

	@Test
	void status_reportsFirstCertPending() throws Exception {
		for (String role : List.of("master", "backup")) {
			enable(role);
			settings.remove("ha.firstCertPending");
			assertFirstCertPending(false, role + " 沒有設過");
			settings.set("ha.firstCertPending", "true");
			assertFirstCertPending(true, role);
			settings.set("ha.firstCertPending", "false");
			assertFirstCertPending(false, role + " 不是 true");
		}

		service.clear();
		settings.set("ha.firstCertPending", "true");
		assertFirstCertPending(false, "停用後");
	}

	/** 和 JSON 的布林值比，少了這個鍵也會失敗 */
	private void assertFirstCertPending(boolean expected, String reason) throws IOException {
		assertEquals(JSON.readTree(String.valueOf(expected)), obj(output(as(superAdmin), controller::status)).get("firstCertPending"),
				reason);
	}

	/** 9 類都同步給備機過，兩端之後都沒改、沒有待套用 */
	private void pairSynced() {
		syncService.ensureNodeId();
		syncService.commitSource(remote.getId(), "sync-1", syncService.fingerprints(HaSyncService.CATEGORIES));
		syncReply = syncOk("{}");
	}

	/** 備機的 syncState：9 類都是 sync-1、沒改過，待套用是 pending */
	private static String syncOk(String pending) {
		return "{\"success\":true,\"obj\":" + expected("sync-1", List.of()).replace("\"pending\":{}", "\"pending\":" + pending) + "}";
	}

	/** status 裡設定一致的那幾個欄位；少了鍵就會和預期不同 */
	private JsonNode statusConfig() throws IOException {
		return ((ObjectNode) obj(output(as(superAdmin), controller::status))).retain(CONFIG_FIELDS);
	}

	private static JsonNode config(String configSame, boolean certPushPending, List<String> applyPending, List<String> changed,
			boolean localChanged) {
		ObjectNode config = JSON.createObjectNode();
		config.put("configSame", configSame);
		config.put("certPushPending", certPushPending);
		config.set("applyPending", JSON.valueToTree(applyPending));
		config.set("changed", JSON.valueToTree(changed));
		config.put("localChanged", localChanged);
		return config;
	}

	private void assertStatusReadsOnly(JsonNode expected) throws IOException {
		List<String> before = settingRows();
		assertEquals(expected, statusConfig());
		assertEquals(before, settingRows());
		assertEquals(List.of(), calls);
	}

	/** 從上次檢查到現在，問了備機幾次 syncState */
	private void assertSyncStateCalls(int expected) {
		assertEquals(expected, calls.stream().filter(call -> SYNC_STATE.equals(call.uri())).count());
		calls.clear();
	}

	/** 整張 setting 表；轉成字串，之後改了資料列也不會跟著變 */
	private List<String> settingRows() {
		return sql.findAll(Setting.class).stream().map(row -> row.getKey() + "=" + row.getValue()).toList();
	}

	/** 預期的 obj：每一類都是同一個同步編號，changed 裡的類別改過，沒有待套用 */
	private static String expected(String syncId, List<String> changed) {
		return HaSyncService.CATEGORIES.stream()
				.map(category -> "{\"category\":\"" + category + "\",\"syncId\":" + (syncId == null ? "null" : "\"" + syncId + "\"")
						+ ",\"changed\":" + changed.contains(category) + "}")
				.collect(Collectors.joining(",", "{\"categories\":[", "],\"pending\":{}}"));
	}

	private JsonNode syncState(FakeContext context, String sourceId) throws IOException {
		return obj(output(context, () -> controller.syncState(sourceId)));
	}

	private void awaitRelease() {
		try {
			release.await(4, TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}

	private void assertPeerUnreachable(String reason) throws Exception {
		assertEquals(JSON.readTree("{\"reachable\":false}"), obj(output(as(superAdmin), controller::status)).get("peer"), reason);
	}

	private void enable(String role) {
		service.save(new HaConfig(role, VIP, remote.getId(), PEER_IP, SELF_IP, "eth1", 24, ROUTER_ID, AUTH_PASS));
	}

	private static FakeContext as(Admin admin) {
		return new FakeContext("/adminPage/remote/ha").method("POST").session("admin", admin);
	}

	private static FakeContext withKey(String creditKey) {
		return new FakeContext("/adminPage/remote/ha").method("POST").param("creditKey", creditKey);
	}

	/** 實際送給前端的內容；框架預設丟掉 null，所以不看回傳的物件 */
	private static String output(FakeContext context, Supplier<JsonResult> action) {
		ContextHolder.currentSet(context);
		action.get();
		assertTrue(context.getRendered());
		return context.outputText();
	}

	private static JsonNode obj(String output) throws IOException {
		JsonNode json = JSON.readTree(output);
		assertTrue(json.path("success").booleanValue(), output);
		return json.path("obj");
	}

	private void putHost(long time) throws IOException {
		put("host.json", "{\"time\":" + time + ",\"interfaces\":" + INTERFACES + "}\n");
	}

	private void put(String name, String content) throws IOException {
		Files.createDirectories(home.resolve("ha"));
		Files.writeString(home.resolve("ha").resolve(name), content);
	}
}
