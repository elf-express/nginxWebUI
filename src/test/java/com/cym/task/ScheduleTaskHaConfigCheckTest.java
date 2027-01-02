package com.cym.task;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.BooleanSupplier;
import java.util.stream.Collectors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.controller.adminPage.HaController;
import com.cym.ext.HaConfig;
import com.cym.model.Admin;
import com.cym.model.Basic;
import com.cym.model.Remote;
import com.cym.model.Setting;
import com.cym.service.HaAutoSyncService;
import com.cym.service.HaHeartbeat;
import com.cym.service.HaPeerService;
import com.cym.service.HaRekeyService;
import com.cym.service.HaRequestService;
import com.cym.service.HaService;
import com.cym.service.HaSyncService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

/** E-964：定期判斷設定是否一致。每個測試開始時 9 類都同步過，備機用本機 HttpServer 代替 */
class ScheduleTaskHaConfigCheckTest {
	private static final long TIME = 1_790_000_000_000L;
	private static final String SYNC_STATE = "/adminPage/remote/ha/syncState";
	private static final String VERSION = "/adminPage/remote/version";
	private static final String PEER_SYNCED = HaSyncService.CATEGORIES.stream()
			.map(category -> "{\"category\":\"" + category + "\",\"syncId\":\"sync-1\",\"changed\":false}")
			.collect(Collectors.joining(",", "{\"success\":true,\"obj\":{\"categories\":[", "],\"pending\":{}}}"));

	@TempDir
	Path home;

	private final List<String> calls = new CopyOnWriteArrayList<>();
	private volatile int replyStatus = 200;
	private HttpServer server;

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final SettingService settings = new SettingService();
	private final HaService haService = new HaService();
	private final HaSyncService syncService = new HaSyncService();
	private final VersionConfig versionConfig = new VersionConfig();
	private final Remote remote = new Remote();
	private final ScheduleTask task = new ScheduleTask();
	private final HaRekeyService rekeyService = new HaRekeyService();
	private HaPeerService peers;
	/** 每次補送檢查時已經存下的判斷結果 */
	private final List<String> retries = new CopyOnWriteArrayList<>();
	private final HaAutoSyncService autoSync = new HaAutoSyncService() {
		@Override
		public void retry() {
			retries.add(settings.get("ha.configSame"));
		}
	};

