package com.cym.service;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.AppFilter;
import com.cym.config.HaPortGuard;
import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.controller.adminPage.HaController;
import com.cym.controller.adminPage.LoginController;
import com.cym.controller.adminPage.RemoteController;
import com.cym.ext.GeoipDbInfo;
import com.cym.ext.HaConfig;
import com.cym.model.Admin;
import com.cym.model.Credit;
import com.cym.model.DenyAllow;
import com.cym.model.Remote;
import com.cym.service.HaRekeyService.Round;
import com.cym.task.ScheduleTask;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.crypto.digest.DigestUtil;
import cn.hutool.http.HttpRequest;
import cn.hutool.http.HttpResponse;
import cn.hutool.json.JSONUtil;

/**
 * E-1018：升級前用節點啟用的配對換成專用授權。兩台各有自己的資料庫與真的服務，主機經真的 HTTP 呼叫，
 * 備機端先經真的 AppFilter 與 HaPortGuard 才到控制器；只有連線的來源位址是替身給的。
 * 授權與密碼一律只比相不相同，不放進失敗訊息。
 */
class HaRekeyServiceTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String VERSION = "/adminPage/remote/version";
	private static final String REKEY = "/adminPage/remote/ha/rekey";
	private static final String RENEW = "/adminPage/login/renewCredit";
	private static final String RELEASE = "/adminPage/remote/ha/release";
	private static final String SYNC_STATE = "/adminPage/remote/ha/syncState";
	private static final String APPLY_CONF = "/adminPage/remote/ha/applyConf";
	private static final String DATA = "/adminPage/remote/setAsycPack";
	/** 從頭到尾順利的一輪 */
	private static final List<String> WHOLE_ROUND = List.of(VERSION, REKEY, VERSION, DATA);

	private static final String CURRENT = "9.9.9";
	private static final String PRIMARY_IP = "192.0.2.11";
	/** 主機真的要連得到，所以備機的位址是本機 */
	private static final String STANDBY_IP = "127.0.0.1";
	private static final String VIP = "192.0.2.100";
	/** keepalived 只收 8 個英數字，fixturePass 的值不合格，所以取它的雜湊 */
	private static final String AUTH_PASS = authPass("ha-auth");
	private static final String PAUSED_VERSION = "remoteStr.haVersion";
	private static final String PAUSED_EXPIRED = "remoteStr.haRekeyExpired";

	/** 一次請求出的狀況 */
	private enum Fault {
		NONE,
		/** 備機沒有收到 */
		LOST_REQUEST,
		/** 備機處理完了，回應沒有送到 */
		LOST_REPLY,
		/** 超過主機的逾時還沒有回應 */
		HANG,
		/** 備機換回沒有這個端點的舊版 */
		NOT_FOUND
	}

	/** reached 是有沒有通過 AppFilter 到達控制器 */
	private record Answer(int status, String location, String body, boolean reached) {
		boolean success() throws IOException {
			return reached && JSON.readTree(body).path("success").booleanValue();
		}

		/** 續期的回應有新的 creditKey，不印內容 */
		@Override
		public String toString() {
			return "Answer[status=" + status + ", location=" + location + ", bodyLength=" + body.length() + ", reached=" + reached + "]";
		}
	}

	private static final class Db extends InMemorySqlHelper {
		@Override
		public <T> void insertAll(List<T> list) {
			list.forEach(this::insertOrUpdate);
		}
	}

	/** 一台 nginxWebUI；同一個資料庫與 home 再建一次就是重新啟動 */
	private static final class Machine {
		final Path home;
		final Db sql;
		final SettingService settings = new SettingService();
		final MessageUtils messages = TestMessages.load();
		final VersionConfig version = new VersionConfig();
		final CreditService credits = new CreditService();
		final AdminService admins = new AdminService();
		final HaPortGuard guard = new HaPortGuard();
		final HaPeerService peers = new HaPeerService();
		final HaRequestService requests = new HaRequestService();
		final HaSyncService sync = new HaSyncService();
		final ConfService conf = new ConfService();
		final HaRekeyService rekey = new HaRekeyService();
		final HaController controller = new HaController();
		final RemoteController remotes = new RemoteController();
		final LoginController login = new LoginController();
		final ScheduleTask task = new ScheduleTask();
		final AppFilter filter = new AppFilter();
		/** 開著時設定檔一刪掉就回執 VIP 已放掉，代替 keepalived 服務 */
		boolean keepalivedUp = true;
		final HaService ha = new HaService() {
			@Override
			public void removeConf() throws IOException {
				super.removeConf();
				if (keepalivedUp) {
					answerRelease();
				}
			}
		};

		Machine(Path home, Db sql) {
			this.home = home;
			this.sql = sql;
			version.currentVersion = CURRENT;
			HomeConfig homeConfig = new HomeConfig();
			homeConfig.home = home + "/";
			messages.setSettingService(settings);
			GeoipService geoip = new GeoipService() {
				@Override
				public List<GeoipDbInfo> getDbInfos() {
					return List.of();
				}
			};
			inject(settings, Map.of("sqlHelper", sql));
			inject(credits, Map.of("sqlHelper", sql));
			inject(admins, Map.of("sqlHelper", sql, "creditService", credits));
			inject(guard, Map.of("settingService", settings));
			inject(ha, Map.of("homeConfig", homeConfig, "settingService", settings, "versionConfig", version, "haPortGuard", guard));
			inject(requests, Map.of("settingService", settings, "haService", ha, "m", messages));
			inject(peers, Map.of("sqlHelper", sql, "settingService", settings, "haRequestService", requests));
			inject(conf, Map.of("sqlHelper", sql, "homeConfig", homeConfig));
			inject(sync, Map.of("sqlHelper", sql, "settingService", settings, "haService", ha, "homeConfig", homeConfig, "m", messages,
					"confService", conf, "haPeerService", peers));
			inject(rekey, Map.of("sqlHelper", sql, "settingService", settings, "haService", ha, "haPeerService", peers,
					"creditService", credits, "versionConfig", version, "m", messages));
			inject(controller, Map.of("sqlHelper", sql, "adminService", admins, "m", messages, "settingService", settings,
					"haService", ha, "haPeerService", peers, "haRequestService", requests, "haRekeyService", rekey, "versionConfig",
					version));
			inject(remotes, Map.of("sqlHelper", sql, "adminService", admins, "m", messages, "settingService", settings, "haService",
					ha, "haSyncService", sync, "haPeerService", peers, "homeConfig", homeConfig, "confService", conf));
			inject(login, Map.of("sqlHelper", sql, "m", messages, "creditService", credits));
			inject(task, Map.of("sqlHelper", sql, "settingService", settings, "haService", ha, "haSyncService", sync, "haPeerService",
					peers, "haRekeyService", rekey));
			inject(filter, Map.of("adminService", admins, "m", messages, "creditService", credits, "projectName", "nginxWebUI",
					"versionConfig", version, "settingService", settings, "sqlHelper", sql, "haPeerService", peers, "haPortGuard", guard,
					"geoipService", geoip));
		}

		private static void inject(Object target, Map<String, Object> fields) {
			fields.forEach((name, value) -> ReflectUtil.setFieldValue(target, name, value));
		}

		/** 回執沿用請求的 id、vip、time，只加上 VIP 已不在網卡上 */
		private void answerRelease() throws IOException {
			ObjectNode receipt = (ObjectNode) JSON.readTree(Files.readString(home.resolve("ha/release.req")));
			receipt.put("held", false);
			Files.writeString(home.resolve("ha/released.json"), receipt.toString());
		}

		/** 升級前的啟用：設定與 keepalived 設定檔都寫好，沒有專用授權 */
		void enable(String role, String peerId, String peerIp, String selfIp, String authPass) throws IOException {
			HaConfig config = new HaConfig(role, VIP, peerId, peerIp, selfIp, "eth1", 24, 251, authPass);
			ha.writeConf(config);
			ha.save(config);
		}

		/** VIP 用到的設定與設定檔；裡面有密碼，只可以比相不相同 */
		String vipState() throws IOException {
			StringBuilder state = new StringBuilder();
			for (String key : List.of("ha.enabled", "ha.role", "ha.vip", "ha.peerIp", "ha.selfIp", "ha.interface", "ha.routerId",
					"ha.authPass")) {
				state.append(key).append('=').append(settings.get(key)).append('\n');
			}
			return state.append(Files.readString(home.resolve("ha/keepalived.conf"))).toString();
		}

		/** 換授權做到哪一步，不含授權；沒有在換是 null */
		String progress() {
			HaPeerService.Rekey progress = peers.rekey();
			return progress == null ? null : progress.step().name();
		}

		void expireCredits() {
			for (Credit credit : sql.findAll(Credit.class)) {
				credit.setExpireTime(1L);
				sql.insertOrUpdate(credit);
			}
		}
	}

	@TempDir
	Path dir;

	private final ExecutorService executor = Executors.newCachedThreadPool();
	private final CountDownLatch replyNow = new CountDownLatch(1);
	/** 主機送到備機的請求，依序；每輪都會問的 syncState 不算 */
	private final List<String> received = new CopyOnWriteArrayList<>();
	private final Map<String, Queue<Fault>> faults = new ConcurrentHashMap<>();
	/** 備機處理完這個路徑、主機收到回應之前做一次 */
	private final Map<String, Runnable> beforeReply = new ConcurrentHashMap<>();
	/** AppFilter 會吃掉例外，所以另外記下來 */
	private final List<Throwable> unexpected = new CopyOnWriteArrayList<>();
	private final Admin superAdmin = new Admin();
	private final Remote node = new Remote();
	private HttpServer server;
	private volatile Machine primary;
	private volatile Machine standby;
	private String primaryVip;
	private String standbyVip;
	/** 第一次同步的結果；false 是備機沒有全部收下 */
	private volatile boolean syncOk = true;
	/** 接下來幾次同步各停在哪一步；沒有了就看 syncOk */
	private final Queue<String> failedSteps = new ConcurrentLinkedQueue<>();
	/** 一般補送被呼叫的次數 */
	private final AtomicInteger retries = new AtomicInteger();

	@BeforeEach
	void setUp() throws IOException {
		server = HttpServer.create(new InetSocketAddress(STANDBY_IP, 0), 0);
		server.createContext("/", this::handle);
		server.setExecutor(executor);
		server.start();

		superAdmin.setName("root");
		superAdmin.setType(0);
		standby = new Machine(dir.resolve("standby"), new Db());
		standby.sql.insertOrUpdate(superAdmin);
		primary = new Machine(dir.resolve("primary"), new Db());
		useAutoSync();
		node.setProtocol("http");
		node.setIp(STANDBY_IP);
		node.setPort(server.getAddress().getPort());
		node.setCreditKey(standby.credits.make(superAdmin.getId()));
		primary.sql.insertOrUpdate(node);
		primary.enable("master", node.getId(), STANDBY_IP, PRIMARY_IP, AUTH_PASS);
		standby.enable("backup", null, PRIMARY_IP, STANDBY_IP, AUTH_PASS);
		standby.settings.set("ha.peerNodeId", primary.sync.ensureNodeId());
		// 主機有一筆備機沒有的資料
		primary.sql.insertOrUpdate(denyAllow("from-primary"));
		primaryVip = primary.vipState();
		standbyVip = standby.vipState();
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		replyNow.countDown();
		server.stop(0);
		executor.shutdownNow();
		assertEquals(List.of(), unexpected.stream().map(e -> e.getClass().getName()).toList(), "備機端不該有例外");
	}

	@Test
	void sameVersion_replacesTheKeyAndSyncsOnce() throws Exception {
		try (LogCapture log = LogCapture.attach(HaRekeyService.class)) {
			tick();
			assertEquals(WHOLE_ROUND, takeReceived());
			assertReplaced();
			String key = primary.settings.get("ha.pairKey");
			assertEquals(1, log.messages().size());
			assertFalse(log.messages().get(0).contains(key), "log 不可以有授權");
		}
		assertEquals("http", standby.settings.get("ha.peerProtocol"));
		assertEquals(String.valueOf(node.getPort()), standby.settings.get("ha.peerPort"));
		assertTrue(isSynced());

		tick();
		tick();
		assertEquals(List.of(), takeReceived(), "換好之後不重做");
		assertVipUntouched();
	}

	/** 沒有啟用主備的單機，以及備機自己，都不換授權 */
	@Test
	void standaloneAndStandby_doNothing() {
		standby.rekey.firstSync = this::sendData;
		standby.task.haConfigCheck();
		assertEquals(Round.WAITING, standby.rekey.run());
		assertNull(standby.progress());

		primary.ha.clear();
		tick();
		assertEquals(Round.WAITING, primary.rekey.run());
		assertNull(primary.progress());
		assertEquals(List.of(), takeReceived());
	}

	/** 備機已經存下、主機沒有收到回應：之後 creditKey 到期、兩台都重新啟動，也要能用同一把接著做 */
	@Test
	void lostReplyResendsTheSameKey() throws Exception {
		fault(REKEY, Fault.LOST_REPLY);
		tick();
		assertEquals(List.of(VERSION, REKEY), takeReceived());
		assertEquals("SENT", primary.progress());
		assertNull(primary.settings.get("ha.pairKey"));
		String stored = standby.settings.get("ha.pairKey");
		assertNotNull(stored, "備機應該已經存下授權");
		assertEquals("unknown", primary.settings.get("ha.configSame"));
		assertNull(primary.rekey.pausedReason(), "只是還在換，不算暫停");

		standby.expireCredits();
		restartPrimary();
		restartStandby();
		tick();
		assertEquals(List.of(REKEY, VERSION, DATA), takeReceived(), "直接重送，不先用 creditKey 查版本");
		assertReplaced();
		assertTrue(stored.equals(primary.settings.get("ha.pairKey")), "要用同一把");
		assertVipUntouched();
	}

	@Test
	void restartBeforeTheVersionCheckStillSyncsOnce() throws Exception {
		fault(VERSION, Fault.NONE, Fault.LOST_REPLY, Fault.HANG);
		tick();
		assertEquals(List.of(VERSION, REKEY, VERSION), takeReceived());
		assertEquals("CHECK", primary.progress());
		assertNotNull(primary.settings.get("ha.pairKey"));

		restartPrimary();
		primary.rekey.timeoutMs = 500;
		tick();
		assertEquals(List.of(VERSION), takeReceived(), "逾時");
		assertEquals("CHECK", primary.progress());
		assertNull(primary.rekey.pausedReason(), "不知道版本，不算暫停");

		restartPrimary();
		standby.version.currentVersion = "9.9.8";
		tick();
		assertEquals(List.of(VERSION), takeReceived(), "異版");
		assertPaused(PAUSED_VERSION);
		assertEquals("unknown", primary.settings.get("ha.configSame"));
		assertFalse(isSynced());

		standby.version.currentVersion = CURRENT;
		tick();
		assertEquals(List.of(VERSION, DATA), takeReceived(), "同版");
		assertReplaced();
		tick();
		assertEquals(List.of(), takeReceived());
	}

	/** 已經確認同版、還沒送完就中斷：標記留著，重新啟動後再送一次，成功後不再送 */
	@Test
	void restartBeforeTheFirstSyncStillSendsOnce() throws Exception {
		primary.rekey.firstSync = () -> {
			throw new IllegalStateException("interrupted");
		};
		assertEquals(Round.WAITING, primary.rekey.run());
		assertEquals(List.of(VERSION, REKEY, VERSION), takeReceived());
		assertEquals("true", primary.settings.get("ha.firstSync"));
		assertNull(primary.progress());

		restartPrimary();
		syncOk = false;
		assertEquals(Round.FIRST_SYNC, primary.rekey.run());
		assertEquals(List.of(DATA), takeReceived());
		assertEquals("true", primary.settings.get("ha.firstSync"), "沒有全部收下，標記要留著");

		restartPrimary();
		syncOk = true;
		assertEquals(Round.FIRST_SYNC, primary.rekey.run());
		assertEquals(List.of(DATA), takeReceived());
		assertReplaced();
		assertEquals(Round.READY, primary.rekey.run());
		assertEquals(List.of(), takeReceived());
	}

	/** 9 類、帳號、郵件任何一種沒有送成，標記都留著，重新啟動也一樣；全部成功才清。這幾輪都不可以再落到一般的補送 */
	@Test
	void firstSyncIsRepeatedUntilAllThreeSucceed() throws Exception {
		failedSteps.addAll(List.of("send", "accounts", "mail"));
		tick();
		assertEquals(WHOLE_ROUND, takeReceived());
		assertEquals("true", primary.settings.get("ha.firstSync"), "9 類沒有送成");
		tick();
		assertEquals(List.of(DATA), takeReceived());
		assertEquals("true", primary.settings.get("ha.firstSync"), "帳號沒有送成");
		restartPrimary();
		tick();
		assertEquals(List.of(DATA), takeReceived());
		assertEquals("true", primary.settings.get("ha.firstSync"), "郵件沒有送成");

		tick();
		assertEquals(List.of(DATA), takeReceived());
		assertReplaced();
		assertEquals(0, retries.get(), "成功的那一輪也不再補送");

		tick();
		assertEquals(List.of(), takeReceived(), "下一輪不重送");
		assertEquals(1, retries.get(), "之後交給一般的補送");
	}

	/** 第一次同步可能要幾分鐘，排程不等它：這段時間的其他輪次不可以重做 */
	@Test
	void runWhileTheFirstSyncIsRunning_doesNotSendAgain() throws Exception {
		CountDownLatch started = new CountDownLatch(1);
		CountDownLatch finish = new CountDownLatch(1);
		primary.rekey.firstSync = () -> {
			started.countDown();
			return await(finish);
		};
		Future<Round> running = executor.submit(primary.rekey::run);
		assertTrue(started.await(10, TimeUnit.SECONDS));
		assertEquals(Round.FIRST_SYNC, primary.rekey.run());
		assertEquals(List.of(VERSION, REKEY, VERSION), takeReceived());
		finish.countDown();
		assertEquals(Round.FIRST_SYNC, running.get(10, TimeUnit.SECONDS));
		assertEquals(Round.READY, primary.rekey.run());
	}

	/** 換好之前，備機只讓主機帶有效的 creditKey 呼叫三個端點；換好之後 creditKey 完全不能用 */
	@Test
	void standbyOnlyOpensWhatTheRekeyNeeds() throws Exception {
		String creditKey = node.getCreditKey();
		Map<String, Object> credit = Map.of("creditKey", creditKey);
		assertTrue(ask(PRIMARY_IP, VERSION, credit).reached());
		assertEquals(302, ask(PRIMARY_IP, VERSION, Map.of("creditKey", "guess")).status());
		assertEquals(302, ask(PRIMARY_IP, VERSION, Map.of()).status());
		Answer renewed = ask(PRIMARY_IP, RENEW, credit);
		assertTrue(renewed.success());
		assertFalse(ask(PRIMARY_IP, RENEW, Map.of("creditKey", "guess")).success());

		String key = HaRequestService.newPairKey();
		assertFalse(ask(PRIMARY_IP, REKEY, rekeyForm(key, "guess")).success());
		assertFalse(ask(PRIMARY_IP, REKEY, Map.of("key", key, "protocol", "http", "port", "8080")).success());
		for (Map<String, String> bad : List.of(Map.of("key", "short"), Map.of("key", key.toUpperCase() + "0"),
				Map.of("protocol", "ftp"), Map.of("port", "0"), Map.of("port", "x"))) {
			Map<String, Object> form = rekeyForm(key, creditKey);
			form.putAll(bad);
			assertFalse(ask(PRIMARY_IP, REKEY, form).success(), bad.keySet().toString());
		}
		assertNull(standby.settings.get("ha.pairKey"), "拒絕時不可以存");

		for (String path : List.of("/adminPage/remote/ha/host", "/adminPage/remote/ha/probe", "/adminPage/remote/ha/apply",
				"/adminPage/remote/ha/status", "/adminPage/monitor", "/adminPage/login", "/", RELEASE, SYNC_STATE, APPLY_CONF, DATA)) {
			assertDropped(ask(PRIMARY_IP, path, credit), path);
		}
		for (String path : List.of(VERSION, RENEW, REKEY)) {
			assertDropped(ask("192.0.2.99", path, rekeyForm(key, creditKey)), path);
			Answer local = ask("127.0.0.1", path, rekeyForm(key, creditKey));
			assertEquals(new Answer(200, null, "", false), local, "本機只有空白的健康檢查");
		}

		tick();
		assertReplaced();
		assertTrue(standby.credits.check(creditKey), "creditKey 本身還有效");
		assertEquals(302, ask(PRIMARY_IP, VERSION, credit).status());
		assertEquals(302, ask(PRIMARY_IP, DATA, credit).status());
		assertDropped(ask(PRIMARY_IP, RENEW, credit), RENEW);
	}

	/** 備機已經有授權時只認同一把：相同就不看 creditKey，不同的帶有效的 creditKey 也不收 */
	@Test
	void standbyWithAKey_onlyAcceptsTheSameOne() throws Exception {
		tick();
		assertReplaced();
		String key = standby.settings.get("ha.pairKey");
		assertTrue(ask(PRIMARY_IP, REKEY, rekeyForm(key, "guess")).success());
		assertFalse(ask(PRIMARY_IP, REKEY, rekeyForm(HaRequestService.newPairKey(), node.getCreditKey())).success());
		assertTrue(key.equals(standby.settings.get("ha.pairKey")), "授權不可以被換掉");
		assertDropped(ask("192.0.2.99", REKEY, rekeyForm(key, node.getCreditKey())), REKEY);
	}

	/** 等備機回應時開始取消：晚到的回應不寫入，也不往下做 */
	@Test
	void lateRepliesAreDroppedWhileCancelling() {
		beforeReply.put(VERSION, this::startCancelling);
		tick();
		assertEquals(List.of(VERSION), takeReceived());
		assertEquals("NEW", primary.progress());

		primary.settings.remove("ha.disabling");
		beforeReply.put(REKEY, this::startCancelling);
		tick();
		assertEquals(List.of(VERSION, REKEY), takeReceived());
		assertEquals("SENT", primary.progress());
		assertNull(primary.settings.get("ha.pairKey"));

		primary.settings.remove("ha.disabling");
		beforeReply.put(VERSION, this::startCancelling);
		tick();
		assertEquals(List.of(REKEY, VERSION), takeReceived());
		assertEquals("CHECK", primary.progress());
		assertNull(primary.settings.get("ha.firstSync"));

		tick();
		assertEquals(List.of(), takeReceived(), "取消途中什麼都不送");
	}

	/** 等備機回應時已經取消，甚至又重新配對：上一組的授權不可以寫進來 */
	@Test
	void lateReplyIsDroppedAfterPairingAgain() {
		beforeReply.put(REKEY, () -> primary.ha.clear());
		tick();
		assertEquals(List.of(VERSION, REKEY), takeReceived());
		assertNull(primary.settings.get("ha.pairKey"));
		assertNull(primary.progress());

		standby.settings.remove("ha.pairKey");
		standby.guard.refresh();
		enablePrimary(AUTH_PASS);
		beforeReply.put(REKEY, () -> {
			primary.ha.clear();
			enablePrimary(authPass("ha-auth-again"));
		});
		tick();
		assertEquals(List.of(VERSION, REKEY), takeReceived());
		assertNull(primary.settings.get("ha.pairKey"));
		assertNull(primary.progress());
		assertNull(primary.settings.get("ha.firstSync"));
	}

	/** 備機已經放掉、主機自己沒放掉就重新啟動：仍然不同步，再按一次也不重問備機 */
	@Test
	void failedLocalReleaseStaysPausedAfterRestart() throws Exception {
		syncOk = false;
		tick();
		assertEquals(WHOLE_ROUND, takeReceived());
		assertEquals("true", primary.settings.get("ha.firstSync"));

		primary.keepalivedUp = false;
		primary.ha.releaseWaitMs = 0;
		assertNull(disable());
		assertEquals(List.of(RELEASE), takeReceived());
		assertNull(standby.settings.get("ha.enabled"));

		syncOk = true;
		restartPrimary();
		tick();
		assertEquals(List.of(), takeReceived());
		assertEquals("true", primary.settings.get("ha.firstSync"));

		assertEquals(JSON.readTree("{\"partial\":false}"), disable());
		assertEquals(List.of(), takeReceived());
		assertCleared(primary);
	}

	/** 換授權換到一半就取消：備機存下了就用新的那一把解除，creditKey 過期也可以 */
	@Test
	void cancelAfterTheStandbyStoredTheKey_releasesBoth() throws Exception {
		fault(REKEY, Fault.LOST_REPLY);
		tick();
		standby.expireCredits();
		takeReceived();

		assertEquals(JSON.readTree("{\"partial\":false}"), disable());
		assertEquals(List.of(RELEASE), takeReceived());
		assertCleared(primary);
		assertCleared(standby);
	}

	/** 備機還沒存下：它的埠不收解除，主機只解除自己並記下沒有確認 */
	@Test
	void cancelBeforeTheStandbyStoredTheKey_isUnconfirmed() throws Exception {
		fault(REKEY, Fault.LOST_REQUEST);
		tick();
		assertEquals("SENT", primary.progress());
		takeReceived();

		assertEquals(JSON.readTree("{\"partial\":true,\"reason\":\"unconfirmed\"}"), disable());
		assertCleared(primary);
		assertEquals("true", standby.settings.get("ha.enabled"));
		assertTrue(standbyVip.equals(standby.vipState()), "備機的設定不變");
	}

	/** 先升級主機：備機還是舊版，授權與資料都不送，只暫停；備機升級後由排程接著做 */
	@Test
	void primaryUpgradedFirst_waitsForTheStandby() throws Exception {
		standby.version.currentVersion = "9.9.8";
		tick();
		primary.sql.insertOrUpdate(denyAllow("applied-while-waiting"));
		tick();
		assertEquals(List.of(VERSION, VERSION), takeReceived());
		assertPaused(PAUSED_VERSION);
		assertNull(standby.settings.get("ha.pairKey"));

		standby.version.currentVersion = CURRENT;
		tick();
		assertEquals(WHOLE_ROUND, takeReceived());
		assertReplaced();
		assertTrue(isSynced());
		assertVipUntouched();
	}

	/** 查完版本之後備機換回舊版：沒有換授權的端點，和異版一樣等它 */
	@Test
	void standbyWithoutTheEndpoint_isADifferentVersion() {
		fault(REKEY, Fault.NOT_FOUND);
		tick();
		assertEquals(List.of(VERSION, REKEY), takeReceived());
		assertEquals("SENT", primary.progress());
		assertPaused(PAUSED_VERSION);

		tick();
		assertEquals(List.of(REKEY, VERSION, DATA), takeReceived());
		assertReplaced();
	}

	/** 舊版主機送來的請求只有節點的 creditKey：換授權前後都寫不進備機 */
	@Test
	void olderPrimaryCannotWriteToTheStandby() throws Exception {
		standby.sql.insertOrUpdate(denyAllow("standby-own"));
		Map<String, String> before = standby.sync.fingerprints(HaSyncService.CATEGORIES);
		Map<String, Object> old = Map.of("creditKey", node.getCreditKey(), "adminName", "root", "json", pack(primary), "clearPending",
				"all");
		assertDropped(ask(PRIMARY_IP, DATA, old), DATA);
		assertDropped(ask(PRIMARY_IP, APPLY_CONF, old), APPLY_CONF);
		assertEquals(before, standby.sync.fingerprints(HaSyncService.CATEGORIES));

		// 只換授權，不讓第一次同步改到備機
		primary.rekey.firstSync = () -> true;
		tick();
		assertReplaced();
		for (String path : List.of(DATA, APPLY_CONF)) {
			Answer answer = ask(PRIMARY_IP, path, old);
			assertFalse(answer.reached(), path);
			assertEquals(302, answer.status(), path);
		}
		assertEquals(before, standby.sync.fingerprints(HaSyncService.CATEGORIES));

		// 對照：同一個封包帶主備授權就寫得進去
		assertTrue(ask(PRIMARY_IP, DATA, HaPeerService.form(primary.peers.peer(), Map.of("json", pack(primary)))).success());
		assertTrue(isSynced());
	}

	/** creditKey 過期、備機也沒有存下授權：只能重新設定，VIP 照常 */
	@Test
	void expiredCreditKeyPausesTheSync() throws Exception {
		standby.expireCredits();
		tick();
		assertEquals(List.of(VERSION), takeReceived());
		assertPaused(PAUSED_EXPIRED);
		assertNull(standby.settings.get("ha.pairKey"));
		assertVipUntouched();

		restartPrimary();
		assertNull(primary.rekey.pausedReason(), "重新啟動後要再問一次才知道");
		tick();
		assertPaused(PAUSED_EXPIRED);

		primary.ha.clear();
		assertNull(primary.rekey.pausedReason(), "取消之後這個原因不屬於任何配對");
	}

	/** 授權送出過但備機沒收到，之後 creditKey 才過期 */
	@Test
	void creditKeyExpiresBeforeTheResend_pauses() throws Exception {
		fault(REKEY, Fault.LOST_REQUEST);
		tick();
		assertNull(primary.rekey.pausedReason());
		standby.expireCredits();
		takeReceived();

		tick();
		assertEquals(List.of(REKEY), takeReceived());
		assertPaused(PAUSED_EXPIRED);
		assertEquals("SENT", primary.progress());
		assertVipUntouched();
	}

	@Test
	void deletedNodePausesTheSync() throws Exception {
		primary.sql.deleteById(node.getId(), Remote.class);
		tick();
		assertEquals(List.of(), takeReceived());
		assertPaused(PAUSED_EXPIRED);
		assertVipUntouched();
	}

	/** 換好之後被拒絕是備機自己解除了，不是授權過期 */
	@Test
	void standbyReleasedItself_isNotAnExpiredKey() {
		fault(VERSION, Fault.NONE, Fault.LOST_REPLY);
		tick();
		assertEquals("CHECK", primary.progress());
		standby.ha.clear();
		takeReceived();

		tick();
		assertEquals(List.of(VERSION), takeReceived());
		assertEquals("CHECK", primary.progress());
		assertNull(primary.rekey.pausedReason());
	}

	// ---- 共用 ----

	/** 主機的定期檢查跑一輪 */
	private void tick() {
		primary.task.haConfigCheck();
	}

	private void restartPrimary() {
		primary = new Machine(primary.home, primary.sql);
		useAutoSync();
	}

	/** 主機的自動同步（E-1010）換成替身：經真的 HTTP 送資料，結果由測試指定；要不要清標記仍由 HaRekeyService 決定 */
	private void useAutoSync() {
		HaAutoSyncService autoSync = new HaAutoSyncService() {
			@Override
			public SyncResult syncNow() {
				boolean sent = sendData();
				String step = failedSteps.poll();
				return new SyncResult(sent && step == null, step, null);
			}

			@Override
			public void retry() {
				retries.incrementAndGet();
			}
		};
		primary.rekey.haAutoSyncService = autoSync;
		ReflectUtil.setFieldValue(primary.task, "haAutoSyncService", autoSync);
	}

	private void restartStandby() {
		standby = new Machine(standby.home, standby.sql);
	}

	private void startCancelling() {
		primary.settings.set("ha.disabling", "true");
	}

	private void enablePrimary(String authPass) {
		try {
			primary.enable("master", node.getId(), STANDBY_IP, PRIMARY_IP, authPass);
		} catch (IOException e) {
			throw new IllegalStateException(e);
		}
	}

	private void fault(String path, Fault... next) {
		faults.put(path, new ConcurrentLinkedQueue<>(List.of(next)));
	}

	private List<String> takeReceived() {
		List<String> taken = List.copyOf(received);
		received.clear();
		return taken;
	}

	/** 在主機按取消；成功回 obj，失敗回 null */
	private JsonNode disable() throws IOException {
		FakeContext ctx = new FakeContext("/adminPage/remote/ha/disable").method("POST").session("admin", superAdmin);
		ContextHolder.currentSet(ctx);
		try {
			return primary.controller.disable().isSuccess() ? JSON.readTree(ctx.outputText()).path("obj") : null;
		} finally {
			ContextHolder.currentRemove();
		}
	}

	/** 代替自動同步：把主機的資料送給備機，備機收下才算成功 */
	private boolean sendData() {
		Remote peer = primary.peers.peer();
		try (HttpResponse response = HttpRequest.post(RemoteService.nodeUrl(peer, DATA))
				.form(HaPeerService.form(peer, Map.of("json", pack(primary)))).timeout(10_000).setMaxRedirectCount(0).execute()) {
			return response.getStatus() == 200 && JSON.readTree(response.body()).path("success").booleanValue() && syncOk;
		} catch (IOException e) {
			throw new IllegalStateException(e);
		}
	}

	private static String pack(Machine machine) {
		return JSONUtil.toJsonStr(machine.conf.getAsycPack(new String[] { "denyAllow" }));
	}

	private boolean isSynced() {
		return primary.sync.fingerprint("denyAllow").equals(standby.sync.fingerprint("denyAllow"));
	}

	private static DenyAllow denyAllow(String name) {
		DenyAllow row = new DenyAllow();
		row.setId(name);
		row.setName(name);
		row.setIp("192.0.2.1");
		return row;
	}

	private static String authPass(String label) {
		return "Ha" + DigestUtil.sha256Hex(TestEnv.fixturePass(label)).substring(0, 6);
	}

	private static Map<String, Object> rekeyForm(String key, String creditKey) {
		return new HashMap<>(Map.of("key", key, "protocol", "http", "port", "8080", "creditKey", creditKey));
	}

	private void assertReplaced() {
		String key = primary.settings.get("ha.pairKey");
		assertTrue(HaRequestService.isPairKey(key), "主機應該有專用授權");
		assertTrue(key.equals(standby.settings.get("ha.pairKey")), "兩台的授權要相同");
		assertNull(primary.progress());
		assertNull(primary.settings.get("ha.firstSync"));
		assertNull(primary.rekey.pausedReason());
	}

	private void assertPaused(String message) {
		assertEquals(primary.messages.get(message), primary.rekey.pausedReason());
		assertEquals("unknown", primary.settings.get("ha.configSame"));
	}

	private void assertVipUntouched() throws IOException {
		assertTrue(primaryVip.equals(primary.vipState()), "主機的 VIP 設定不可以變");
		assertTrue(standbyVip.equals(standby.vipState()), "備機的 VIP 設定不可以變");
	}

	private static void assertCleared(Machine machine) {
		for (String key : List.of("ha.enabled", "ha.role", "ha.pairKey", "ha.rekey", "ha.firstSync", "ha.disabling",
				"ha.peerReleased")) {
			assertTrue(machine.settings.get(key) == null, key + " 應該清掉");
		}
	}

	/** 守門直接斷線；測試的假 Context 沒有連線可斷，是空白的 403 */
	private static void assertDropped(Answer answer, String path) {
		assertEquals(new Answer(403, null, "", false), answer, path);
	}

	private static boolean await(CountDownLatch latch) {
		try {
			return latch.await(20, TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			return false;
		}
	}

	// ---- 備機端 ----

	private void handle(HttpExchange exchange) throws IOException {
		try (exchange) {
			String path = exchange.getRequestURI().getPath();
			Map<String, String> form = form(new String(exchange.getRequestBody().readAllBytes(), UTF_8));
			if (!SYNC_STATE.equals(path)) {
				received.add(path);
			}
			Queue<Fault> queue = faults.get(path);
			Fault next = queue == null ? null : queue.poll();
			Fault fault = next == null ? Fault.NONE : next;
			if (fault == Fault.HANG) {
				await(replyNow);
			}
			if (fault == Fault.HANG || fault == Fault.LOST_REQUEST || fault == Fault.NOT_FOUND) {
				exchange.sendResponseHeaders(fault == Fault.NOT_FOUND ? 404 : 502, -1);
				return;
			}
			Answer answer = ask(PRIMARY_IP, path, form);
			Runnable action = beforeReply.remove(path);
			if (action != null) {
				action.run();
			}
			if (fault == Fault.LOST_REPLY) {
				exchange.sendResponseHeaders(502, -1);
				return;
			}
			if (answer.location() != null) {
				exchange.getResponseHeaders().set("Location", answer.location());
			}
			byte[] body = answer.body().getBytes(UTF_8);
			exchange.sendResponseHeaders(answer.status(), body.length == 0 ? -1 : body.length);
			if (body.length > 0) {
				exchange.getResponseBody().write(body);
			}
		}
	}

	/** 從 source 對備機送一個 POST，經真的 AppFilter */
	private Answer ask(String source, String path, Map<String, ?> form) {
		FakeContext ctx = new FakeContext(path) {
			@Override
			public String remoteIp() {
				return source;
			}
		}.method("POST");
		form.forEach((name, value) -> ctx.param(name, String.valueOf(value)));
		boolean[] reached = { false };
		ContextHolder.currentSet(ctx);
		try {
			standby.filter.doFilter(ctx, ignored -> {
				reached[0] = true;
				try {
					route(ctx);
				} catch (Throwable e) {
					unexpected.add(e);
				}
			});
		} catch (Throwable e) {
			unexpected.add(e);
		} finally {
			ContextHolder.currentRemove();
		}
		return new Answer(ctx.redirectUrl() == null ? ctx.status() : 302, ctx.redirectUrl(), ctx.outputText(), reached[0]);
	}

	/** 備機的控制器。version 不用真的：它會去查這台機器的 nginx */
	private void route(FakeContext ctx) throws IOException {
		switch (ctx.path()) {
		case VERSION -> ctx.output(JSON.writeValueAsString(Map.of("version", standby.version.currentVersion, "nginx", 1)));
		case REKEY -> standby.controller.rekey(ctx.param("key"), ctx.param("protocol"), ctx.param("port"), ctx.param("creditKey"));
		case RENEW -> ctx.output(JSON.writeValueAsString(standby.login.renewCredit(ctx.param("creditKey"))));
		case RELEASE -> standby.controller.release();
		case DATA -> ctx.output(JSON.writeValueAsString(standby.remotes.setAsycPack(ctx.param("json"), ctx.param("adminName"))));
		case SYNC_STATE -> ctx.output("{\"success\":false}");
		default -> throw new IOException("unexpected path " + ctx.path());
		}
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
