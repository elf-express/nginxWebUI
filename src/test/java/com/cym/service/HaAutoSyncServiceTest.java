package com.cym.service;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Function;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.config.HomeConfig;
import com.cym.controller.adminPage.ConfController;
import com.cym.controller.adminPage.RemoteController;
import com.cym.ext.AsycPack;
import com.cym.ext.AsycPushResult;
import com.cym.ext.HaApplyResult;
import com.cym.ext.HaConfig;
import com.cym.model.Admin;
import com.cym.model.Basic;
import com.cym.model.Cert;
import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Remote;
import com.cym.model.Server;
import com.cym.service.HaAutoSyncService.SyncResult;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.task.ScheduleTask;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageArgs;
import com.cym.utils.MessageUtils;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.crypto.digest.DigestUtil;
import cn.hutool.json.JSONUtil;

/**
 * E-1010：套用成功後自動把 9 類同步給備機。主機的產生、寫檔、重新載入、打包與傳送都走真的程式，只代替 nginx 指令；
 * 備機是 HTTP 替身，會記住收到的編號並照它回 syncState。每個測試開始時已經配對，還沒有套用過。
 */
@Timeout(60)
class HaAutoSyncServiceTest {
	private static final String WORKER = "ha-auto-sync";
	private static final String PEER_ID = "11111111-2222-3333-4444-555555555555";
	private static final String PEER_IP = "127.0.0.1";
	/** keepalived 只收 8 個英數字，fixturePass 的值不合格，所以取它的雜湊 */
	private static final String AUTH_PASS = "Ha" + DigestUtil.sha256Hex(TestEnv.fixturePass("ha-auth")).substring(0, 6);
	private static final String PAIR_KEY = DigestUtil.sha256Hex(TestEnv.fixturePass("pair"));
	private static final String SYNC_STATE = "/adminPage/remote/ha/syncState";
	private static final String SET_PACK = "/adminPage/remote/setAsycPack";
	private static final String SYNC_ACCOUNTS = "/adminPage/remote/ha/syncAccounts";
	private static final String SYNC_MAIL = "/adminPage/remote/ha/syncMail";
	/** 沒有放行時一次都不可以呼叫的端點 */
	private static final Set<String> GATED = Set.of(SET_PACK, "/adminPage/remote/ha/applyConf", SYNC_ACCOUNTS, SYNC_MAIL);
	private static final String APPLY_OK = "{\"ok\":true,\"step\":null,\"unknown\":false,\"reason\":null}";
	private static final String TIMEOUT_PROPERTY = ConfWriteLock.TIMEOUT_PROPERTY;

	/** 背景執行緒與測試同時讀寫；和真的資料庫一樣不會互相弄壞 */
	private static final class Db extends InMemorySqlHelper {
		@Override
		public synchronized String insertOrUpdate(Object object) {
			return super.insertOrUpdate(object);
		}

		@Override
		public synchronized <T> T findById(String id, Class<T> type) {
			return super.findById(id, type);
		}

		@Override
		public synchronized <T> List<T> findAll(Sort sort, Class<T> type) {
			return super.findAll(sort, type);
		}

		@Override
		public synchronized <T> List<T> findListByQuery(ConditionWrapper conditions, Sort sort, Class<T> type) {
			return super.findListByQuery(conditions, sort, type);
		}

		@Override
		public synchronized void deleteByQuery(ConditionWrapper conditions, Class<?> type) {
			super.deleteByQuery(conditions, type);
		}
	}

	/** 備機：預設收下並套用成功 */
	private final class Standby {
		final HttpServer server;
		final List<String> calls = new CopyOnWriteArrayList<>();
		final List<Map<String, String>> packs = new CopyOnWriteArrayList<>();
		final Map<String, String> syncIds = new ConcurrentHashMap<>();
		final Map<String, String> pending = new ConcurrentHashMap<>();
		/** 備機自己改過的類別 */
		final Set<String> changed = ConcurrentHashMap.newKeySet();
		volatile boolean down;
		/** 下一次被問 syncState 時先做一次：主機這時已經看過待套用、還沒打包 */
		final AtomicReference<Runnable> onceAsked = new AtomicReference<>();
		/** 收到封包、還沒處理時做 */
		volatile Runnable onPack = () -> {
		};
		volatile String apply = APPLY_OK;
		/** 不是 null 時由它決定回應；它回 null 就直接斷線 */
		volatile Function<Map<String, String>, String> reply;
		volatile int packStatus = 200;
		/** 拒收的路徑（帳號或郵件設定） */
		final Set<String> refused = ConcurrentHashMap.newKeySet();
		/** 收到的帳號與郵件設定，照收到的順序 */
		final List<Map<String, String>> accountForms = new CopyOnWriteArrayList<>();
		/** 收到帳號或郵件設定、還沒回應時做；鍵是路徑 */
		final Map<String, Runnable> onReceive = new ConcurrentHashMap<>();

		Standby() throws IOException {
			server = HttpServer.create(new InetSocketAddress(PEER_IP, 0), 0);
			server.createContext("/", this::handle);
			server.setExecutor(executor);
			server.start();
		}

		private void handle(HttpExchange exchange) throws IOException {
			try (exchange) {
				String path = exchange.getRequestURI().getPath();
				Map<String, String> form = form(new String(exchange.getRequestBody().readAllBytes(), UTF_8));
				calls.add(path);
				if (down) {
					exchange.sendResponseHeaders(503, -1);
					return;
				}
				String body = switch (path) {
					case "/adminPage/remote/version" -> "{\"version\":\"stub\"}";
					case SYNC_STATE -> syncState();
					case SET_PACK -> receive(form);
					case SYNC_ACCOUNTS, SYNC_MAIL -> receiveAccounts(path, form);
					default -> "{\"success\":false}";
				};
				if (body == null) {
					return;
				}
				byte[] bytes = body.getBytes(UTF_8);
				exchange.sendResponseHeaders(SET_PACK.equals(path) ? packStatus : 200, bytes.length);
				exchange.getResponseBody().write(bytes);
			}
		}

		private String syncState() {
			Runnable action = onceAsked.getAndSet(null);
			if (action != null) {
				action.run();
			}
			String categories = syncIds.entrySet().stream().map(entry -> "{\"category\":\"" + entry.getKey() + "\",\"syncId\":\""
					+ entry.getValue() + "\",\"changed\":" + changed.contains(entry.getKey()) + "}").collect(Collectors.joining(","));
			return "{\"success\":true,\"obj\":{\"categories\":[" + categories + "],\"pending\":" + JSONUtil.toJsonStr(pending) + "}}";
		}

		private String receive(Map<String, String> form) {
			packs.add(form);
			onPack.run();
			Function<Map<String, String>, String> custom = reply;
			if (custom != null) {
				return custom.apply(form);
			}
			List<String> categories = List.of(form.get("syncCategories").split(","));
			if (apply.startsWith("{\"ok\":true")) {
				categories.forEach(category -> syncIds.put(category, form.get("syncId")));
				pending.keySet().removeAll(categories);
				changed.removeAll(categories);
			} else {
				categories.forEach(category -> pending.put(category, "failed"));
			}
			return receipt(form.get("syncId"), categories, apply, "true");
		}

		private String receiveAccounts(String path, Map<String, String> form) {
			accountForms.add(form);
			onReceive.getOrDefault(path, () -> {
			}).run();
			return "{\"success\":true,\"obj\":{\"applied\":" + !refused.contains(path) + "}}";
		}

