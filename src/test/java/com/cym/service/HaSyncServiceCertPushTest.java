package com.cym.service;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.URLDecoder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.controller.adminPage.ConfController;
import com.cym.controller.adminPage.HaController;
import com.cym.controller.adminPage.RemoteController;
import com.cym.ext.HaConfig;
import com.cym.model.Admin;
import com.cym.model.Cert;
import com.cym.model.CertCode;
import com.cym.model.DenyAllow;
import com.cym.model.Remote;
import com.cym.model.Setting;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.sqlhelper.utils.JdbcTemplate;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.task.ScheduleTask;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.SqliteSqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageArgs;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.crypto.digest.DigestUtil;

/**
 * E-960：續期後把憑證推給備機。兩台各有自己的 home、資料庫與真的 ConfService、CertService、HaSyncService，經真的 HTTP 傳送；
 * 只有備機的檢查、替換、重新載入是替身。每個測試開始時已經配對，憑證檔都還沒推過。
 */
class HaSyncServiceCertPushTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String FLAG = "ha.certPushPending";
	private static final String IDS = "ha.certPushIds";
	private static final String APPLY_PENDING = "ha.applyPending.";
	private static final String BASELINE = "ha.sync.";
	/** keepalived 只收 8 個英數字，fixturePass 的值不合格，所以取它的雜湊 */
	private static final String AUTH_PASS = "Ha" + DigestUtil.sha256Hex(TestEnv.fixturePass("ha-auth")).substring(0, 6);
	private static final String CREDIT_KEY = TestEnv.fixturePass("credit");
	private static final String PAIR_KEY = DigestUtil.sha256Hex(TestEnv.fixturePass("pair"));
	private static final String APPLY_OK = "{\"ok\":true,\"step\":null,\"unknown\":false,\"reason\":null}";
	private static final List<String> STEPS = List.of("check", "replace", "reload");

	/** 可以讓單筆查詢、計數查詢各自出問題的資料庫 */
	private static final class Db extends InMemorySqlHelper {
		/** 資料列還在，findById 卻回 null 的憑證 */
		final Set<String> hidden = new HashSet<>();
		boolean certCountFails;
		/** 驅動的 COUNT 讀不出來時，JdbcTemplate 一律回 0 */
		boolean countUnreadable;

		@Override
		public <T> T findById(String id, Class<T> type) {
			return type == Cert.class && hidden.contains(id) ? null : super.findById(id, type);
		}

		@Override
		public Long findCountByQuery(ConditionWrapper conditions, Class<?> type) {
			if (certCountFails && type == Cert.class) {
				throw new IllegalStateException("cannot count " + AUTH_PASS);
			}
			return countUnreadable ? Long.valueOf(0) : super.findCountByQuery(conditions, type);
		}

		@Override
		public <T> void insertAll(List<T> list) {
			list.forEach(this::insertOrUpdate);
		}
	}

	/** 真的打包與解包；可以改成不寫檔，或打包失敗（正式的 CertService 只記 log 並回 null） */
	private static final class Certs extends CertService {
		volatile boolean skipWrite;
		volatile boolean zipLost;
		volatile int packs;
		volatile Runnable onPack = () -> {
		};

		@Override
		public String getAcmeZipBase64() {
			packs++;
			onPack.run();
			return zipLost ? null : super.getAcmeZipBase64();
		}

		@Override
		public String getCertZipBase64() {
			return zipLost ? null : super.getCertZipBase64();
		}

		@Override
		public void writeAcmeZipBase64(String acmeZip) {
			if (!skipWrite) {
				super.writeAcmeZipBase64(acmeZip);
			}
		}

		@Override
		public void writeCertZipBase64(String certZip) {
			if (!skipWrite) {
				super.writeCertZipBase64(certZip);
			}
		}
	}

	/** 套用的三步：記下順序，預設都成功 */
	private static final class Conf extends ConfController {
		final List<String> steps = new CopyOnWriteArrayList<>();
		final MessageUtils messages;
		volatile boolean reloadOk = true;

		Conf(MessageUtils messages) {
			this.messages = messages;
		}

		@Override
		public JsonResult checkBase() {
			steps.add("check");
			return renderSuccess(messages.get("confStr.verifySuccess"));
		}

		@Override
		public String getReplaceJson() {
			return "{}";
		}

		@Override
		public JsonResult replace(String json, String adminName) {
			steps.add("replace");
			return renderSuccess(messages.get("confStr.replaceSuccess"));
		}

		@Override
		public JsonResult reload(String nginxPath, String nginxExe, String nginxDir) {
			steps.add("reload");
			return renderSuccess(messages.get(reloadOk ? "confStr.reloadSuccess" : "confStr.reloadFail"));
		}
	}

	/** 一台 nginxWebUI */
	private static final class Machine {
		final Path home;
		final SqlHelper sql;
		/** 下一次寫入待推清單之前先做這件事，只做一次：模擬停用剛好落在檢查與寫入之間 */
		volatile Runnable beforeIdsWrite;
		final SettingService settings = new SettingService() {
			@Override
			public void applyChanges(Map<String, String> set, Set<String> remove) {
				Runnable action = beforeIdsWrite;
				if (action != null && set.containsKey(IDS)) {
					beforeIdsWrite = null;
					action.run();
				}
				super.applyChanges(set, remove);
			}
		};
		final MessageUtils messages = TestMessages.load();
		/** 設定檔一刪掉就回執 VIP 已放掉，代替 keepalived 服務；停用時不必等 */
		final HaService haService = new HaService() {
			@Override
			public void removeConf() throws IOException {
				super.removeConf();
				answerRelease();
			}
		};
		final Certs certs = new Certs();
		final Conf conf = new Conf(messages);
		final HaPeerService peers = new HaPeerService();
		final HaSyncService sync = new HaSyncService();
		final RemoteController remotes = new RemoteController();
		final HaController ha = new HaController();

		Machine(Path home, SqlHelper sql) throws IOException {
			this.home = home;
			this.sql = sql;
			for (String name : List.of("temp", ".acme.sh", "cert")) {
				Files.createDirectories(home.resolve(name));
			}
			HomeConfig homeConfig = new HomeConfig();
			homeConfig.home = home + "/";
			messages.setSettingService(settings);
			settings.sqlHelper = sql;
			haService.homeConfig = homeConfig;
			haService.settingService = settings;
			ReflectUtil.setFieldValue(certs, "sqlHelper", sql);
			ReflectUtil.setFieldValue(certs, "homeConfig", homeConfig);
			ConfService confService = new ConfService();
			ReflectUtil.setFieldValue(confService, "sqlHelper", sql);
			ReflectUtil.setFieldValue(confService, "homeConfig", homeConfig);
			ReflectUtil.setFieldValue(confService, "certService", certs);
			sync.sqlHelper = sql;
			sync.settingService = settings;
			sync.haService = haService;
			peers.sqlHelper = sql;
			peers.settingService = settings;
			HaRequestService requests = new HaRequestService();
			requests.settingService = settings;
			requests.haService = haService;
			peers.haRequestService = requests;
			sync.haPeerService = peers;
			sync.homeConfig = homeConfig;
			sync.confController = conf;
			sync.m = messages;
			sync.confService = confService;
			sync.remoteController = remotes;
			for (Object controller : List.of(remotes, ha)) {
				ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
				ReflectUtil.setFieldValue(controller, "m", messages);
				ReflectUtil.setFieldValue(controller, "settingService", settings);
				ReflectUtil.setFieldValue(controller, "haService", haService);
				ReflectUtil.setFieldValue(controller, "haSyncService", sync);
				ReflectUtil.setFieldValue(controller, "haPeerService", peers);
			}
			ReflectUtil.setFieldValue(ha, "haRequestService", requests);
			ReflectUtil.setFieldValue(remotes, "homeConfig", homeConfig);
			ReflectUtil.setFieldValue(remotes, "confService", confService);
		}

		/** 回執沿用請求的 id、vip、time，只加上 VIP 已不在網卡上 */
		private void answerRelease() throws IOException {
			ObjectNode receipt = (ObjectNode) JSON.readTree(Files.readString(home.resolve("ha/release.req")));
			receipt.put("held", false);
			Files.writeString(home.resolve("ha/released.json"), receipt.toString());
		}

		void enable(String role, String peerId) {
			haService.save(new HaConfig(role, "192.0.2.100", peerId, "192.0.2.13", "192.0.2.12", "eth1", 24, 251, AUTH_PASS));
		}

		/** 鍵以 prefix 開頭的設定，鍵不含 prefix */
		Map<String, String> settings(String prefix) {
			Map<String, String> values = new TreeMap<>();
			for (Setting row : sql.findAll(Setting.class)) {
				if (row.getKey().startsWith(prefix)) {
					values.put(row.getKey().substring(prefix.length()), row.getValue());
				}
			}
			return values;
		}
	}

	/** 備機與它的 HTTP 端點；reply 是 null 時真的收下並套用，否則由它決定 setAsycPack 的回應 */
	private final class Standby {
		final Machine machine;
		final Remote remote = new Remote();
		final HttpServer server;
		final List<Map<String, String>> forms = new CopyOnWriteArrayList<>();
		volatile Function<Map<String, String>, String> reply;
		volatile String lastReply;
		volatile boolean down;

		Standby(String name) throws IOException {
			machine = new Machine(dir.resolve(name), new Db());
			server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
			server.createContext("/", this::handle);
			server.setExecutor(executor);
			server.start();
			standbys.add(this);
			remote.setProtocol("http");
			remote.setIp("127.0.0.1");
			remote.setPort(server.getAddress().getPort());
			remote.setCreditKey(CREDIT_KEY);
			primary.sql.insertOrUpdate(remote);
			pairWith(primary);
		}

		void pairWith(Machine master) {
			machine.enable("backup", null);
			machine.settings.set("ha.peerNodeId", master.sync.ensureNodeId());
			master.enable("master", id());
			usePairKey(master);
		}

		/** 啟用中的新配對：主機存著備機的位址與專用授權 */
		void usePairKey(Machine master) {
			master.settings.set("ha.peerIp", remote.getIp());
			master.settings.set("ha.peerProtocol", remote.getProtocol());
			master.settings.set("ha.peerPort", String.valueOf(remote.getPort()));
			master.settings.set("ha.pairKey", PAIR_KEY);
		}

		String id() {
			return remote.getId();
		}

		private void handle(HttpExchange exchange) throws IOException {
			try (exchange) {
				Map<String, String> form = form(new String(exchange.getRequestBody().readAllBytes(), UTF_8));
				if (down) {
					exchange.sendResponseHeaders(503, -1);
					return;
				}
				byte[] bytes = answer(exchange.getRequestURI().getPath(), form).getBytes(UTF_8);
				exchange.sendResponseHeaders(200, bytes.length);
				exchange.getResponseBody().write(bytes);
			}
		}

		private String answer(String path, Map<String, String> form) throws IOException {
			switch (path) {
				case "/adminPage/remote/version":
					return "{\"version\":\"stub\"}";
				case "/adminPage/remote/ha/release":
					return "{\"success\":true,\"obj\":{\"released\":true}}";
				case "/adminPage/remote/ha/syncState":
					FakeContext state = login(path, form);
					try {
						machine.ha.syncState(form.get("sourceId"));
						return state.outputText();
					} finally {
						ContextHolder.currentRemove();
					}
				case "/adminPage/remote/setAsycPack":
					forms.add(form);
					Function<Map<String, String>, String> custom = reply;
					lastReply = custom == null ? receive(path, form) : custom.apply(form);
					return lastReply;
				default:
					throw new IOException("unexpected path " + path);
			}
		}

		private String receive(String path, Map<String, String> form) throws IOException {
			login(path, form);
			try {
				return JSON.writeValueAsString(machine.remotes.setAsycPack(form.get("json"), form.get("adminName")));
			} finally {
				ContextHolder.currentRemove();
			}
		}

		/** 最近一次回執裡的 apply */
		JsonNode applied() throws IOException {
			return JSON.readTree(lastReply).path("obj").path("apply");
		}
	}

	@TempDir
	Path dir;

	private final ExecutorService executor = Executors.newCachedThreadPool();
	private final List<Standby> standbys = new ArrayList<>();
	/** 放掉故意不回的連線 */
	private final CountDownLatch replyNow = new CountDownLatch(1);
	private final Db db = new Db();
	private final ScheduleTask task = new ScheduleTask();
	private Machine primary;
	private Standby b;

	@BeforeEach
	void setUp() throws IOException {
		primary = new Machine(dir.resolve("primary"), db);
		b = new Standby("standby");
		ReflectUtil.setFieldValue(task, "sqlHelper", db);
		ReflectUtil.setFieldValue(task, "settingService", primary.settings);
		ReflectUtil.setFieldValue(task, "haService", primary.haService);
		ReflectUtil.setFieldValue(task, "haSyncService", primary.sync);
		ReflectUtil.setFieldValue(task, "haPeerService", primary.peers);
		// 都是已經有專用授權的配對；換授權在 HaRekeyServiceTest
		ReflectUtil.setFieldValue(task, "haRekeyService", new HaRekeyService() {
			@Override
			public Round run() {
				return Round.READY;
			}
		});
		// 這裡只看續期推送；9 類的補送在 HaAutoSyncServiceTest
		ReflectUtil.setFieldValue(task, "haAutoSyncService", new HaAutoSyncService() {
			@Override
			public void retry() {
			}
		});
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		replyNow.countDown();
		standbys.forEach(standby -> standby.server.stop(0));
		executor.shutdownNow();
	}

	// ---- 待推清單 ----

	@Test
	void retry_deletedTargetDropped_otherPushed() {
		Cert x = failedPush("x.test");
		Cert y = cert("y.test");
		delete(x);

		assertTrue(push(y));
		assertCleared();
		assertEquals(1, b.forms.size());
		assertStandbyHas(y);
	}

	/** E-1004：新配對沒有節點那一列，推送帶主備授權 */
	@Test
	void push_newPair_usesThePairKey() {
		String id = b.id();
		primary.settings.set("ha.peerIp", "127.0.0.1");
		primary.settings.set("ha.peerProtocol", "http");
		primary.settings.set("ha.peerPort", String.valueOf(b.remote.getPort()));
		primary.settings.set("ha.pairKey", "pair-key-1004");
		primary.sql.deleteById(id, Remote.class);

		Cert x = cert("x.test");
		assertTrue(push(x));
		assertCleared();
		assertStandbyHas(x);
		assertEquals("pair-key-1004", b.forms.get(0).get("haKey"));
		assertFalse(b.forms.get(0).containsKey("creditKey"));
	}

	/** E-1010：沒有專用授權，或授權還沒換完：續期當下與重試都不推，清單留著，也不算失敗；放行後推 */
	@Test
	void push_notReady_keptUntilReady() {
		Cert x = cert("x.test");
		for (String key : List.of("ha.pairKey", "ha.rekey")) {
			b.forms.clear();
			if ("ha.rekey".equals(key)) {
				primary.settings.set(key, "unconfirmed");
			} else {
				primary.settings.remove(key);
			}
			try (LogCapture log = LogCapture.attach(HaSyncService.class)) {
				assertFalse(push(x), key);
				assertFalse(retry(), key);
				assertEquals(List.of(), log.messages(), key);
			}
			assertPending(x);
			assertEquals(0, b.forms.size(), key);
			assertEquals(Map.of(), primary.settings(APPLY_PENDING), key);

			primary.settings.remove("ha.rekey");
			b.usePairKey(primary);
			assertTrue(retry(), key);
			assertCleared();
			assertEquals(1, b.forms.size(), key);
		}
	}

	/** 還不能推時不管備機連不連得到，都不算失敗 */
	@Test
	void push_notReady_unreachableIsNotAFailure() throws IOException {
		try (ServerSocket closed = new ServerSocket(0)) {
			primary.settings.set("ha.peerPort", String.valueOf(closed.getLocalPort()));
		}
		primary.settings.set("ha.rekey", "unconfirmed");
		Cert cert = cert("a.test");
		try (LogCapture log = LogCapture.attach(HaSyncService.class)) {
			assertFalse(push(cert));
			assertFalse(retry());
			assertEquals(List.of(), log.messages());
		}
		assertPending(cert);
		assertEquals(Map.of(), primary.settings(APPLY_PENDING));
	}

	/** 問過備機、還沒送出之前條件變了也不送 */
	@Test
	void push_notReadyMeanwhile_notSent() {
		Cert x = cert("x.test");
		primary.certs.onPack = () -> primary.settings.set("ha.rekey", "unconfirmed");
		assertNotSent(x);
		primary.certs.onPack = () -> {
		};
		primary.settings.remove("ha.rekey");
		assertTrue(retry());
		assertStandbyHas(x);
	}

	/** E-1004：讀完主備設定之後換了配對，不可以送給新的對方 */
	@Test
	void push_peerChangedMeanwhile_notSent() {
		Remote other = new Remote();
		other.setId(UUID.randomUUID().toString());
		other.setProtocol(b.remote.getProtocol());
		other.setIp(b.remote.getIp());
		other.setPort(b.remote.getPort());
		other.setCreditKey(b.remote.getCreditKey());
		primary.sync.haPeerService = new HaPeerService() {
			@Override
			public Remote peer() {
				return other;
			}

			@Override
			public boolean syncReady() {
				return true;
			}
		};
		assertNotSent(cert("x.test"));
	}

	@Test
	void retry_targetMissingFile_keptPending() throws IOException {
		Cert x = failedPush("x.test");
		Files.delete(Path.of(x.getPem()));

		assertFalse(retry());
		assertPending(x);
		Cert y = cert("y.test");
		assertFalse(push(y));
		assertPending(x, y);
		assertEquals(0, b.forms.size());
	}

	@Test
	void retry_lookupFails_notTreatedAsDeleted() {
		Cert x = failedPush("x.test");
		delete(x);
		db.certCountFails = true;

		try (LogCapture log = LogCapture.attach(HaSyncService.class)) {
			assertFalse(retry());
			assertFalse(retry());
			assertEquals(List.of("Certificate push to the standby not confirmed (IllegalStateException)"), log.messages());
		}
		assertPending(x);
		assertEquals(0, b.forms.size());
	}

	@Test
	void retry_nullButRowExists_keptAndRetried() {
		Cert x = failedPush("x.test");
		Cert y = cert("y.test");
		db.hidden.add(x.getId());

		assertFalse(push(y));
		assertPending(x, y);
		assertEquals(0, b.forms.size());

		db.hidden.clear();
		assertTrue(retry());
		assertCleared();
		assertStandbyHas(x);
		assertStandbyHas(y);

		// 同樣是 null，但真的沒有資料列
		Cert z = failedPush("z.test");
		int sent = b.forms.size();
		delete(z);
		assertFalse(retry());
		assertCleared();
		assertEquals(sent, b.forms.size());
	}

	/** 計數讀不出來時也是 0，不可以把還在的憑證當成已刪除 */
	@Test
	void retry_countUnreadable_keptAndRetried() {
		Cert x = failedPush("x.test");
		Cert y = failedPush("y.test");
		db.hidden.add(x.getId());
		delete(y);
		db.countUnreadable = true;

		assertFalse(retry());
		assertPending(x, y);
		assertEquals(0, b.forms.size());

		db.countUnreadable = false;
		db.hidden.clear();
		assertTrue(retry());
		assertCleared();
		assertStandbyHas(x);
		assertEquals(1, b.forms.size());
	}

	@Test
	void retry_allDeleted_clearsFlagNoSend() {
		delete(failedPush("x.test"));
		delete(failedPush("y.test"));
		int packs = primary.certs.packs;

		assertFalse(retry());
		assertCleared();
		assertEquals(0, b.forms.size());
		assertEquals(packs, primary.certs.packs);
	}

	/** 清單清空之後，新的清單就算因為同樣的原因失敗也要記 log */
	@Test
	void retry_listEmptied_sameReasonLoggedAgain() {
		String message = "Certificate push to the standby not confirmed (the peer is unreachable)";
		Cert x = failedPush("x.test");
		Cert y = cert("y.test");
		b.down = true;
		try (LogCapture log = LogCapture.attach(HaSyncService.class)) {
			assertFalse(retry());
			assertFalse(retry());
			assertEquals(List.of(message), log.messages());

			delete(x);
			assertFalse(retry());
			assertCleared();
			queued(y);
			assertFalse(retry());
			assertEquals(List.of(message, message), log.messages(), "憑證全刪之後");

			primary.haService.clear();
			b.pairWith(primary);
			assertFalse(retry());
			queued(y);
			assertFalse(retry());
			assertFalse(retry());
			assertEquals(List.of(message, message, message), log.messages(), "停用之後");
		}
	}

	@Test
	void retry_afterDisableAndRepair_onlyNewTarget() throws IOException {
		Cert x = failedPush("x.test");
		b.down = false;
		login("/adminPage/remote/ha/disable", Map.of());
		assertTrue(primary.ha.disable().isSuccess());
		ContextHolder.currentRemove();
		assertNull(primary.haService.load());
		assertCleared();

		Standby c = new Standby("other");
		// X 缺檔：還在清單裡的話這次就送不出去
		Files.delete(Path.of(x.getKey()));
		Cert y = cert("y.test");
		assertTrue(push(y));
		assertCleared();
		assertEquals(0, b.forms.size());
		assertEquals(1, c.forms.size());
		assertEquals(Map.of(), primary.settings(BASELINE + b.id() + "."));
		assertEquals(Set.of("cert"), primary.settings(BASELINE + c.id() + ".").keySet());
	}

	@Test
	void haConfigCheck_nullUsesRecordedIds() throws IOException {
		Cert x = failedPush("x.test");
		// 手動上傳的憑證放在另一個目錄，走同一條路
		Cert y = cert("y.test", "cert/y.test/");
		assertFalse(pushWhileDown(y));
		byte[] key = Files.readAllBytes(Path.of(y.getKey()));
		Files.delete(Path.of(y.getKey()));

		task.haConfigCheck();
		assertPending(x, y);
		assertEquals(0, b.forms.size(), "清單裡的 Y 缺檔");

		Files.write(Path.of(y.getKey()), key);
		task.haConfigCheck();
		assertCleared();
		assertEquals(1, b.forms.size());
		assertStandbyHas(x);
		assertStandbyHas(y);
	}

	/** 真的資料庫驅動：COUNT 讀得出 0 與 1，兩鍵在真的交易裡寫入與刪除 */
	@Test
	void count_realDriver_zeroAndOneRow() throws Exception {
		try (SqliteSqlHelper sqlite = new SqliteSqlHelper(Cert.class, CertCode.class, Setting.class, Remote.class)) {
			Machine real = new Machine(dir.resolve("sqlite"), sqlite);
			real.settings.jdbcTemplate = (JdbcTemplate) ReflectUtil.getFieldValue(sqlite, "jdbcTemplate");
			b.remote.setId(null);
			sqlite.insertOrUpdate(b.remote);
			real.enable("master", b.id());
			b.usePairKey(real);
			Cert gone = cert(real, "gone.test", ".acme.sh/gone.test/");
			Cert kept = cert(real, "kept.test", ".acme.sh/kept.test/");
			for (Cert cert : List.of(gone, kept)) {
				assertEquals(Long.valueOf(1), sqlite.findCountByQuery(new ConditionAndWrapper().eq("id", cert.getId()), Cert.class));
			}
			b.down = true;
			assertFalse(real.sync.pushCertToPeer(gone.getId()));
			assertFalse(real.sync.pushCertToPeer(kept.getId()));
			assertEquals(gone.getId() + "," + kept.getId(), real.settings.get(IDS));
			b.down = false;

			sqlite.deleteById(gone.getId(), Cert.class);
			assertEquals(Long.valueOf(0), sqlite.findCountByQuery(new ConditionAndWrapper().eq("id", gone.getId()), Cert.class));
			Files.delete(Path.of(kept.getKey()));
			assertFalse(real.sync.pushCertToPeer(null));
			assertEquals(kept.getId(), real.settings.get(IDS), "刪掉的拿掉，還在的留著");
			assertEquals("true", real.settings.get(FLAG));
			assertEquals(0, b.forms.size());

			write(kept, "new");
			b.reply = form -> receipt(form, APPLY_OK, "true");
			assertTrue(real.sync.pushCertToPeer(null));
			assertEquals(Map.of(), real.settings("ha.certPush"));
			assertEquals(1, b.forms.size());
		}
	}

	// ---- 推送成功 ----

	@Test
	void pushCert_standbyFileEqualsPrimary() throws IOException {
		Cert cert = cert("a.test");
		assertTrue(push(cert));
		byte[] oldPem = Files.readAllBytes(standbyFile(cert.getPem()));
		byte[] oldKey = Files.readAllBytes(standbyFile(cert.getKey()));
		b.machine.conf.steps.clear();

		renew(cert, "new");
		assertTrue(push(cert));
		assertStandbyHas(cert);
		assertFalse(Arrays.equals(oldPem, Files.readAllBytes(standbyFile(cert.getPem()))));
		assertFalse(Arrays.equals(oldKey, Files.readAllBytes(standbyFile(cert.getKey()))));
		assertEquals(STEPS, b.machine.conf.steps);
		assertTrue(b.applied().path("ok").booleanValue(), b.lastReply);

		assertCleared();
		Map<String, String> form = b.forms.get(1);
		assertTrue(form.keySet().containsAll(Set.of("haKey", "json", "syncId", "sourceId", "haToken")), form.keySet().toString());
		assertEquals("cert", form.get("syncCategories"));
		assertEquals("true", form.get("haApply"));
		assertEquals(primary.sync.nodeId(), form.get("sourceId"));
		assertFalse(form.toString().contains(AUTH_PASS));
		assertEquals(Map.of("cert", form.get("syncId") + ":" + primary.sync.fingerprint("cert")),
				primary.settings(BASELINE + b.id() + "."));
		assertEquals(Map.of(), primary.settings(APPLY_PENDING));
	}

	@Test
	void pushCert_manualCertOutsideDirs_stillSends() throws IOException {
		Cert manual = new Cert();
		manual.setDomain("manual.test");
		manual.setType(1);
		manual.setPem(dir.resolve("elsewhere/manual.pem").toString());
		manual.setKey(dir.resolve("elsewhere/manual.key").toString());
		db.insertOrUpdate(manual);
		Cert neverIssued = new Cert();
		neverIssued.setDomain("never.test");
		neverIssued.setType(0);
		db.insertOrUpdate(neverIssued);

		Cert cert = cert("a.test");
		assertTrue(push(cert));
		assertCleared();
		assertStandbyHas(cert);
	}

	// ---- 封包不完整，不送 ----

	@Test
	void pushCert_bothZipsEmpty_pendingNotSent() throws IOException {
		Cert cert = cert("a.test");
		Files.delete(Path.of(cert.getPem()));
		Files.delete(Path.of(cert.getKey()));
		assertNotSent(cert);
	}

	@Test
	void pushCert_targetKeyMissing_pendingNotSent() throws IOException {
		Cert cert = cert("a.test");
		Files.delete(Path.of(cert.getKey()));
		assertNotSent(cert);
	}

	@Test
	void pushCert_emptyPack_pendingNotSent() {
		Cert cert = cert("a.test");
		primary.certs.zipLost = true;
		assertNotSent(cert);
	}

	// ---- 送出了但沒有確認 ----

	@Test
	void pushCert_standbyKeepsOldFile_pending() throws IOException {
		keepOldFile();
	}

	@Test
	void haConfigCheck_retryWritesNewFile_clears() throws IOException {
		Cert cert = keepOldFile();
		b.machine.certs.skipWrite = false;

		task.haConfigCheck();
		assertStandbyHas(cert);
		assertEquals(STEPS, b.machine.conf.steps);
		assertCleared();
		assertEquals(Map.of(), primary.settings(APPLY_PENDING));
	}

	@Test
	void pushCert_applyOkButNoFilesOk_pending() {
		b.reply = form -> receipt(form, APPLY_OK, "null");
		assertSentNotConfirmed(cert("a.test"));
	}

	@Test
	void pushCert_standbyWriteSkipped_pending() {
		b.reply = form -> receipt(form, "null", "true");
		assertSentNotConfirmed(cert("a.test"));
	}

	@Test
	void pushCert_reloadFails_pending() throws IOException {
		b.machine.conf.reloadOk = false;
		assertSentNotConfirmed(cert("a.test"));
		assertEquals("reload", b.applied().path("step").textValue());
		assertEquals(MessageArgs.fillArgs(b.machine.messages.get("remoteStr.haReload"), b.machine.messages.get("confStr.reloadFail")),
				b.applied().path("reason").textValue());
		assertEquals(Map.of(primary.sync.nodeId(), "cert=failed"), b.machine.settings(APPLY_PENDING));
	}

	@Test
	void pushCert_noEcho_pending() {
		b.reply = form -> "{\"success\":true}";
		assertSentNotConfirmed(cert("a.test"));
		// 編號或類別對不上也一樣
		for (String obj : List.of("{\"syncId\":\"other\",\"categories\":[\"cert\"],\"apply\":" + APPLY_OK + ",\"filesOk\":true}",
				"{\"syncId\":\"%s\",\"categories\":[\"cert\",\"basic\"],\"apply\":" + APPLY_OK + ",\"filesOk\":true}")) {
			b.reply = form -> "{\"success\":true,\"obj\":" + obj.replace("%s", form.get("syncId")) + "}";
			int sent = b.forms.size();
			assertFalse(retry(), obj);
			assertEquals(sent + 1, b.forms.size(), obj);
			assertEquals("true", primary.settings.get(FLAG), obj);
			assertEquals(Map.of(), primary.settings(BASELINE), obj);
		}
	}

	@Test
	void pushCert_unreachable_pending() throws IOException {
		try (ServerSocket closed = new ServerSocket(0)) {
			primary.settings.set("ha.peerPort", String.valueOf(closed.getLocalPort()));
		}
		Cert cert = cert("a.test");
		try (LogCapture log = LogCapture.attach(HaSyncService.class)) {
			assertFalse(push(cert));
			assertFalse(push(cert));
			assertEquals(2, log.messages().size(), "每次續期的失敗都要記");
			String text = log.messages().toString();
			assertFalse(text.contains(AUTH_PASS) || text.contains(CREDIT_KEY) || text.contains(PAIR_KEY), text);
		}
		assertPending(cert);
		assertEquals(Map.of(b.id(), "cert=failed"), primary.settings(APPLY_PENDING));
		assertEquals(Map.of(), primary.settings(BASELINE));
	}

	/** 備機在途中斷電：連線不會結束，也不可以一直等 */
	@Test
	void pushCert_peerNeverReplies_returnsPending() throws InterruptedException {
		CountDownLatch reached = new CountDownLatch(1);
		b.reply = form -> {
			reached.countDown();
			await(replyNow);
			return receipt(form, APPLY_OK, "true");
		};
		primary.sync.certPushWaitMs = 200;
		Cert cert = cert("a.test");
		assertFalse(push(cert));
		assertPending(cert);
		assertEquals(Map.of(b.id(), "cert=failed"), primary.settings(APPLY_PENDING));
		assertEquals(Map.of(), primary.settings(BASELINE));
		assertTrue(reached.await(20, TimeUnit.SECONDS), "真的送出過");

		// 那條連線還沒結束，下一次照樣能推
		b.reply = null;
		primary.sync.certPushWaitMs = 60_000;
		assertTrue(retry());
		assertCleared();
		assertStandbyHas(cert);
	}

	@Test
	void pushCert_noSharedPassword_pendingNotSent() {
		primary.settings.set("ha.authPass", "");
		assertNotSent(cert("a.test"));
	}

	// ---- 推送途中有變動 ----

	/** 停用或換了配對之後，成功與失敗的結果都不屬於現在這一組 */
	@Test
	void pushCert_disabledWhilePushing_writesNothing() {
		Cert cert = cert("a.test");
		for (String apply : List.of(APPLY_OK, "null")) {
			for (boolean repaired : List.of(false, true)) {
				b.pairWith(primary);
				b.reply = form -> {
					primary.haService.clear();
					if (repaired) {
						primary.enable("master", "another-node");
					}
					return receipt(form, apply, "true");
				};
				assertFalse(push(cert), apply + repaired);
				assertCleared();
				assertEquals(Map.of(), primary.settings(BASELINE), apply + repaired);
				assertEquals(Map.of(), primary.settings(APPLY_PENDING), apply + repaired);
			}
		}
		assertEquals(4, b.forms.size());
	}

	/** 停用落在檢查與記錄之間：不可以留下兩鍵給下一組配對 */
	@Test
	void pushCert_disabledAtRecordWrite_leavesNothing() {
		Cert cert = cert("a.test");
		for (boolean repaired : List.of(false, true)) {
			b.pairWith(primary);
			primary.beforeIdsWrite = () -> leavePair(repaired);
			assertFalse(push(cert));
			assertNull(primary.beforeIdsWrite, "真的在寫入那一刻停用");
			assertCleared();
		}
		assertEquals(0, b.forms.size());

		// 新配對自己記下的照常留著
		assertFalse(push(cert));
		assertPending(cert);
	}

	/** 停用落在檢查與推送完成的寫入之間；還有別張待推，所以寫的是剩下的清單 */
	@Test
	void pushCert_disabledAtResultWrite_leavesNothing() {
		Cert cert = cert("a.test");
		Cert other = cert("b.test");
		for (boolean repaired : List.of(false, true)) {
			b.pairWith(primary);
			b.reply = form -> {
				push(other);
				primary.beforeIdsWrite = () -> leavePair(repaired);
				return receipt(form, APPLY_OK, "true");
			};
			assertFalse(push(cert));
			assertNull(primary.beforeIdsWrite, "真的在寫入那一刻停用");
			assertCleared();
		}
		assertEquals(2, b.forms.size());
	}

	/** 推送途中換了配對，新配對也已經記下自己的清單：舊推送回來時不可以刪掉它 */
	@Test
	void pushCert_repairedAndRecordedWhilePushing_keepsNewList() {
		Cert cert = cert("a.test");
		Cert other = cert("b.test");
		for (String apply : List.of(APPLY_OK, "null")) {
			primary.haService.clear();
			b.pairWith(primary);
			b.reply = form -> {
				leavePair(true);
				push(other);
				return receipt(form, apply, "true");
			};
			assertFalse(push(cert), apply);
			assertPending(other);
		}
		assertEquals(2, b.forms.size());
	}

	/** 備機收到的是舊的那一次；途中又續期的，以及途中新加的都要留著 */
	@Test
	void pushCert_renewedWhilePushing_keptPending() {
		Cert cert = cert("a.test");
		Cert other = cert("b.test");
		List<Boolean> during = new CopyOnWriteArrayList<>();
		b.reply = form -> {
			renew(cert, "newer");
			// 不等前一個推送，否則會互相等
			during.add(push(cert));
			during.add(push(other));
			return receipt(form, APPLY_OK, "true");
		};
		assertTrue(push(cert));
		assertEquals(List.of(false, false), during);
		assertPending(cert, other);
		assertEquals(1, b.forms.size());

		b.reply = null;
		assertTrue(retry());
		assertCleared();
		assertStandbyHas(cert);
		assertStandbyHas(other);
	}

	@Test
	void pushCert_notActiveMaster_recordsNothing() {
		Cert cert = cert("a.test");
		primary.enable("backup", null);
		assertFalse(push(cert));
		primary.haService.clear();
		assertFalse(push(cert));
		assertCleared();
		assertEquals(0, b.forms.size());
	}

	// ---- 定期判斷 ----

	@Test
	void haConfigCheck_pending_retriesAndClears() {
		Cert cert = cert("a.test");
		synced(HaSyncService.CATEGORIES);
		task.haConfigCheck();
		assertEquals("same", primary.settings.get("ha.configSame"));

		renew(cert, "new");
		assertFalse(pushWhileDown(cert));
		assertPending(cert);
		b.down = true;
		int packs = primary.certs.packs;
		try (LogCapture log = LogCapture.attach(HaSyncService.class); LogCapture remoteLog = LogCapture.attach(RemoteController.class)) {
			for (int i = 0; i < 3; i++) {
				task.haConfigCheck();
				assertPending(cert);
				assertEquals("different", primary.settings.get("ha.configSame"));
			}
			assertEquals(List.of("Certificate push to the standby not confirmed (the peer is unreachable)"), log.messages(),
					"每 30 秒一次，原因沒變就不再記");
			assertEquals(List.of(), remoteLog.messages());
		}
		assertEquals(packs, primary.certs.packs, "連不到時不打包");

		b.down = false;
		task.haConfigCheck();
		assertCleared();
		assertEquals("same", primary.settings.get("ha.configSame"));
		assertEquals(1, b.forms.size());
		assertStandbyHas(cert);
		task.haConfigCheck();
		assertEquals(1, b.forms.size(), "推成功後不再推");
	}

	@Test
	void haConfigCheck_retryOk_otherCategoryStillDifferent() {
		Cert cert = cert("a.test");
		synced(HaSyncService.CATEGORIES);
		renew(cert, "new");
		assertFalse(pushWhileDown(cert));
		DenyAllow denyAllow = new DenyAllow();
		denyAllow.setName("d1");
		denyAllow.setIp("192.0.2.1");
		db.insertOrUpdate(denyAllow);

		task.haConfigCheck();
		assertCleared();
		assertEquals("different", primary.settings.get("ha.configSame"));

		synced(List.of("denyAllow"));
		task.haConfigCheck();
		assertEquals("same", primary.settings.get("ha.configSame"));
	}

	/** 推送途中停用：判斷的結果也不可以寫回 */
	@Test
	void haConfigCheck_disabledWhilePushing_writesNothing() {
		failedPush("a.test");
		b.reply = form -> {
			primary.haService.clear();
			return receipt(form, APPLY_OK, "true");
		};
		task.haConfigCheck();
		assertEquals(1, b.forms.size());
		assertEquals(Map.of(), primary.settings("ha.config"));
	}

	// ---- 共用 ----

	/** 備機沒有把新檔寫進去，舊憑證還在，三步的替身一被呼叫就會成功 */
	private Cert keepOldFile() throws IOException {
		Cert cert = cert("a.test");
		assertTrue(push(cert));
		byte[] old = Files.readAllBytes(standbyFile(cert.getPem()));
		Map<String, String> baseline = primary.settings(BASELINE);
		assertEquals(1, baseline.size());
		b.machine.conf.steps.clear();
		b.machine.certs.skipWrite = true;

		renew(cert, "new");
		assertFalse(push(cert));
		assertArrayEquals(old, Files.readAllBytes(standbyFile(cert.getPem())));
		assertNotEquals(new String(old, UTF_8), Files.readString(Path.of(cert.getPem())));
		assertEquals(List.of(), b.machine.conf.steps);
		assertEquals("files", b.applied().path("step").textValue());
		assertFalse(b.applied().path("ok").booleanValue());
		assertPending(cert);
		assertEquals(baseline, primary.settings(BASELINE), "沒有提交基準");
		assertEquals(Map.of(b.id(), "cert=failed"), primary.settings(APPLY_PENDING));
		return cert;
	}

	private void assertNotSent(Cert cert) {
		assertFalse(push(cert));
		assertPending(cert);
		assertEquals(0, b.forms.size());
		assertEquals(Map.of(), primary.settings(BASELINE));
		assertEquals(Map.of(), primary.settings(APPLY_PENDING), "沒有送出，備機沒有變動");
	}

	private void assertSentNotConfirmed(Cert cert) {
		assertFalse(push(cert));
		assertPending(cert);
		assertEquals(1, b.forms.size());
		assertEquals(Map.of(), primary.settings(BASELINE));
		assertEquals(Map.of(b.id(), "cert=failed"), primary.settings(APPLY_PENDING));
	}

	private void assertPending(Cert... certs) {
		assertEquals("true", primary.settings.get(FLAG));
		assertEquals(String.join(",", Arrays.stream(certs).map(Cert::getId).toList()), primary.settings.get(IDS));
	}

	/** 兩鍵一起清掉 */
	private void assertCleared() {
		assertEquals(Map.of(), primary.settings("ha.certPush"));
	}

	private void assertStandbyHas(Cert cert) {
		try {
			for (String name : List.of(cert.getPem(), cert.getKey())) {
				assertArrayEquals(Files.readAllBytes(Path.of(name)), Files.readAllBytes(standbyFile(name)), name);
			}
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}

	/** 主機的檔案在備機上的同一個位置 */
	private Path standbyFile(String name) {
		return b.machine.home.resolve(primary.home.relativize(Path.of(name)));
	}

	private boolean push(Cert cert) {
		return primary.sync.pushCertToPeer(cert.getId());
	}

	private boolean retry() {
		return primary.sync.pushCertToPeer(null);
	}

	/** 停用；repaired 時接著和另一台配對 */
	private void leavePair(boolean repaired) {
		primary.haService.clear();
		if (repaired) {
			primary.enable("master", "another-node");
		}
	}

	/** 已經記進清單、但還沒試著推過，等同續期時另一個推送還在進行 */
	private void queued(Cert cert) {
		primary.settings.applyChanges(Map.of(FLAG, "true", IDS, cert.getId()), Set.of());
	}

	private boolean pushWhileDown(Cert cert) {
		b.down = true;
		try {
			return push(cert);
		} finally {
			b.down = false;
		}
	}

	/** 一張推過但備機連不到的憑證；之後備機恢復 */
	private Cert failedPush(String domain) {
		Cert cert = cert(domain);
		assertFalse(pushWhileDown(cert));
		assertEquals("true", primary.settings.get(FLAG));
		return cert;
	}

	private void delete(Cert cert) {
		db.deleteById(cert.getId(), Cert.class);
	}

	private Cert cert(String domain) {
		return cert(domain, ".acme.sh/" + domain + "/");
	}

	private Cert cert(String domain, String folder) {
		return cert(primary, domain, folder);
	}

	private static Cert cert(Machine machine, String domain, String folder) {
		Cert cert = new Cert();
		cert.setDomain(domain);
		cert.setType(0);
		cert.setMakeTime(1L);
		cert.setPem(machine.home.resolve(folder + "fullchain.cer").toString());
		cert.setKey(machine.home.resolve(folder + domain + ".key").toString());
		machine.sql.insertOrUpdate(cert);
		write(cert, "old");
		return cert;
	}

	private void renew(Cert cert, String content) {
		write(cert, content);
		cert.setMakeTime(cert.getMakeTime() + 1);
		db.updateById(cert);
	}

	/** 內容是假文字，不是真的憑證或私鑰 */
	private static void write(Cert cert, String content) {
		try {
			Files.createDirectories(Path.of(cert.getPem()).getParent());
			Files.writeString(Path.of(cert.getPem()), "pem " + cert.getDomain() + " " + content);
			Files.writeString(Path.of(cert.getKey()), "key " + cert.getDomain() + " " + content);
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}

	/** 這幾類兩台都同步過、之後沒有改過 */
	private void synced(List<String> categories) {
		String syncId = UUID.randomUUID().toString();
		primary.sync.commitSource(b.id(), syncId, primary.sync.fingerprints(categories));
		b.machine.sync.commitSelf(syncId, categories);
	}

	private static String receipt(Map<String, String> form, String apply, String filesOk) {
		return "{\"success\":true,\"obj\":{\"syncId\":\"" + form.get("syncId") + "\",\"categories\":[\"cert\"],\"apply\":" + apply
				+ ",\"filesOk\":" + filesOk + "}}";
	}

	private static void await(CountDownLatch latch) {
		try {
			latch.await(60, TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}

	/** 以超管身分呼叫端點；用完要 currentRemove */
	private static FakeContext login(String path, Map<String, String> params) {
		Admin admin = new Admin();
		admin.setName("admin");
		admin.setType(0);
		FakeContext context = new FakeContext(path).method("POST").session("admin", admin);
		params.forEach(context::param);
		ContextHolder.currentSet(context);
		return context;
	}

	private static Map<String, String> form(String body) {
		Map<String, String> form = new HashMap<>();
		for (String pair : body.split("&")) {
			String[] parts = pair.split("=", 2);
			if (parts.length == 2) {
				form.put(URLDecoder.decode(parts[0], UTF_8), URLDecoder.decode(parts[1], UTF_8));
			}
		}
		return form;
	}
}