	@BeforeEach
	void setUp() throws IOException {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/", exchange -> {
			try (exchange) {
				calls.add(exchange.getRequestURI().getPath());
				exchange.getRequestBody().readAllBytes();
				// 內容都是正確的回應，連不到時只有狀態碼不對
				byte[] bytes = PEER_SYNCED.getBytes(UTF_8);
				exchange.sendResponseHeaders(replyStatus, bytes.length);
				exchange.getResponseBody().write(bytes);
			}
		});
		server.start();

		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home + "/";
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(haService, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(haService, "settingService", settings);
		ReflectUtil.setFieldValue(haService, "versionConfig", versionConfig);
		ReflectUtil.setFieldValue(syncService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(syncService, "settingService", settings);
		task.sqlHelper = sql;
		task.settingService = settings;
		peers = new HaPeerService();
		ReflectUtil.setFieldValue(peers, "sqlHelper", sql);
		ReflectUtil.setFieldValue(peers, "settingService", settings);
		task.haPeerService = peers;
		ReflectUtil.setFieldValue(syncService, "haPeerService", peers);
		versionConfig.currentVersion = "9.9.9";
		Map.of("sqlHelper", sql, "settingService", settings, "haService", haService, "haPeerService", peers, "versionConfig",
				versionConfig).forEach((field, value) -> ReflectUtil.setFieldValue(rekeyService, field, value));
		task.haRekeyService = rekeyService;
		task.haService = haService;
		task.haSyncService = syncService;
		task.haAutoSyncService = autoSync;
		task.now = () -> new Date(TIME);

		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(server.getAddress().getPort());
		remote.setCreditKey("k1");
		sql.insertOrUpdate(remote);
		syncService.ensureNodeId();
		syncService.commitSource(remote.getId(), "sync-1", syncService.fingerprints(HaSyncService.CATEGORIES));
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		server.stop(0);
	}

	@Test
	void haConfigCheck_master_writesResultAndTime() {
		enable("master");
		task.haConfigCheck();
		assertStored("same", TIME);
		assertEquals(List.of(SYNC_STATE), calls);

		sql.insertOrUpdate(new Basic("worker_processes", "auto", 1L));
		task.now = () -> new Date(TIME + 30_000);
		task.haConfigCheck();
		assertStored("different", TIME + 30_000);
		assertEquals(List.of(SYNC_STATE, SYNC_STATE), calls);
		assertEquals(List.of("same", "different"), retries);
	}

	@Test
	void haConfigCheck_backup_doesNothing() {
		enable("backup");
		// 就算留著節點 id 也不查對方
		settings.set("ha.peerId", remote.getId());
		assertDoesNothing();
	}

	@Test
	void haConfigCheck_notEnabled_doesNothing() {
		assertDoesNothing();

		// 其他欄位都像主機，只有沒啟用
		enable("master");
		settings.set("ha.enabled", "false");
		assertDoesNothing();
	}

	@Test
	void haConfigCheck_peerDown_writesUnknown() {
		enable("master");
		task.haConfigCheck();
		assertStored("same", TIME);

		replyStatus = 404;
		task.now = () -> new Date(TIME + 30_000);
		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			task.haConfigCheck();
			assertStored("unknown", TIME + 30_000);
			assertEquals(List.of(), log.messages(), "每 30 秒一次，不可以每次都記");
		}

		replyStatus = 200;
		task.haConfigCheck();
		assertStored("same", TIME + 30_000);
	}

	/** E-1018：升級前用節點啟用的配對還沒換授權：只問版本，不問設定，也不推待推的憑證；節點刪了也一樣是未知 */
	@Test
	void haConfigCheck_oldPair_onlyAsksTheVersion() {
		enable("master");
		settings.remove("ha.pairKey");
		task.haConfigCheck();
		assertEquals(List.of(VERSION), calls);
		assertStored("unknown", TIME);

		settings.set("ha.certPushPending", "true");
		settings.set("ha.certPushIds", "cert-1");
		task.haConfigCheck();
		assertEquals(List.of(VERSION, VERSION), calls);
		assertStored("different", TIME);
		assertEquals("cert-1", settings.get("ha.certPushIds"));

		settings.remove("ha.certPushPending");
		settings.remove("ha.certPushIds");
		sql.deleteById(remote.getId(), Remote.class);
		task.haConfigCheck();
		assertEquals(2, calls.size());
		assertStored("unknown", TIME);
		assertEquals(List.of(), retries, "授權換好之前不補送");
	}

	/** E-1018：換授權後的第一次同步每輪只送一次：沒有成功就留到下一輪，成功那一輪也不再補送；之後才交給一般的補送 */
	@Test
	void haConfigCheck_firstSync_isNotFollowedByARetry() {
		enable("master");
		settings.set("ha.firstSync", "true");
		List<Boolean> replies = new ArrayList<>(List.of(false, true));
		ReflectUtil.setFieldValue(rekeyService, "haAutoSyncService", new HaAutoSyncService() {
			@Override
			public SyncResult syncNow() {
				boolean ok = replies.remove(0);
				return new SyncResult(ok, ok ? null : "mail", null);
			}
		});

		task.haConfigCheck();
		assertEquals(1, replies.size());
		assertEquals("true", settings.get("ha.firstSync"), "郵件沒有送到，標記要留著");
		task.haConfigCheck();
		assertEquals(0, replies.size());
		assertNull(settings.get("ha.firstSync"));
		assertEquals(List.of(), retries);

		task.haConfigCheck();
		assertEquals(List.of("same"), retries);
	}

	/** E-1004：新配對沒有節點那一列，排程與狀態照樣問得到備機 */
	@Test
	void haConfigCheck_newPair_needsNoRemoteRow() throws Exception {
		enable("master");
		sql.deleteById(remote.getId(), Remote.class);
		task.haConfigCheck();
		assertStored("same", TIME);

		sql.insertOrUpdate(new Basic("worker_processes", "auto", 1L));
		assertCheckAndStatus("different");
	}

	@Test
	void haConfigCheck_localFailedPeerDown_sameAsStatus() throws Exception {
		enable("master");
		syncService.markFailed(remote.getId(), List.of("cert"));
		replyStatus = 404;
		assertCheckAndStatus("unknown");

		settings.set("ha.certPushPending", "true");
		assertCheckAndStatus("different");
	}

	/** E-1004：上次執行到一半的啟用由排程收尾 */
	@Test
	void haInterrupted_endsTheRequestLeftByTheLastRun() {
		int[] ended = { 0 };
		ReflectUtil.setFieldValue(task, "haRequestService", new HaRequestService() {
			@Override
			public void endInterrupted() {
				ended[0]++;
			}
		});
		task.haInterrupted();
		assertEquals(1, ended[0]);
	}

	/** 排程寫的與 status() 回的都是 expected；各自開始前先存別的值，不會拿到對方寫的 */
	private void assertCheckAndStatus(String expected) throws IOException {
		settings.set("ha.configSame", "same");
		task.haConfigCheck();
		assertEquals(expected, settings.get("ha.configSame"));

		settings.set("ha.configSame", "same");
		HaController controller = new HaController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "haService", haService);
		ReflectUtil.setFieldValue(controller, "haSyncService", syncService);
		ReflectUtil.setFieldValue(controller, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "versionConfig", versionConfig);
		HaRequestService requestService = new HaRequestService();
		ReflectUtil.setFieldValue(requestService, "settingService", settings);
		ReflectUtil.setFieldValue(requestService, "haService", haService);
		ReflectUtil.setFieldValue(controller, "haRequestService", requestService);
		ReflectUtil.setFieldValue(controller, "haPeerService", peers);
		ReflectUtil.setFieldValue(controller, "haRekeyService", rekeyService);
		HaHeartbeat heartbeat = new HaHeartbeat();
		ReflectUtil.setFieldValue(heartbeat, "haService", haService);
		ReflectUtil.setFieldValue(heartbeat, "nginxRunning", (BooleanSupplier) () -> true);
		ReflectUtil.setFieldValue(controller, "haHeartbeat", heartbeat);
		ReflectUtil.setFieldValue(controller, "haAutoSyncService", new HaAutoSyncService() {
			@Override
			public Map<String, Object> state() {
				return null;
			}
		});
		Admin admin = new Admin();
		admin.setType(0);
		FakeContext context = new FakeContext("/adminPage/remote/ha/status").session("admin", admin);
		ContextHolder.currentSet(context);
		controller.status();
		assertEquals(expected, new ObjectMapper().readTree(context.outputText()).path("obj").path("configSame").textValue());
	}

	private void assertDoesNothing() {
		settings.set("ha.configSame", "old");
		settings.set("ha.configCheckTime", "1");
		List<String> before = settingRows();
		assertFalse(before.isEmpty());
		task.haConfigCheck();
		assertEquals(before, settingRows());
		assertEquals(List.of(), calls);
		assertEquals(List.of(), retries);
	}

	private void assertStored(String result, long time) {
		assertEquals(result, settings.get("ha.configSame"));
		assertEquals(String.valueOf(time), settings.get("ha.configCheckTime"));
	}

	/** 有專用授權的配對；備機是本機的 HttpServer */
	private void enable(String role) {
		haService.save(new HaConfig(role, "192.0.2.100", remote.getId(), "127.0.0.1", "192.0.2.12", "eth1", 24, 251, "Ha964Xyz"));
		settings.set("ha.peerProtocol", "http");
		settings.set("ha.peerPort", String.valueOf(remote.getPort()));
		settings.set("ha.pairKey", "pair-key-1004");
	}

	/** 整張 setting 表；轉成字串，之後改了資料列也不會跟著變 */
	private List<String> settingRows() {
		return sql.findAll(Setting.class).stream().map(row -> row.getKey() + "=" + row.getValue()).toList();
	}
}