		long gatedCalls() {
			return gated().size();
		}

		/** 送設定的呼叫，照收到的順序 */
		List<String> gated() {
			return calls.stream().filter(GATED::contains).toList();
		}
	}

	@TempDir
	Path tmp;

	private final ExecutorService executor = Executors.newCachedThreadPool();
	/** 放掉故意不回的請求 */
	private final CountDownLatch answer = new CountDownLatch(1);
	private final Db sql = new Db();
	private final SettingService settings = new SettingService();
	private final MessageUtils messages = TestMessages.load();
	private final ConfController conf = new ConfController();
	private final HaService haService = new HaService();
	private final HaPeerService peers = new HaPeerService();
	private final HaSyncService sync = new HaSyncService();
	private final HaAppliedConf applied = new HaAppliedConf();
	private final ConfService confService = new ConfService();
	private final ScheduleTask task = new ScheduleTask();
	private HaAutoSyncService auto;
	private Standby standby;
	/** 預設當作帳號與郵件設定都已送達，只看 9 類；要一起看的測試先呼叫 {@link #useAccounts} */
	private HaAccountSync accounts = new HaAccountSync() {
		@Override
		SyncResult push(Remote peer, boolean all, BooleanSupplier ready) {
			return new SyncResult(true, null, null);
		}

		@Override
		boolean accountsPending() {
			return false;
		}

		@Override
		public boolean mailPending() {
			return false;
		}
	};

	@BeforeEach
	void setUp() throws IOException {
		standby = new Standby();
		HomeConfig homeConfig = new HomeConfig();
		Path home = Files.createDirectory(tmp.resolve("home"));
		homeConfig.home = home.toString().replace('\\', '/') + "/";
		for (String name : List.of("temp", ".acme.sh", "cert")) {
			Files.createDirectories(home.resolve(name));
		}
		Path main = Files.writeString(Files.createDirectory(tmp.resolve("nginx")).resolve("nginx.conf"), "events {}");

		settings.sqlHelper = sql;
		settings.set("nginxPath", main.toString().replace('\\', '/'));
		settings.set("nginxExe", "nginx");
		messages.setSettingService(settings);
		haService.homeConfig = homeConfig;
		haService.settingService = settings;
		HaRequestService requests = new HaRequestService();
		requests.settingService = settings;
		requests.haService = haService;
		peers.sqlHelper = sql;
		peers.settingService = settings;
		peers.haRequestService = requests;

		CertService certs = new CertService();
		ReflectUtil.setFieldValue(certs, "sqlHelper", sql);
		ReflectUtil.setFieldValue(certs, "homeConfig", homeConfig);
		OperateLogService logs = new OperateLogService();
		logs.sqlHelper = sql;
		UpstreamService upstreams = new UpstreamService();
		TemplateService templates = new TemplateService();
		DenyAllowService denyAllow = new DenyAllowService();
		for (Object service : List.of(upstreams, templates, denyAllow, confService)) {
			ReflectUtil.setFieldValue(service, "sqlHelper", sql);
		}
		confService.upstreamService = upstreams;
		confService.templateService = templates;
		confService.denyAllowService = denyAllow;
		confService.settingService = settings;
		confService.operateLogService = logs;
		confService.homeConfig = homeConfig;
		ReflectUtil.setFieldValue(confService, "certService", certs);
		confService.nginxService = new NginxService() {
			@Override
			public List<String> getEnabledModulePaths() {
				return List.of();
			}
		};
		confService.serverService = new ServerService() {
			@Override
			public List<Server> getListByProxyType(String[] types) {
				return List.of();
			}

			@Override
			public List<Location> getLocationByServerId(String serverId) {
				return List.of();
			}
		};
		confService.paramService = new ParamService() {
			@Override
			public List<Param> getListByTypeId(String id, String type) {
				return List.of();
			}
		};

		RemoteController remotes = new RemoteController();
		ReflectUtil.setFieldValue(remotes, "haPeerService", peers);
		sync.sqlHelper = sql;
		sync.settingService = settings;
		sync.haService = haService;
		sync.haPeerService = peers;
		sync.homeConfig = homeConfig;
		sync.confService = confService;
		sync.remoteController = remotes;
		sync.m = messages;
		applied.settingService = settings;
		applied.confService = confService;
		applied.haSyncService = sync;

		ReflectUtil.setFieldValue(conf, "settingService", settings);
		ReflectUtil.setFieldValue(conf, "confService", confService);
		ReflectUtil.setFieldValue(conf, "haAppliedConf", applied);
		ReflectUtil.setFieldValue(conf, "m", messages);
		reloadSays("");
		ReflectUtil.setFieldValue(task, "sqlHelper", sql);
		ReflectUtil.setFieldValue(task, "settingService", settings);
		ReflectUtil.setFieldValue(task, "haService", haService);
		ReflectUtil.setFieldValue(task, "haSyncService", sync);
		ReflectUtil.setFieldValue(task, "haPeerService", peers);
		// 換授權在 HaRekeyServiceTest（E-1018）；這裡只有配對好、有專用授權而且沒有在換的才放行，其他照樣等
		ReflectUtil.setFieldValue(task, "haRekeyService", new HaRekeyService() {
			@Override
			public Round run() {
				return peers.syncReady() ? Round.READY : Round.WAITING;
			}
		});
		useNewService();
		pair("master");
		save("1");
	}

	@AfterEach
	void tearDown() throws Exception {
		System.clearProperty(TIMEOUT_PROPERTY);
		standby.onPack = () -> {
		};
		standby.onReceive.clear();
		answer.countDown();
		awaitIdle();
		standby.server.stop(0);
		executor.shutdownNow();
	}

	// ---- 套用成功 ----

	@Test
	void applied_sendsTheNineCategoriesOnce() throws Exception {
		apply();
		awaitIdle();

		assertEquals(1, standby.packs.size());
		Map<String, String> form = standby.packs.get(0);
		assertEquals(String.join(",", HaSyncService.CATEGORIES), form.get("syncCategories"));
		assertEquals("true", form.get("haApply"));
		assertEquals(sync.nodeId(), form.get("sourceId"));
		assertTrue(DigestUtil.sha256Hex(form.get("syncId") + ":" + AUTH_PASS).equals(form.get("haToken")));
		assertTrue(PAIR_KEY.equals(form.get("haKey")));
		assertFalse(form.toString().contains(AUTH_PASS), "不帶共用密碼");
		assertSent(0, "1");
		for (String category : HaSyncService.CATEGORIES) {
			assertTrue((form.get("syncId") + ":" + sync.fingerprint(category))
					.equals(settings.get("ha.sync." + PEER_ID + "." + category)), category);
		}
		assertSame();

		// 已經一致：排程再檢查幾次也不重送
		for (int i = 0; i < 3; i++) {
			check();
		}
		assertEquals(1, standby.packs.size());
		assertSame();
	}

	/** 套用 A 之後、打包之前又存了 B：B 不能送出去，要等套用 B */
	@Test
	void savedButNotAppliedStaysOnThePrimary() throws Exception {
		standby.onceAsked.set(() -> save("2"));
		apply();
		awaitIdle();
		assertNull(standby.onceAsked.get(), "真的在打包之前存的");
		assertEquals(0, standby.gatedCalls());
		assertState("pendingApply", messages.get("remoteStr.haSyncPendingApply"));

		// 重試也一樣
		check();
		check();
		assertEquals(0, standby.gatedCalls());
		assertState("pendingApply", messages.get("remoteStr.haSyncPendingApply"));
		SyncResult result = auto.syncNow();
		assertFalse(result.ok());
		assertEquals("pendingApply", result.step());
		assertEquals(messages.get("remoteStr.haSyncPendingApply"), result.reason());
		assertEquals(0, standby.gatedCalls());

		apply();
		awaitIdle();
		assertEquals(1, standby.packs.size());
		assertSent(0, "2");
		assertSame();
	}

