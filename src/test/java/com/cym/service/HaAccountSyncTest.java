package com.cym.service;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.AdminCsrfGuard;
import com.cym.config.AppFilter;
import com.cym.controller.adminPage.HaController;
import com.cym.model.Admin;
import com.cym.model.AdminGroup;
import com.cym.model.Credit;
import com.cym.model.Remote;
import com.cym.model.Setting;
import com.cym.service.HaAutoSyncService.SyncResult;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.TestMessages;
import com.cym.utils.AuthUtils;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageArgs;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.crypto.digest.DigestUtil;

/**
 * E-1010：登入帳號與郵件設定從主機送到備機。兩台各有一個真的資料庫，請求經過 HTTP、真的 AppFilter 與 HaController；
 * 背景執行緒與放行條件在 HaAutoSyncServiceTest。密碼與金鑰都在執行時產生，失敗訊息只印布林。
 */
@Timeout(120)
class HaAccountSyncTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String SYNC_ACCOUNTS = "/adminPage/remote/ha/syncAccounts";
	private static final String SYNC_MAIL = "/adminPage/remote/ha/syncMail";
	private static final String PEER_ID = "standby-node";
	private static final String LOOPBACK = "127.0.0.1";
	private static final Set<String> FIELDS = Set.of("id", "name", "pass", "key", "auth", "type", "api");
	private static final String PASS = newPass();
	private static final String OLD_PASS = newPass();
	private static final String PASS_HASH = EncodePassUtils.encode(PASS);
	private static final String OLD_HASH = EncodePassUtils.encode(OLD_PASS);

	/** 一台的資料庫與服務 */
	private static final class Node {
		final WafDatabaseFixture db;
		final SettingService settings = new SettingService();
		final MessageUtils messages = TestMessages.load();
		final CreditService credits = new CreditService();
		final AdminService admins = new AdminService();
		final HaPeerService peers = new HaPeerService();
		final HaAccountSync sync = new HaAccountSync();

		Node() throws Exception {
			db = WafDatabaseFixture.open();
			for (Class<?> type : List.of(Admin.class, AdminGroup.class, Credit.class, Setting.class, Remote.class)) {
				db.tableUtils.initTable(type);
			}
			settings.sqlHelper = db.sqlHelper;
			settings.jdbcTemplate = db.jdbcTemplate;
			messages.setSettingService(settings);
			credits.sqlHelper = db.sqlHelper;
			admins.sqlHelper = db.sqlHelper;
			admins.authUtils = new AuthUtils();
			admins.creditService = credits;
			peers.sqlHelper = db.sqlHelper;
			peers.settingService = settings;
			sync.sqlHelper = db.sqlHelper;
			sync.settingService = settings;
			sync.creditService = credits;
			sync.haPeerService = peers;
			sync.m = messages;
		}

		Admin admin(String id) {
			return db.sqlHelper.findById(id, Admin.class);
		}

		List<String> ids() throws Exception {
			return db.rows("SELECT id FROM admin ORDER BY id").stream().map(row -> (String) row.get("id")).toList();
		}

		/** 帳號與授權兩張表的全部內容 */
		List<Object> accounts() throws Exception {
			List<Object> all = new ArrayList<>(db.rows("SELECT * FROM admin ORDER BY id"));
			all.addAll(db.rows("SELECT * FROM credit ORDER BY id"));
			return all;
		}

		/** 登入成功的帳號 id；不成功是 null */
		String login(String name, String pass) {
			Admin admin = admins.login(name, pass);
			return admin == null ? null : admin.getId();
		}
	}

	private Node primary;
	private Node standby;
	private final AppFilter filter = new AppFilter();
	private final HaController controller = new HaController();
	private HttpServer server;
	private final List<String> calls = new CopyOnWriteArrayList<>();
	private final List<Map<String, String>> forms = new CopyOnWriteArrayList<>();
	/** 直接回 503、沒有處理的路徑 */
	private final Set<String> down = ConcurrentHashMap.newKeySet();
	/** 處理了，但主機收不到正常的回應 */
	private volatile boolean replyLost;

	@BeforeEach
	void setUp() throws Exception {
		primary = new Node();
		standby = new Node();
		server = HttpServer.create(new InetSocketAddress(LOOPBACK, 0), 0);
		server.createContext("/", this::handle);
		server.start();

		ReflectUtil.setFieldValue(filter, "settingService", standby.settings);
		ReflectUtil.setFieldValue(filter, "m", standby.messages);
		ReflectUtil.setFieldValue(filter, "creditService", standby.credits);
		ReflectUtil.setFieldValue(filter, "adminService", standby.admins);
		ReflectUtil.setFieldValue(filter, "sqlHelper", standby.db.sqlHelper);
		ReflectUtil.setFieldValue(filter, "projectName", "nginxWebUI");
		ReflectUtil.setFieldValue(filter, "haPeerService", standby.peers);
		ReflectUtil.setFieldValue(controller, "adminService", standby.admins);
		ReflectUtil.setFieldValue(controller, "m", standby.messages);
		ReflectUtil.setFieldValue(controller, "haPeerService", standby.peers);
		ReflectUtil.setFieldValue(controller, "haAccountSync", standby.sync);

		pair();
		Admin root = account("1", "root", 0, PASS_HASH);
		root.setAuth(true);
		root.setKey(primary.admins.authUtils.makeKey());
		root.setToken(newKey());
		root.setTokenTimeout(Long.MAX_VALUE);
		root.setAutoKey(newKey());
		root.setAutoKeyTime(5L);
		Admin operator = account("2", "operator", 1, PASS_HASH);
		operator.setApi(true);
		primary.db.sqlHelper.insertAll(List.of(root, operator));

		// 備機原有的：同名但不同 id、同 id 但內容不同、主機沒有的
		Admin sameId = account("2", "before", 0, OLD_HASH);
		sameId.setAuth(true);
		sameId.setKey(standby.admins.authUtils.makeKey());
		sameId.setToken(newKey());
		sameId.setTokenTimeout(Long.MAX_VALUE);
		sameId.setAutoKey(newKey());
		sameId.setAutoKeyTime(5L);
		standby.db.sqlHelper.insertAll(List.of(account("8", "root", 0, OLD_HASH), account("9", "local", 0, OLD_HASH), sameId));
		for (String id : List.of("2", "8", "9")) {
			standby.credits.make(id);
		}
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		if (server != null) {
			server.stop(0);
		}
		// 後開的先關，靜態的 SQL 常數才還原得回去
		if (standby != null) {
			standby.db.close();
		}
		if (primary != null) {
			primary.db.close();
		}
	}

	// ---- 帳號 ----

	@Test
	void push_replacesTheStandbyAccounts() throws Exception {
		Long created = standby.admin("2").getCreateTime();
		AdminGroup group = new AdminGroup();
		group.setAdminId("2");
		group.setGroupId("7");
		primary.db.sqlHelper.insert(group);

		SyncResult result = push();
		assertTrue(result.ok());
		assertEquals(List.of("1", "2"), standby.ids());
		for (String id : List.of("1", "2")) {
			Admin sent = primary.admin(id);
			Admin stored = standby.admin(id);
			assertEquals(sent.getName(), stored.getName());
			assertEquals(sent.getType(), stored.getType());
			assertEquals(sent.getAuth(), stored.getAuth());
			assertEquals(sent.getApi(), stored.getApi());
			assertTrue(Objects.equals(sent.getPass(), stored.getPass()), id);
			assertTrue(Objects.equals(sent.getKey(), stored.getKey()), id);
			assertTrue(stored.getToken() == null && stored.getTokenTimeout() == null, id);
			assertTrue(stored.getAutoKey() == null && stored.getAutoKeyTime() == null, id);
			assertNotNull(stored.getCreateTime());
		}
		assertEquals(created, standby.admin("2").getCreateTime());
		assertEquals(0L, standby.db.sqlHelper.findAllCount(Credit.class));
		assertEquals(0L, standby.db.sqlHelper.findAllCount(AdminGroup.class), "可管理的節點群組不送");
		// 主機自己的登入狀態不受影響
		assertTrue(primary.admin("1").getToken() != null && primary.admin("1").getAutoKey() != null);
	}

	@Test
	void standbyLogin_usesThePrimaryPasswordAndCode() throws Exception {
		assertTrue(push().ok());
		assertEquals("1", standby.login("root", PASS));
		assertNull(standby.login("root", OLD_PASS));
		assertNull(standby.login("local", OLD_PASS));
		assertNull(standby.login("before", OLD_PASS));
		assertCodeWorks();

		// 主機改密碼：舊的從此不能用，兩步驗證照舊
		String changed = newPass();
		Admin change = new Admin();
		change.setId("1");
		change.setPass(changed);
		change.setAuth(true);
		primary.admins.changePassOver(change);
		assertTrue(primary.sync.accountsPending());
		assertTrue(push().ok());
		assertEquals("1", standby.login("root", changed));
		assertNull(standby.login("root", PASS));
		assertCodeWorks();
	}

	private void assertCodeWorks() {
		AuthUtils codes = primary.admins.authUtils;
		String code = String.valueOf(codes.getCode(primary.admin("1").getKey()));
		assertTrue(standby.admin("1").getAuth());
		assertNotNull(codes.matchedWindow(standby.admin("1").getKey(), code, System.currentTimeMillis()));
	}

	@Test
	void payloadHasOnlyTheSevenFields() throws Exception {
		assertTrue(push().ok());
		assertEquals(List.of(SYNC_ACCOUNTS, SYNC_MAIL), calls);
		Map<String, String> form = forms.get(0);
		assertEquals(Set.of("haKey", "accounts"), form.keySet());
		JsonNode accounts = JSON.readTree(form.get("accounts"));
		assertEquals(2, accounts.size());
		for (JsonNode account : accounts) {
			Set<String> names = new HashSet<>();
			account.fieldNames().forEachRemaining(names::add);
			assertEquals(FIELDS, names);
		}
		Admin root = primary.admin("1");
		for (Map<String, String> sent : forms) {
			assertFalse(sent.toString().contains(root.getToken()), "API token");
			assertFalse(sent.toString().contains(root.getAutoKey()), "自動登入憑證");
		}
	}

	/** 最後一步寫不進去：前面刪掉、改過、新增的帳號全部還原 */
	@Test
	void failedOverwriteKeepsTheOldAccounts() throws Exception {
		standby.db.execute("DROP TABLE credit");
		List<Map<String, Object>> before = standby.db.rows("SELECT * FROM admin ORDER BY id");

		RuntimeException failure = assertThrows(RuntimeException.class, () -> standby.sync.receiveAccounts(list().toString()));
		assertNoSecret(String.valueOf(failure.getMessage()));
		assertTrue(before.equals(standby.db.rows("SELECT * FROM admin ORDER BY id")));
		assertEquals("9", standby.login("local", OLD_PASS));

		SyncResult result = push();
		assertFalse(result.ok());
		assertEquals("accounts", result.step());
		assertTrue(before.equals(standby.db.rows("SELECT * FROM admin ORDER BY id")));
		assertTrue(primary.sync.accountsPending());
	}

	@ParameterizedTest
	@ValueSource(strings = { "null", "empty", "notJson", "object", "trailing", "noAccounts", "noSuperAdmin", "missingField", "extraField",
			"duplicateId", "duplicateName", "blankId", "badId", "blankName", "numberPass", "textAuth", "textType", "nullType",
			"nullAccount" })
	void unusableList_isRefused(String problem) throws Exception {
		ArrayNode list = list();
		ObjectNode root = (ObjectNode) list.get(0);
		ObjectNode operator = (ObjectNode) list.get(1);
		switch (problem) {
			case "noAccounts" -> list.removeAll();
			case "noSuperAdmin" -> root.put("type", 1);
			case "missingField" -> operator.remove("key");
			case "extraField" -> operator.put("token", "x");
			case "duplicateId" -> operator.put("id", "1");
			case "duplicateName" -> operator.put("name", "root");
			case "blankId" -> operator.put("id", "");
			case "badId" -> operator.put("id", "1 OR 1");
			case "blankName" -> operator.put("name", " ");
			case "numberPass" -> operator.put("pass", 1);
			case "textAuth" -> operator.put("auth", "true");
			case "textType" -> operator.put("type", "0");
			case "nullType" -> operator.putNull("type");
			case "nullAccount" -> list.addNull();
			default -> {
			}
		}
		String json = switch (problem) {
			case "null" -> null;
			case "empty" -> "";
			case "notJson" -> list.toString().substring(1);
			case "object" -> root.toString();
			case "trailing" -> list + "x";
			default -> list.toString();
		};
		List<Object> before = standby.accounts();
		IllegalArgumentException refused = assertThrows(IllegalArgumentException.class, () -> standby.sync.receiveAccounts(json));
		assertNoSecret(String.valueOf(refused.getMessage()));
		assertNull(refused.getCause(), "解析失敗的例外帶有內容片段");
		assertTrue(before.equals(standby.accounts()));
	}

	/** 沒有超級管理員：備機拒收，主機知道是帳號沒有送到 */
	@Test
	void noSuperAdmin_isRefusedByTheStandby() throws Exception {
		primary.db.sqlHelper.deleteById("1", Admin.class);
		List<Object> before = standby.accounts();
		SyncResult result = push();
		assertFalse(result.ok());
		assertEquals("accounts", result.step());
		assertTrue(before.equals(standby.accounts()));
	}

	/** 帳號沒有密碼（例如只用 SSO 登入）或沒有兩步驗證，照樣送得過去 */
	@Test
	void accountsWithoutPasswordOrKey_areSent() throws Exception {
		primary.db.sqlHelper.insertAll(List.of(account("3", "sso", 1, null)));
		assertTrue(push().ok());
		assertEquals(List.of("1", "2", "3"), standby.ids());
		assertNull(standby.admin("3").getPass());
		assertNull(standby.admin("2").getKey(), "備機原本有兩步驗證的金鑰");
		assertFalse(standby.admin("2").getAuth());
	}

	/** 帳號與節點授權都換掉之後，主備授權照樣有效 */
	@Test
	void pairKeyStillWorksAfterTheOverwrite() throws Exception {
		String oldCredit = standby.credits.make("8");
		assertTrue(push().ok());
		assertEquals(List.of("1", "2"), standby.ids());
		assertFalse(standby.credits.check(oldCredit));

		primary.settings.set("mail", "second@example.com");
		assertTrue(push().ok());
		assertEquals(4, calls.size());
		assertEquals("second@example.com", standby.settings.get("mail"));
	}

	// ---- 郵件設定 ----

	@Test
	void push_mirrorsTheMailSettings() {
		for (String key : HaEnableService.MAIL_KEYS) {
			primary.settings.set(key, "new-" + newKey());
			standby.settings.set(key, "old-" + newKey());
		}
		primary.settings.set("mail", "new@example.com");
		primary.settings.set("mail_host", "");
		primary.settings.remove("mail_ssl");
		for (String key : List.of("nginxMonitor", "upstreamMonitor", "mail_interval")) {
			primary.settings.set(key, "primary");
			standby.settings.set(key, "standby");
		}

		assertTrue(push().ok());
		assertEquals("new@example.com", standby.settings.get("mail"));
		for (String key : HaEnableService.MAIL_KEYS) {
			assertTrue(Objects.equals(primary.settings.get(key), standby.settings.get(key)), key);
		}
		assertNull(standby.settings.findSetting("mail_ssl"), "主機沒有的，備機也刪掉");
		for (String key : List.of("nginxMonitor", "upstreamMonitor", "mail_interval")) {
			assertEquals("standby", standby.settings.get(key));
		}
		assertEquals(Set.of("haKey", "mail", "mail_host", "mail_port", "mail_from", "mail_user", "mail_pass"), forms.get(1).keySet());
	}

	@Test
	void receiveMail_ignoresOtherKeys() {
		standby.sync.receiveMail(Map.of("mail", "new@example.com", "nginxMonitor", "true", "ha.role", "master"));
		assertEquals("new@example.com", standby.settings.get("mail"));
		assertNull(standby.settings.get("nginxMonitor"));
		assertEquals("backup", standby.settings.get("ha.role"));
	}

	@Test
	void mailPending_untilTheStandbyConfirms() {
		assertTrue(primary.sync.mailPending(), "還沒送過");
		assertTrue(push().ok());
		assertFalse(primary.sync.mailPending());

		down.addAll(List.of(SYNC_ACCOUNTS, SYNC_MAIL));
		primary.settings.set("mail", "second@example.com");
		assertTrue(primary.sync.mailPending());
		assertFalse(push().ok());
		assertTrue(primary.sync.mailPending());

		down.clear();
		assertTrue(push().ok());
		assertFalse(primary.sync.mailPending());
		assertEquals("second@example.com", standby.settings.get("mail"));
	}

	/** 送出了卻沒有收到確認：備機可能已經換成新的，主機改回原本的內容也要再送 */
	@Test
	void unconfirmed_isSentAgainEvenAfterChangingBack() {
		primary.settings.set("mail", "first@example.com");
		assertTrue(push().ok());

		primary.settings.set("mail", "second@example.com");
		replyLost = true;
		assertFalse(primary.sync.push(primary.peers.peer(), false, () -> true).ok());
		assertEquals("second@example.com", standby.settings.get("mail"));
		replyLost = false;
		primary.settings.set("mail", "first@example.com");
		assertTrue(primary.sync.mailPending());
		assertTrue(primary.sync.push(primary.peers.peer(), false, () -> true).ok());
		assertEquals("first@example.com", standby.settings.get("mail"));
		assertFalse(primary.sync.mailPending());
	}

	// ---- 結果與記錄 ----

	@ParameterizedTest
	@ValueSource(strings = { "accounts", "mail" })
	void failure_namesTheStep(String step) {
		boolean accounts = "accounts".equals(step);
		primary.settings.set("mail_pass", newKey());
		down.add(accounts ? SYNC_ACCOUNTS : SYNC_MAIL);
		try (LogCapture log = LogCapture.attach(HaAccountSync.class); LogCapture received = LogCapture.attach(HaController.class)) {
			SyncResult result = push();
			assertFalse(result.ok());
			assertEquals(step, result.step());
			String name = primary.messages.get(accounts ? "remoteStr.haStepAccounts" : "remoteStr.haStepMail");
			assertEquals(MessageArgs.fillArgs(primary.messages.get("remoteStr.haApplyPending"), name), result.reason());
			assertNoSecret(log.messages().toString() + received.messages());
		}
		assertEquals(accounts ? List.of(SYNC_ACCOUNTS) : List.of(SYNC_ACCOUNTS, SYNC_MAIL), calls, "帳號失敗就不送郵件設定");
		assertEquals(accounts, primary.sync.accountsPending());
		assertTrue(primary.sync.mailPending());
	}

	/** 只送和上次送達的不同的；換了配對就重新算 */
	@Test
	void onlyTheChangedPart_isSent() {
		assertTrue(primary.sync.accountsPending());
		assertTrue(pushChanged().ok());
		assertEquals(List.of(SYNC_ACCOUNTS, SYNC_MAIL), calls);
		assertFalse(primary.sync.accountsPending());
		assertTrue(pushChanged().ok());
		assertEquals(2, calls.size());

		primary.settings.set("mail", "second@example.com");
		assertTrue(pushChanged().ok());
		assertEquals(List.of(SYNC_ACCOUNTS, SYNC_MAIL, SYNC_MAIL), calls);

		primary.db.sqlHelper.deleteById("2", Admin.class);
		assertTrue(primary.sync.accountsPending());
		assertTrue(pushChanged().ok());
		assertEquals(List.of(SYNC_ACCOUNTS, SYNC_MAIL, SYNC_MAIL, SYNC_ACCOUNTS), calls);

		// 主機自己的登入狀態不算帳號有改
		primary.admins.makeToken("1");
		assertFalse(primary.sync.accountsPending());

		pair();
		assertTrue(primary.sync.accountsPending());
		assertTrue(primary.sync.mailPending());
	}

	/** 存下的記錄不帶原本的內容 */
	@Test
	void storedRecord_hasNoSecret() {
		primary.settings.set("mail_pass", newKey());
		assertTrue(push().ok());
		List<String> records = primary.db.sqlHelper.findAll(Setting.class).stream().filter(row -> row.getKey().startsWith("ha.sent."))
				.map(Setting::getValue).toList();
		assertEquals(2, records.size());
		for (String record : records) {
			assertTrue(record.matches("[0-9a-f]{64}"));
			assertFalse(record.equals(primary.settings.get("ha.pairKey")));
		}
	}

	/** 每次送出前都再看一次能不能送 */
	@Test
	void stoppedBetweenAccountsAndMail_mailIsNotSent() {
		SyncResult result = primary.sync.push(primary.peers.peer(), true, calls::isEmpty);
		assertFalse(result.ok());
		assertEquals("notReady", result.step());
		assertEquals(List.of(SYNC_ACCOUNTS), calls);
		assertTrue(primary.sync.mailPending());
	}

	// ---- 誰可以呼叫 ----

	@ParameterizedTest
	@ValueSource(strings = { "nothing", "wrongKey", "creditKey", "limitedCreditKey", "superAdmin", "limitedAdmin", "get" })
	void withoutThePairKey_isRefused(String caller) throws Exception {
		standby.settings.set("mail", "standby@example.com");
		standby.db.sqlHelper.insertAll(List.of(account("5", "limited", 1, OLD_HASH)));
		String superCredit = standby.credits.make("8");
		String limitedCredit = standby.credits.make("5");
		List<Object> before = standby.accounts();
		for (String path : List.of(SYNC_ACCOUNTS, SYNC_MAIL)) {
			FakeContext context = context(path).param("accounts", list().toString()).param("mail", "changed@example.com");
			switch (caller) {
				case "wrongKey" -> context.param("haKey", newKey());
				case "creditKey" -> context.param("creditKey", superCredit);
				case "limitedCreditKey" -> context.param("creditKey", limitedCredit);
				case "superAdmin" -> login(context, "8");
				case "limitedAdmin" -> login(context, "5");
				case "get" -> context.method("GET").param("haKey", standby.settings.get("ha.pairKey"));
				default -> {
				}
			}
			JsonResult<?> returned = call(context);
			assertTrue(returned == null || !returned.isSuccess(), path);
			assertFalse(context.outputText().contains("\"applied\""), path);
		}
		assertTrue(before.equals(standby.accounts()));
		assertEquals("standby@example.com", standby.settings.get("mail"));
	}

	private void login(FakeContext context, String id) {
		String csrf = newKey();
		context.session("isLogin", true).session("admin", standby.admin(id)).session(AdminCsrfGuard.SESSION_KEY, csrf)
				.header(AdminCsrfGuard.HEADER, csrf);
	}

	// ---- 共用 ----

	private SyncResult push() {
		return primary.sync.push(primary.peers.peer());
	}

	private SyncResult pushChanged() {
		return primary.sync.push(primary.peers.peer(), false, () -> true);
	}

	/** 兩台換成一組新的配對 */
	private void pair() {
		String key = newKey();
		primary.settings.applyChanges(Map.of("ha.enabled", "true", "ha.role", "master", "ha.peerId", PEER_ID, "ha.peerIp", LOOPBACK,
				"ha.peerProtocol", "http", "ha.peerPort", String.valueOf(server.getAddress().getPort()), "ha.pairKey", key), Set.of());
		standby.settings.applyChanges(
				Map.of("ha.enabled", "true", "ha.role", "backup", "ha.peerIp", LOOPBACK, "ha.pairKey", key), Set.of());
	}

	private static String newPass() {
		return "Aa1" + UUID.randomUUID();
	}

	private static String newKey() {
		return DigestUtil.sha256Hex(UUID.randomUUID().toString());
	}

	private static Admin account(String id, String name, int type, String hash) {
		Admin admin = new Admin();
		admin.setId(id);
		admin.setName(name);
		admin.setType(type);
		admin.setPass(hash);
		return admin;
	}

	/** 可以收下的清單：超級管理員 root 與受限帳號 operator */
	private static ArrayNode list() {
		ArrayNode list = JSON.createArrayNode();
		list.addObject().put("id", "1").put("name", "root").put("pass", PASS_HASH).putNull("key").put("auth", false).put("type", 0)
				.put("api", false);
		list.addObject().put("id", "2").put("name", "operator").put("pass", PASS_HASH).putNull("key").put("auth", false).put("type", 1)
				.put("api", true);
		return list;
	}

	private void assertNoSecret(String text) {
		assertFalse(text.contains(PASS_HASH), "密碼雜湊");
		assertFalse(text.contains(primary.admin("1").getKey()), "兩步驗證的金鑰");
		assertFalse(text.contains(primary.settings.get("ha.pairKey")), "主備授權");
		String mailPass = primary.settings.get("mail_pass");
		assertFalse(mailPass != null && text.contains(mailPass), "郵件密碼");
	}

	private static FakeContext context(String path) {
		return new FakeContext(path) {
			@Override
			public String remoteIp() {
				return LOOPBACK;
			}
		}.method("POST");
	}

	/** 先過 AppFilter，放行了才到控制器；沒有放行時回 null */
	private JsonResult<?> call(FakeContext context) {
		JsonResult<?>[] returned = new JsonResult<?>[1];
		ContextHolder.currentSet(context);
		try {
			filter.doFilter(context, c -> returned[0] = SYNC_ACCOUNTS.equals(c.path()) ? controller.syncAccounts(c.param("accounts"))
					: controller.syncMail());
		} catch (Throwable e) {
			throw new AssertionError(e);
		} finally {
			ContextHolder.currentRemove();
		}
		return returned[0];
	}

	/** 備機收到的請求 */
	private void handle(HttpExchange exchange) throws IOException {
		try (exchange) {
			String path = exchange.getRequestURI().getPath();
			Map<String, String> form = new HashMap<>();
			for (String pair : new String(exchange.getRequestBody().readAllBytes(), UTF_8).split("&")) {
				String[] parts = pair.split("=", 2);
				if (parts.length == 2) {
					form.put(URLDecoder.decode(parts[0], UTF_8), URLDecoder.decode(parts[1], UTF_8));
				}
			}
			calls.add(path);
			forms.add(form);
			if (down.contains(path)) {
				exchange.sendResponseHeaders(503, -1);
				return;
			}
			FakeContext context = context(path);
			form.forEach(context::param);
			call(context);
			// 被拒絕時由框架輸出，FakeContext 沒有這一段
			String body = context.outputText().isEmpty() ? "{\"success\":false}" : context.outputText();
			byte[] bytes = body.getBytes(UTF_8);
			exchange.sendResponseHeaders(replyLost ? 500 : 200, bytes.length);
			exchange.getResponseBody().write(bytes);
		}
	}
}