	/** 備機卡住、回錯或斷線，主機套用都照常成功；卡住時還能再套用，也沒有人持有設定鎖 */
	@ParameterizedTest
	@ValueSource(strings = { "stuck", "error", "disconnected" })
	void applyDoesNotWaitForTheStandby(String problem) throws Exception {
		switch (problem) {
			case "stuck" -> standby.onPack = this::awaitAnswer;
			case "error" -> standby.packStatus = 500;
			default -> standby.reply = form -> null;
		}

		assertTrue(apply().getObj().toString().contains(messages.get("confStr.reloadSuccess")));
		await(() -> !standby.packs.isEmpty());

		if ("stuck".equals(problem)) {
			assertState("syncing", null);
			save("2");
			assertTrue(apply().getObj().toString().contains(messages.get("confStr.reloadSuccess")));
			assertEquals(1, standby.packs.size());
			answer.countDown();
		} else {
			awaitIdle();
			assertEquals("retrying", auto.state().get("state"));
			assertFalse(auto.state().get("reason").toString().isBlank());
			standby.packStatus = 200;
			standby.reply = null;
			check();
		}
		awaitIdle();
		assertSame();
	}

	@Test
	void sending_doesNotHoldTheConfLock() throws Exception {
		System.setProperty(TIMEOUT_PROPERTY, "1");
		List<ConfWriteLock.Result> locks = new CopyOnWriteArrayList<>();
		Runnable tryLock = () -> {
			locks.add(ConfWriteLock.tryAcquire("op=test"));
			if (locks.get(locks.size() - 1) == ConfWriteLock.Result.ACQUIRED) {
				ConfWriteLock.unlock();
			}
		};
		standby.onceAsked.set(tryLock);
		standby.onPack = tryLock;
		apply();
		awaitIdle();
		assertEquals(List.of(ConfWriteLock.Result.ACQUIRED, ConfWriteLock.Result.ACQUIRED), locks);
		assertSame();
	}

	/** 沒有確認載入成功就不算套用：一個請求都沒有 */
	@ParameterizedTest
	@ValueSource(strings = { "nginx: [emerg] unknown directive", "nginx: [error] invalid PID number",
			"nginx: [alert] kill(9, 1) failed (3: No such process)", "sh: nginx: not found" })
	void failedReload_sendsNothing(String output) throws Exception {
		reloadSays(output);
		replace();
		conf.reload(null, null, null);
		awaitIdle();
		assertEquals(List.of(), standby.calls);
	}

	@ParameterizedTest
	@ValueSource(strings = { "backup", "disabled" })
	void notTheActivePrimary_sendsNothing(String role) throws Exception {
		if ("backup".equals(role)) {
			haService.save(config("backup"));
			// 就算留著節點 id 也不送
			settings.set("ha.peerId", PEER_ID);
		} else {
			haService.clear();
		}
		apply();
		check();
		SyncResult result = auto.syncNow();
		awaitIdle();
		assertFalse(result.ok());
		assertEquals(List.of(), standby.calls);
		assertNull(auto.state());
	}

	@Test
	void trigger_neverThrows() {
		sync.haService = new HaService() {
			@Override
			public HaConfig load() {
				throw new IllegalStateException("private detail");
			}
		};
		try (LogCapture log = LogCapture.attach(HaAutoSyncService.class)) {
			auto.trigger();
			assertEquals(List.of("Automatic sync not started (IllegalStateException)"), log.messages());
		}
		sync.haService = haService;
	}

	// ---- 放行條件 ----

	private static Stream<Arguments> notReadyCases() {
		return Stream.of("noPairKey", "unconfirmed", "version")
				.flatMap(kind -> Stream.of("apply", "retry", "renew", "renewRetry").map(trigger -> Arguments.of(kind, trigger)));
	}

	/** 沒有放行：不管由什麼觸發都不送，待推的留著；放行後由排程全部補送 */
	@ParameterizedTest
	@MethodSource("notReadyCases")
	void notReady_sendsNothingUntilReady(String kind, String trigger) throws Exception {
		Cert cert = cert("a.test");
		apply();
		awaitIdle();
		assertSame();
		standby.calls.clear();
		standby.packs.clear();

		notReady(kind);
		boolean renew = trigger.startsWith("renew");
		if (renew) {
			cert = renewed(cert);
			assertFalse(sync.pushCertToPeer(cert.getId()));
			if ("renewRetry".equals(trigger)) {
				assertFalse(sync.pushCertToPeer(null));
			}
		} else {
			save("2");
			apply();
			if ("retry".equals(trigger)) {
				awaitIdle();
				check();
			}
		}
		awaitIdle();
		assertEquals(0, standby.gatedCalls());
		assertEquals(renew ? cert.getId() : null, settings.get("ha.certPushIds"));
		assertEquals(renew ? "true" : null, settings.get("ha.certPushPending"));
		assertEquals(Map.of(), sync.pending(PEER_ID), "沒有送出，不是失敗");
		assertFalse(sync.changedSince(PEER_ID).isEmpty(), "差異留著");
		assertState("unknown", null);
		assertFalse(auto.syncNow().ok());
		assertEquals(0, standby.gatedCalls());

		// 仍然先看有沒有待套用
		save("3");
		assertState("pendingApply", messages.get("remoteStr.haSyncPendingApply"));
		apply();
		check();
		assertState("unknown", null);
		assertEquals(0, standby.gatedCalls());

		ready();
		check();
		assertNull(settings.get("ha.certPushIds"));
		assertNull(settings.get("ha.certPushPending"));
		assertTrue(standby.packs.stream().anyMatch(form -> workers(form).equals("3")));
		assertSame();
	}

	/** 沒有放行時不管備機連不連得到，都不算失敗；放行後也不會顯示成重試中 */
	@Test
	void notReady_standbyOffline_isNotAFailure() throws Exception {
		notReady("unconfirmed");
		standby.down = true;
		try (LogCapture log = LogCapture.attach(HaAutoSyncService.class)) {
			apply();
			awaitIdle();
			assertEquals("notReady", auto.syncNow().step());
			assertEquals(List.of(), log.messages());
		}
		assertEquals(List.of(), standby.calls);
		ready();
		assertState("syncing", null);
	}

	/** 打包之前、送出之前條件變了：不送，也不算失敗 */
	@Test
	void notReadyMeanwhile_isNotSent() throws Exception {
		standby.onceAsked.set(() -> notReady("unconfirmed"));
		apply();
		awaitIdle();
		assertNull(standby.onceAsked.get());
		assertEquals(0, standby.gatedCalls());
		assertState("unknown", null);

		ready();
		check();
		assertEquals(1, standby.packs.size());
		assertSame();
	}

	// ---- 失敗與重試 ----

	/** 要不要補送看存下的同步基準：重新啟動後沒有記憶體的資料也一樣 */
	@Test
	void rebuiltService_stillDelivers() throws Exception {
		standby.down = true;
		apply();
		awaitIdle();
		assertEquals("retrying", auto.state().get("state"));

		useNewService();
		standby.down = false;
		check();
		assertEquals(1, standby.packs.size());
		assertSent(0, "1");
		assertSame();
	}

	/** 備機寫入了但沒有確認套用：重新啟動後仍顯示重試中，也會補送 */
	@Test
	void rebuiltServiceAfterFailedApply_stillDelivers() throws Exception {
		standby.apply = failedAt("reload", "\"peer detail\"");
		apply();
		awaitIdle();

		useNewService();
		assertState("retrying", MessageArgs.fillArgs(messages.get("remoteStr.haApplyPending"), messages.get("serverStr.all")));
		standby.apply = APPLY_OK;
		check();
		assertEquals(2, standby.packs.size());
		assertSame();
	}

	@Test
	void appliedTwiceWhileSending_sendsOnlyTheLatest() throws Exception {
		standby.onPack = this::awaitAnswer;
		apply();
		await(() -> !standby.packs.isEmpty());
		save("2");
		apply();
		save("3");
		apply();
		assertEquals(1, standby.packs.size());

		answer.countDown();
		awaitIdle();
		assertEquals(2, standby.packs.size());
		assertSent(1, "3");
		assertSame();
	}

	@Test
	void standbyOffline_deliversAfterItIsBack() throws Exception {
		standby.down = true;
		assertTrue(apply().isSuccess());
		awaitIdle();
		String down = MessageArgs.fillArgs(messages.get("remoteStr.haStandbyDown"), PEER_IP);
		assertState("retrying", down);
		check();
		assertState("retrying", down);
		assertEquals(0, standby.gatedCalls());

		// 重試途中仍是重試中，成功才變一致
		standby.down = false;
		standby.onPack = this::awaitAnswer;
		task.haConfigCheck();
		await(() -> !standby.packs.isEmpty());
		assertState("retrying", down);
		answer.countDown();
		awaitIdle();
		assertEquals(1, standby.packs.size());
		assertSame();
	}

	/** 離線但沒有東西要送：不是同步失敗 */
	@Test
	void standbyOffline_nothingToSend_isUnknown() throws Exception {
		apply();
		awaitIdle();
		standby.down = true;
		check();
		assertState("unknown", null);
		standby.down = false;
		check();
		assertSame();
		assertEquals(1, standby.packs.size());
	}

	/** 存下的判斷已經是一致：補送檢查不問備機；整個定期檢查只有判斷那一次 */
	@Test
	void retryWhenAlreadySame_doesNotAskThePeer() throws Exception {
		apply();
		awaitIdle();
		assertSame();
		standby.calls.clear();
		try (LogCapture log = LogCapture.attach(HaAutoSyncService.class)) {
			auto.retry();
			awaitIdle();
			assertEquals(List.of(), standby.calls);
			check();
			assertEquals(List.of(SYNC_STATE), standby.calls, "判斷是否一致時問的");
			assertEquals(List.of(), log.messages());
		}
		assertEquals(1, standby.packs.size());
		assertEquals(Map.of(), sync.pending(PEER_ID));
		assertState("same", null);
	}

	/** 兩台本來就一致，只是那一次連不到：連得到之後確認一致就好，不再送一次讓備機重新載入 */
	@Test
	void failedWhileAlreadySame_isNotSentAgain() throws Exception {
		apply();
		awaitIdle();
		standby.down = true;
		assertFalse(auto.syncNow().ok());
		assertEquals("retrying", auto.state().get("state"));

		standby.down = false;
		check();
		assertEquals(1, standby.packs.size());
		assertSame();
	}

	/** 兩台的編號相符，但有一台記著沒有確認套用：要再送 */
	@ParameterizedTest
	@ValueSource(strings = { "primary", "standby" })
	void sameBaselineButNotApplied_isSentAgain(String recordedOn) throws Exception {
		apply();
		awaitIdle();
		if ("primary".equals(recordedOn)) {
			standby.apply = failedAt("check", "null");
			assertFalse(auto.syncNow().ok());
			standby.apply = APPLY_OK;
			standby.pending.clear();
			assertFalse(sync.pending(PEER_ID).isEmpty());
		} else {
			standby.pending.put("http", "failed");
		}
		standby.packs.clear();

		check();
		assertEquals(1, standby.packs.size());
		assertSame();
	}

	/** 打包時出錯：主機套用不受影響，之後會重試；同樣的錯誤只記一次，不帶例外的文字 */
	@Test
	void packFails_isRetried() throws Exception {
		CertService real = (CertService) ReflectUtil.getFieldValue(confService, "certService");
		ReflectUtil.setFieldValue(confService, "certService", new CertService() {
			@Override
			public String getAcmeZipBase64() {
				throw new IllegalStateException("private detail");
			}
		});
		try (LogCapture log = LogCapture.attach(HaAutoSyncService.class)) {
			apply();
			awaitIdle();
			check();
			check();
			assertEquals(List.of("Automatic sync failed (IllegalStateException)", "Automatic sync to the standby not confirmed (error)"),
					log.messages());
		}
		assertEquals(0, standby.gatedCalls());
		assertState("retrying", MessageArgs.fillArgs(messages.get("remoteStr.haApplyPending"), messages.get("serverStr.all")));

		ReflectUtil.setFieldValue(confService, "certService", real);
		check();
		assertSame();
	}

	@ParameterizedTest
	@CsvSource({ "files,haFiles", "check,haCheck", "replace,haApplyStep", "reload,haReload" })
	void standbyStepFails_reasonNamesIt(String step, String key) throws Exception {
		// 備機給的原因已經寫明是哪一步
		String detail = "files".equals(step) ? messages.get("remoteStr.haFiles")
				: MessageArgs.fillArgs(messages.get("remoteStr." + key), "detail-" + step);
		standby.apply = failedAt(step, JSONUtil.quote(detail));
		apply();
		awaitIdle();
		assertState("retrying", MessageArgs.fillArgs(messages.get("remoteStr.haSyncReason"), detail));
		assertEquals(HaSyncService.CATEGORIES, List.copyOf(sync.pending(PEER_ID).keySet()));
		assertNull(settings.get("ha.sync." + PEER_ID + ".basic"), "沒有確認就不記基準");

		// 沒有給原因時也要看得出是哪一步
		standby.apply = failedAt(step, "null");
		SyncResult result = auto.syncNow();
		assertFalse(result.ok());
		assertEquals(step, result.step());
		String own = "files".equals(step) ? messages.get("remoteStr.haFiles")
				: MessageArgs.fillArgs(messages.get("remoteStr." + key), "-");
		assertEquals(MessageArgs.fillArgs(messages.get("remoteStr.haSyncReason"), own), result.reason());

		standby.apply = APPLY_OK;
		check();
		assertEquals(Map.of(), sync.pending(PEER_ID));
		assertSame();
	}

	/** 回執少了任何一項都不算送達 */
	@ParameterizedTest
	@ValueSource(strings = { "syncId", "categories", "nullCategory", "apply", "filesOk", "filesOkFalse", "rejected" })
	void incompleteReceipt_isNotConfirmed(String missing) throws Exception {
		standby.reply = form -> switch (missing) {
			case "syncId" -> receipt("another", HaSyncService.CATEGORIES, APPLY_OK, "true");
			case "categories" -> receipt(form.get("syncId"), HaSyncService.CATEGORIES.subList(0, 8), APPLY_OK, "true");
			case "nullCategory" -> receipt(form.get("syncId"), HaSyncService.CATEGORIES, APPLY_OK, "true").replace("\"basic\"", "null");
			case "apply" -> receipt(form.get("syncId"), HaSyncService.CATEGORIES, "null", "true");
			case "filesOk" -> receipt(form.get("syncId"), HaSyncService.CATEGORIES, APPLY_OK, "null");
			case "filesOkFalse" -> receipt(form.get("syncId"), HaSyncService.CATEGORIES, APPLY_OK, "false");
			default -> "{\"success\":false,\"msg\":\"cannot write\"}";
		};
		apply();
		awaitIdle();
		assertEquals("retrying", auto.state().get("state"));
		if ("rejected".equals(missing)) {
			assertEquals("cannot write", auto.state().get("reason"));
		} else if ("nullCategory".equals(missing)) {
			assertState("retrying", unknownReceipt());
		}
		assertNull(settings.get("ha.sync." + PEER_ID + ".basic"));
		assertEquals(HaSyncService.CATEGORIES, List.copyOf(sync.pending(PEER_ID).keySet()));

		standby.reply = null;
		check();
		assertSame();
	}

	/** 交來的回執類別裡有 null：算回執不符，不算途中出錯 */
	@Test
	void nullCategoryInTheReceipt_isAMismatch() throws Exception {
		List<String> categories = new ArrayList<>(HaSyncService.CATEGORIES);
		categories.set(0, null);
		sync.remoteController = new RemoteController() {
			@Override
			public AsycPushResult pushAsycPackResult(Remote remoteTo, String json, String adminName, Map<String, String> extra) {
				return new AsycPushResult(true, null, extra.get("syncId"), categories, new HaApplyResult(true, null, false, null), true);
			}
		};
		apply();
		awaitIdle();
		SyncResult result = auto.syncNow();
		assertFalse(result.ok());
		assertEquals("receipt", result.step());
		assertEquals(unknownReceipt(), result.reason());
		assertEquals(HaSyncService.CATEGORIES, List.copyOf(sync.pending(PEER_ID).keySet()));
	}

	private String unknownReceipt() {
		return MessageArgs.fillArgs(messages.get("remoteStr.haSyncReason"), messages.get("remoteStr.haUnknown"));
	}

	/** 備機一直不回：有上限，之後照樣重試 */
	@Test
	void standbyNeverReplies_isRetried() throws Exception {
		sync.certPushWaitMs = 200;
		standby.onPack = this::awaitAnswer;
		apply();
		awaitIdle();
		assertEquals("retrying", auto.state().get("state"));

		sync.certPushWaitMs = 30_000;
		standby.onPack = () -> {
		};
		check();
		assertSame();
	}

	/** 備機自己改過，或憑證目錄沒有打包成功 */
	@Test
	void standbyChanged_isSentAgain() throws Exception {
		apply();
		awaitIdle();
		standby.changed.add("http");
		check();
		assertEquals(2, standby.packs.size());
		assertSame();
	}

	@Test
	void certificatesNotPacked_isNotSent() throws Exception {
		CertService real = (CertService) ReflectUtil.getFieldValue(confService, "certService");
		ReflectUtil.setFieldValue(confService, "certService", new CertService() {
			@Override
			public String getAcmeZipBase64() {
				return null;
			}

			@Override
			public String getCertZipBase64() {
				return null;
			}
		});
		apply();
		awaitIdle();
		assertEquals(0, standby.gatedCalls());
		assertState("retrying", messages.get("remoteStr.haFiles"));
		assertEquals(Map.of(), sync.pending(PEER_ID), "沒有送出，備機沒有變動");

		ReflectUtil.setFieldValue(confService, "certService", real);
		check();
		assertSame();
	}

	/** 每 30 秒重試一次，同樣的原因只記一次；備機給的文字不進日誌 */
	@Test
	void sameFailure_isLoggedOnce() throws Exception {
		try (LogCapture log = LogCapture.attach(HaAutoSyncService.class)) {
			standby.apply = failedAt("check", "\"peer detail\"");
			apply();
			awaitIdle();
			check();
			check();
			assertEquals(List.of("Automatic sync to the standby not confirmed (check)"), log.messages());
			standby.apply = APPLY_OK;
			check();
			assertEquals(List.of("Automatic sync to the standby not confirmed (check)", "Automatic sync recovered"), log.messages());
		}
	}

	// ---- 和續期推送同時發生 ----

	/** 同步途中續期：推送不等它，結束後兩者都完成 */
	@Test
	void renewedWhileSyncing_bothFinish() throws Exception {
		Cert cert = cert("a.test");
		standby.onPack = this::awaitAnswer;
		apply();
		await(() -> !standby.packs.isEmpty());

		Cert renewed = renewed(cert);
		assertFalse(sync.pushCertToPeer(renewed.getId()), "不等還在進行的同步");
		assertEquals(renewed.getId(), settings.get("ha.certPushIds"));
		answer.countDown();
		awaitIdle();

		assertBothFinished();
		assertEquals(2, standby.packs.size());
		assertEquals("cert", standby.packs.get(1).get("syncCategories"));
	}

	/** 續期推送途中套用：同步等它結束再送 */
	@Test
	void appliedWhilePushingCert_bothFinish() throws Exception {
		Cert cert = cert("a.test");
		apply();
		awaitIdle();
		standby.packs.clear();
		standby.onPack = this::awaitAnswer;
		Cert renewed = renewed(cert);
		Thread push = new Thread(() -> sync.pushCertToPeer(renewed.getId()));
		push.start();
		await(() -> !standby.packs.isEmpty());

		save("2");
		apply();
		assertEquals(1, standby.packs.size());
		answer.countDown();
		push.join(20_000);
		assertFalse(push.isAlive());
		awaitIdle();

		assertBothFinished();
		assertEquals(List.of("cert", String.join(",", HaSyncService.CATEGORIES)),
				standby.packs.stream().map(form -> form.get("syncCategories")).toList());
		assertSent(1, "2");
	}

	/** 續期的憑證一直推不出去：9 類送到之後就算一致，不會每次檢查都重送；憑證另外看 certPushPending */
	@Test
	void stuckCert_doesNotResendTheNineCategories() throws Exception {
		Cert cert = cert("a.test");
		apply();
		awaitIdle();
		Cert renewed = renewed(cert);
		Files.delete(Path.of(renewed.getPem()));
		assertFalse(sync.pushCertToPeer(renewed.getId()));
		assertEquals(1, standby.packs.size());

		for (int i = 0; i < 3; i++) {
			check();
			assertEquals(2, standby.packs.size());
			assertEquals("true", settings.get("ha.certPushPending"));
			assertEquals("different", settings.get("ha.configSame"), "憑證還沒推完，不可以寫成一致");
			assertState("same", null);
		}

		write(renewed);
		check();
		assertBothFinished();
		assertEquals(3, standby.packs.size());
		assertEquals("cert", standby.packs.get(2).get("syncCategories"));
	}

	private void assertBothFinished() {
		assertNull(settings.get("ha.certPushIds"));
		assertNull(settings.get("ha.certPushPending"));
		assertEquals(List.of(), sync.changedSince(PEER_ID));
		assertSame();
	}

	// ---- 途中有變動 ----

	/** 傳送途中停用或換了配對：結果不屬於現在這一組，什麼都不寫 */
	@ParameterizedTest
	@CsvSource({ "true,false", "true,true", "false,false", "false,true" })
	void pairChangedWhileSending_writesNothing(boolean delivered, boolean repaired) throws Exception {
		if (!delivered) {
			standby.apply = failedAt("check", "null");
		}
		standby.onPack = () -> {
			haService.clear();
			if (repaired) {
				HaConfig old = config("master");
				haService.save(new HaConfig("master", old.vip(), "another-node", old.peerIp(), old.selfIp(), old.iface(), old.prefix(),
						old.routerId(), old.authPass()));
			}
		};
		apply();
		awaitIdle();
		assertEquals(1, standby.packs.size());
		for (String peer : List.of(PEER_ID, "another-node")) {
			assertNull(settings.get("ha.sync." + peer + ".basic"));
			assertEquals(Map.of(), sync.pending(peer));
		}
		if (repaired) {
			assertState("unknown", null);
		} else {
			assertNull(auto.state());
		}
	}

	/** 送出之前換了配對：這一輪不送，由新配對的下一次檢查送 */
	@Test
	void pairChangedBeforeSending_isNotSent() throws Exception {
		standby.onceAsked.set(() -> {
			haService.clear();
			haService.save(new HaConfig("master", "192.0.2.100", "another-node", PEER_IP, "192.0.2.12", "eth1", 24, 251, AUTH_PASS));
			ready();
		});
		apply();
		awaitIdle();
		assertNull(standby.onceAsked.get());
		assertEquals(0, standby.gatedCalls());
		assertState("syncing", null);

		check();
		assertEquals(1, standby.packs.size());
		assertNull(settings.get("ha.sync." + PEER_ID + ".basic"));
		assertSame();
	}

	/** 上一組配對的失敗不帶到下一組 */
	@Test
	void failureOfTheOldPair_isForgotten() throws Exception {
		standby.down = true;
		apply();
		awaitIdle();
		assertEquals("retrying", auto.state().get("state"));
		haService.clear();
		assertNull(auto.state());
		standby.down = false;
		haService.save(new HaConfig("master", "192.0.2.101", PEER_ID, PEER_IP, "192.0.2.12", "eth1", 24, 251, AUTH_PASS));
		ready();
		assertState("syncing", null);
	}

	// ---- 直接呼叫與狀態 ----

	@Test
	void syncNow_waitsForTheResult() throws Exception {
		apply();
		awaitIdle();
		SyncResult result = auto.syncNow();
		assertTrue(result.ok());
		assertNull(result.step());
		assertNull(result.reason());
		assertEquals(2, standby.packs.size());

		standby.down = true;
		result = auto.syncNow();
		assertFalse(result.ok());
		assertEquals("connect", result.step());
		assertEquals(MessageArgs.fillArgs(messages.get("remoteStr.haStandbyDown"), PEER_IP), result.reason());
	}

	/** 設定鎖一直被占用：不送也不算失敗，之後由排程補送 */
	@Test
	void confLockBusy_isSentLater() throws Exception {
		System.setProperty(TIMEOUT_PROPERTY, "1");
		standby.down = true;
		apply();
		awaitIdle();
		useNewService();
		standby.down = false;
		ConfWriteLock.lock();
		try {
			SyncResult result = auto.syncNow();
			assertFalse(result.ok());
			assertEquals("busy", result.step());
			assertEquals(messages.get("confStr.busyRetry"), result.reason());
		} finally {
			ConfWriteLock.unlock();
		}
		assertEquals(0, standby.gatedCalls());
		check();
		assertSame();
	}

	/** 待套用 → 重試中 → 同步中 → 無法判斷 → 一致，取最前面的 */
	@Test
	void state_pendingApplyComesFirst() throws Exception {
		standby.apply = failedAt("check", "null");
		apply();
		awaitIdle();
		assertEquals("retrying", auto.state().get("state"));
		save("2");
		assertState("pendingApply", messages.get("remoteStr.haSyncPendingApply"));
		save("1");
		assertEquals("retrying", auto.state().get("state"));

		standby.apply = APPLY_OK;
		standby.onPack = this::awaitAnswer;
		apply();
		await(() -> standby.packs.size() == 2);
		assertEquals("retrying", auto.state().get("state"), "成功才變");
		save("2");
		assertState("pendingApply", messages.get("remoteStr.haSyncPendingApply"));
		save("1");
		answer.countDown();
		awaitIdle();
		assertSame();
	}

	/** 只是在檢查、還沒有要送：不顯示同步中 */
	@Test
	void state_checkingIsNotSyncing() throws Exception {
		apply();
		awaitIdle();
		settings.set("ha.configSame", "unknown");
		AtomicReference<Map<String, Object>> seen = new AtomicReference<>();
		standby.onceAsked.set(() -> seen.set(auto.state()));
		auto.retry();
		awaitIdle();
		assertNull(standby.onceAsked.get());
		assertEquals("unknown", seen.get().get("state"));
		assertEquals(1, standby.packs.size());
	}

	/** 讀狀態不問備機，也不等設定鎖 */
	@Test
	void state_neverAsksNorWaits() throws Exception {
		apply();
		awaitIdle();
		standby.calls.clear();
		CountDownLatch locked = new CountDownLatch(1);
		CountDownLatch done = new CountDownLatch(1);
		Thread holder = new Thread(() -> {
			ConfWriteLock.lock();
			try {
				locked.countDown();
				done.await(40, TimeUnit.SECONDS);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			} finally {
				ConfWriteLock.unlock();
			}
		});
		holder.start();
		assertTrue(locked.await(20, TimeUnit.SECONDS));
		try {
			assertState("same", null);
			assertTrue(holder.isAlive(), "讀完時鎖還被占用");
		} finally {
			done.countDown();
			holder.join(20_000);
		}
		assertEquals(List.of(), standby.calls);
	}

	/** 升級前就在用的主機沒有記錄：線上檔案相同就由排程建立，不必再套用一次 */
	@Test
	void noRecord_isBuiltByTheCheck() throws Exception {
		apply();
		awaitIdle();
		HaSyncService.CATEGORIES.forEach(category -> settings.remove("ha.applied." + category));
		assertState("pendingApply", messages.get("remoteStr.haSyncPendingApply"));
		check();
		assertSame();
		assertEquals(1, standby.packs.size());
	}

	// ---- 帳號與郵件設定 ----

	/** 依序是 9 類、帳號、郵件設定。立即同步沒有變更也全部送；套用只送有變更的，備機的登入授權才不會每次都作廢 */
	@Test
	void syncNow_sendsEverythingInOrder() throws Exception {
		useAccounts();
		AtomicReference<Map<String, Object>> seen = new AtomicReference<>();
		standby.onReceive.put(SYNC_MAIL, () -> seen.set(auto.state()));
		apply();
		awaitIdle();
		assertEquals(List.of(SET_PACK, SYNC_ACCOUNTS, SYNC_MAIL), standby.gated());
		assertEquals("same", seen.get().get("state"), "只剩郵件設定還在送");
		assertEquals(true, seen.get().get("mailPending"));
		assertSame();

		standby.calls.clear();
		assertTrue(auto.syncNow().ok());
		assertEquals(List.of(SET_PACK, SYNC_ACCOUNTS, SYNC_MAIL), standby.gated());
		assertSame();

		standby.calls.clear();
		save("2");
		apply();
		awaitIdle();
		assertEquals(List.of(SET_PACK), standby.gated());
		assertSame();
	}

	/** 改帳號或收件人不必套用：下一次檢查只送那一項，9 類不重送 */
	@ParameterizedTest
	@ValueSource(strings = { "accounts", "mail" })
	void changedPart_isSentByTheCheck(String part) throws Exception {
		boolean account = "accounts".equals(part);
		useAccounts();
		apply();
		awaitIdle();
		standby.calls.clear();
		check();
		assertEquals(List.of(), standby.gated());

		if (account) {
			saveAccount("renamed");
		} else {
			settings.set("mail", "second@example.com");
		}
		assertState(account ? "syncing" : "same", null, !account);
		check();
		assertEquals(List.of(account ? SYNC_ACCOUNTS : SYNC_MAIL), standby.gated());
		Map<String, String> form = standby.accountForms.get(standby.accountForms.size() - 1);
		assertTrue(account ? form.get("accounts").contains("\"renamed\"") : "second@example.com".equals(form.get("mail")));
		assertSame();
		check();
		assertEquals(1, standby.gatedCalls());
	}

	/** 有未套用的修改時 9 類不送；帳號與郵件設定和套用無關，照送 */
	@Test
	void unapplied_accountsAndMailAreStillSent() throws Exception {
		useAccounts();
		apply();
		awaitIdle();
		standby.calls.clear();
		save("2");
		saveAccount("renamed");
		settings.set("mail", "second@example.com");
		check();
		assertEquals(List.of(SYNC_ACCOUNTS, SYNC_MAIL), standby.gated());
		assertState("pendingApply", messages.get("remoteStr.haSyncPendingApply"));

		SyncResult result = auto.syncNow();
		assertFalse(result.ok());
		assertEquals("pendingApply", result.step());
		assertEquals(List.of(SYNC_ACCOUNTS, SYNC_MAIL, SYNC_ACCOUNTS, SYNC_MAIL), standby.gated());
	}

	/** 還不能送時，三種觸發都不送帳號與郵件設定，差異留到放行之後 */
	@ParameterizedTest
	@CsvSource({ "noPairKey,check", "noPairKey,syncNow", "noPairKey,apply", "unconfirmed,check", "unconfirmed,syncNow",
			"unconfirmed,apply", "version,check", "version,syncNow", "version,apply" })
	void notReady_accountsAndMailWait(String kind, String trigger) throws Exception {
		useAccounts();
		notReady(kind);
		apply();
		awaitIdle();
		switch (trigger) {
			case "check" -> check();
			case "syncNow" -> assertFalse(auto.syncNow().ok());
			default -> apply();
		}
		awaitIdle();
		assertEquals(List.of(), standby.gated());
		assertState("unknown", null, true);

		ready();
		assertState("syncing", null, true);
		check();
		assertEquals(List.of(SET_PACK, SYNC_ACCOUNTS, SYNC_MAIL), standby.gated());
		assertSame();
	}

	/** 備機不收帳號：9 類已送達但還不算一致，每次檢查重試，重新啟動後也一樣 */
	@ParameterizedTest
	@ValueSource(booleans = { false, true })
	void accountsRefused_isRetried(boolean restarted) throws Exception {
		useAccounts();
		standby.refused.add(SYNC_ACCOUNTS);
		String reason = MessageArgs.fillArgs(messages.get("remoteStr.haApplyPending"), messages.get("remoteStr.haStepAccounts"));
		try (LogCapture log = LogCapture.attach(HaAutoSyncService.class)) {
			apply();
			awaitIdle();
			assertState("retrying", reason, true);
			check();
			assertState("retrying", reason, true);
			assertEquals(List.of(SET_PACK, SYNC_ACCOUNTS, SYNC_ACCOUNTS), standby.gated());
			SyncResult result = auto.syncNow();
			assertFalse(result.ok());
			assertEquals("accounts", result.step());
			assertEquals(reason, result.reason());
			assertEquals(List.of("Automatic sync to the standby not confirmed (accounts)"), log.messages());

			if (restarted) {
				useNewService();
				assertState("syncing", null, true);
			}
			standby.refused.clear();
			check();
			assertSame();
			check();
			assertEquals(restarted ? 1 : 2, log.messages().size(), "恢復只記一次");
		}
		assertEquals(List.of(SET_PACK, SYNC_ACCOUNTS, SYNC_ACCOUNTS, SET_PACK, SYNC_ACCOUNTS, SYNC_ACCOUNTS, SYNC_MAIL), standby.gated());
	}

	/** 只有郵件設定沒有送到：設定仍是一致，另外標示郵件待同步 */
	@Test
	void mailRefused_keepsTheStateSame() throws Exception {
		useAccounts();
		standby.refused.add(SYNC_MAIL);
		apply();
		awaitIdle();
		assertState("same", null, true);
		SyncResult result = auto.syncNow();
		assertFalse(result.ok());
		assertEquals("mail", result.step());
		assertState("same", null, true);

		// 之後才改的帳號還沒送過，不算失敗
		saveAccount("renamed");
		assertState("syncing", null, true);
		standby.refused.clear();
		standby.calls.clear();
		check();
		assertEquals(List.of(SYNC_ACCOUNTS, SYNC_MAIL), standby.gated());
		assertSame();
	}

	/** 讀帳號時丟例外：9 類照常送達，背景執行緒不停；例外訊息不往外帶，也不重複記 */
	@Test
	void accountsError_isContained() throws Exception {
		accounts = new HaAccountSync() {
			@Override
			SyncResult push(Remote peer, boolean all, BooleanSupplier ready) {
				throw new IllegalStateException("from the database");
			}

			@Override
			boolean accountsPending() {
				return true;
			}

			@Override
			public boolean mailPending() {
				return true;
			}
		};
		auto.haAccountSync = accounts;
		try (LogCapture log = LogCapture.attach(HaAutoSyncService.class)) {
			apply();
			awaitIdle();
			check();
			SyncResult result = auto.syncNow();
			assertFalse(result.ok());
			assertEquals("error", result.step());
			String reason = MessageArgs.fillArgs(messages.get("remoteStr.haApplyPending"), messages.get("serverStr.all"));
			assertEquals(reason, result.reason());
			assertState("retrying", reason, true);
			assertEquals(List.of("Automatic sync of accounts and mail settings failed (IllegalStateException)",
					"Automatic sync to the standby not confirmed (error)"), log.messages());
		}
		assertEquals(2, standby.packs.size());
	}

	/** 帳號送出之後才變成不能送：郵件設定不送，也不會送給新的配對 */
	@ParameterizedTest
	@ValueSource(strings = { "unconfirmed", "disabled", "otherPair" })
	void stoppedAfterAccounts_mailIsNotSent(String kind) throws Exception {
		useAccounts();
		standby.onReceive.put(SYNC_ACCOUNTS, () -> {
			switch (kind) {
				case "disabled" -> haService.clear();
				case "otherPair" -> haService.save(new HaConfig("master", "192.0.2.101", PEER_ID, PEER_IP, "192.0.2.12", "eth1", 24, 251,
						AUTH_PASS));
				default -> notReady(kind);
			}
		});
		apply();
		awaitIdle();
		assertEquals(List.of(SET_PACK, SYNC_ACCOUNTS), standby.gated());
		if (!"disabled".equals(kind)) {
			assertEquals(true, auto.state().get("mailPending"));
		}
	}

	/** 備機關機時改了收件人：開機之後補送 */
	@Test
	void mailChangedWhileDown_isSentAfterRecovery() throws Exception {
		useAccounts();
		apply();
		awaitIdle();
		standby.down = true;
		settings.set("mail", "second@example.com");
		check();
		assertEquals(true, auto.state().get("mailPending"));

		standby.down = false;
		check();
		assertEquals(false, auto.state().get("mailPending"));
		assertEquals("second@example.com", standby.accountForms.get(standby.accountForms.size() - 1).get("mail"));
	}

	// ---- 共用 ----

	/** 換成真的帳號與郵件設定同步 */
	private void useAccounts() {
		accounts = new HaAccountSync();
		accounts.sqlHelper = sql;
		accounts.settingService = settings;
		accounts.haPeerService = peers;
		accounts.m = messages;
		auto.haAccountSync = accounts;
		saveAccount("root");
		settings.set("mail", "first@example.com");
	}

	/** 每次都存成新的一列，理由同 {@link #save} */
	private void saveAccount(String name) {
		Admin admin = new Admin();
		admin.setId("1");
		admin.setName(name);
		admin.setType(0);
		sql.insertOrUpdate(admin);
	}

	private void useNewService() {
		auto = new HaAutoSyncService();
		auto.haAccountSync = accounts;
		auto.settingService = settings;
		auto.confService = confService;
		auto.haPeerService = peers;
		auto.haSyncService = sync;
		auto.haAppliedConf = applied;
		auto.m = messages;
		ReflectUtil.setFieldValue(conf, "haAutoSyncService", auto);
		ReflectUtil.setFieldValue(task, "haAutoSyncService", auto);
	}

	private HaConfig config(String role) {
		return new HaConfig(role, "192.0.2.100", PEER_ID, PEER_IP, "192.0.2.12", "eth1", 24, 251, AUTH_PASS);
	}

	private void pair(String role) {
		haService.save(config(role));
		// 節點那一列也在：沒有專用授權的舊配對照樣找得到對方，不送是因為放行條件
		Remote node = new Remote();
		node.setId(PEER_ID);
		node.setProtocol("http");
		node.setIp(PEER_IP);
		node.setPort(standby.server.getAddress().getPort());
		node.setCreditKey(DigestUtil.sha256Hex(TestEnv.fixturePass("credit")));
		sql.insertOrUpdate(node);
		ready();
	}

	private void ready() {
		settings.remove("ha.rekey");
		settings.set("ha.peerProtocol", "http");
		settings.set("ha.peerPort", String.valueOf(standby.server.getAddress().getPort()));
		settings.set("ha.pairKey", PAIR_KEY);
	}

	private void notReady(String kind) {
		if ("noPairKey".equals(kind)) {
			settings.remove("ha.pairKey");
		} else {
			settings.set("ha.rekey", kind);
		}
	}

	/** 每次都存成新的一列，和真的資料庫一樣不會改到已經讀出去的資料 */
	private void save(String workers) {
		Basic basic = new Basic();
		basic.setId("workers");
		basic.setName("worker_processes");
		basic.setValue(workers);
		sql.insertOrUpdate(basic);
	}

	private void replace() {
		JsonResult<?> result = conf.replace(conf.getReplaceJson(), "tester");
		assertTrue(result.isSuccess(), result.getMsg());
	}

	private JsonResult<?> apply() {
		replace();
		JsonResult<?> result = conf.reload(null, null, null);
		assertTrue(result.isSuccess());
		return result;
	}

	private void reloadSays(String output) {
		Function<String, String> exec = cmd -> output;
		ReflectUtil.setFieldValue(conf, "reloadExec", exec);
	}

	/** 30 秒一次的檢查，等背景做完 */
	private void check() throws InterruptedException {
		awaitIdle();
		task.haConfigCheck();
		awaitIdle();
	}

	private Cert cert(String domain) {
		Cert cert = new Cert();
		cert.setDomain(domain);
		cert.setType(0);
		cert.setMakeTime(1L);
		Path folder = tmp.resolve("home/.acme.sh").resolve(domain);
		cert.setPem(folder.resolve("fullchain.cer").toString());
		cert.setKey(folder.resolve(domain + ".key").toString());
		write(cert);
		sql.insertOrUpdate(cert);
		return cert;
	}

	/** 續期並重新載入成功，和 CertController 一樣記下這張憑證；還沒推 */
	private Cert renewed(Cert cert) {
		Cert renewed = new Cert();
		renewed.setId(cert.getId());
		renewed.setDomain(cert.getDomain());
		renewed.setType(cert.getType());
		renewed.setPem(cert.getPem());
		renewed.setKey(cert.getKey());
		renewed.setMakeTime(cert.getMakeTime() + 1);
		write(renewed);
		sql.insertOrUpdate(renewed);
		ConfWriteLock.lock();
		try {
			applied.recordCert(applied.certFingerprint());
		} finally {
			ConfWriteLock.unlock();
		}
		return renewed;
	}

	/** 內容是假文字，不是真的憑證或私鑰 */
	private static void write(Cert cert) {
		try {
			Files.createDirectories(Path.of(cert.getPem()).getParent());
			Files.writeString(Path.of(cert.getPem()), "pem " + cert.getMakeTime());
			Files.writeString(Path.of(cert.getKey()), "key " + cert.getMakeTime());
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}

	private static String failedAt(String step, String reason) {
		return "{\"ok\":false,\"step\":\"" + step + "\",\"unknown\":false,\"reason\":" + reason + "}";
	}

	private static String receipt(String syncId, List<String> categories, String apply, String filesOk) {
		return "{\"success\":true,\"obj\":{\"syncId\":\"" + syncId + "\",\"categories\":" + JSONUtil.toJsonStr(categories) + ",\"apply\":"
				+ apply + ",\"filesOk\":" + filesOk + "}}";
	}

	/** 第 index 個封包就是資料庫現在的 9 類，而且 worker_processes 是 workers */
	private void assertSent(int index, String workers) {
		Map<String, String> form = standby.packs.get(index);
		assertEquals(workers, workers(form));
		AsycPack pack = JSONUtil.toBean(form.get("json"), AsycPack.class);
		assertTrue(sync.fingerprints(pack, HaSyncService.CATEGORIES).equals(sync.fingerprints(HaSyncService.CATEGORIES)));
	}

	private static String workers(Map<String, String> form) {
		List<Basic> rows = JSONUtil.toBean(form.get("json"), AsycPack.class).getBasicList();
		return rows == null ? "" : rows.get(0).getValue();
	}

	private void assertSame() {
		assertState("same", null);
		assertEquals("same", sync.judge(peers.peer()), "兩台的編號相符");
	}

	private void assertState(String state, String reason) {
		assertState(state, reason, false);
	}

	private void assertState(String state, String reason, boolean mailPending) {
		Map<String, Object> expected = new LinkedHashMap<>();
		expected.put("state", state);
		expected.put("reason", reason);
		expected.put("mailPending", mailPending);
		assertEquals(expected, auto.state());
	}

	private void awaitAnswer() {
		try {
			answer.await(40, TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}

	private static void await(BooleanSupplier done) throws InterruptedException {
		long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
		while (!done.getAsBoolean()) {
			assertTrue(System.nanoTime() < end, "等太久");
			Thread.sleep(10);
		}
	}

	/** 背景執行緒做完就結束 */
	private static void awaitIdle() throws InterruptedException {
		await(() -> Thread.getAllStackTraces().keySet().stream().noneMatch(thread -> WORKER.equals(thread.getName())));
	}

	private static Map<String, String> form(String body) {
		Map<String, String> form = new HashMap<>();
		for (String pair : new ArrayList<>(List.of(body.split("&")))) {
			String[] parts = pair.split("=", 2);
			if (parts.length == 2) {
				form.put(URLDecoder.decode(parts[0], UTF_8), URLDecoder.decode(parts[1], UTF_8));
			}
		}
		return form;
	}
}
