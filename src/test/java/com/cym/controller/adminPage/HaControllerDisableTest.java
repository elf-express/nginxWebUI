package com.cym.controller.adminPage;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTimeout;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NoRouteToHostException;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.ext.HaConfig;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.model.Setting;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.HaAutoSyncService;
import com.cym.service.HaPeerService;
import com.cym.service.HaRekeyService;
import com.cym.service.HaRequestService;
import com.cym.service.HaService;
import com.cym.service.HaSyncService;
import com.cym.service.SettingService;
import com.cym.task.ScheduleTask;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.io.IORuntimeException;
import cn.hutool.core.util.ReflectUtil;

/** E-966：停用主備。備機用本機 HttpServer 代替，keepalived 服務由 {@link #keepalivedUp} 代替 */
class HaControllerDisableTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String RELEASE = "/adminPage/remote/ha/release";
	private static final String RELEASED = "{\"success\":true,\"status\":\"200\",\"obj\":{\"released\":true}}";
	private static final String NOT_RELEASED = RELEASED.replace("\"released\":true", "\"released\":false");
	private static final String BOTH = "{\"partial\":false}";
	private static final String UNREACHABLE = "{\"partial\":true,\"reason\":\"unreachable\"}";
	private static final String UNCONFIRMED = "{\"partial\":true,\"reason\":\"unconfirmed\"}";
	private static final String LOCAL_ONLY = "{\"localOnly\":true}";
	/** 記下來的結果；cause 是 {@link #UNREACHABLE}、{@link #UNCONFIRMED} 的原因，兩台都解除時是 null */
	private static final String RESULT = "ha.lastResult";
	/** 取消途中的標記：不再同步與換授權、備機已經確認放掉 */
	private static final String DISABLING = "ha.disabling=true";
	private static final String PEER_RELEASED = "ha.peerReleased=true";
	private static final String PENDING = "ha.releasePending";
	private static final String CONF = "keepalived.conf";
	private static final String REQUEST = "release.req";
	private static final String RECEIPT = "released.json";
	/** 先收尾再清設定的話，中斷後仍是啟用中，證據卻沒了 */
	private static final List<String> DONE = List.of("clear", "completeRelease");

	/** files 是備機收到請求時，這一台 home/ha/ 裡的檔案 */
	private record Call(String method, String uri, String body, List<String> files) {
	}

	@TempDir
	Path home;

	private final List<Call> calls = new CopyOnWriteArrayList<>();
	private volatile int replyStatus = 200;
	private volatile String replyBody = RELEASED;
	/** 開著時備機要等 4 秒才回，超過測試縮短後的逾時；tearDown 會提早放開 */
	private volatile boolean slowReply;
	private final CountDownLatch replyNow = new CountDownLatch(1);
	private final ExecutorService executor = Executors.newCachedThreadPool();
	private HttpServer server;

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	/** 寫過或刪過的 key；測試沒有 JdbcTemplate，整批寫入也會逐筆走到 set、remove */
	private final List<String> settingWrites = new ArrayList<>();
	private final SettingService settings = new SettingService() {
		/** 記憶體的替身不能同時讀寫，所以都鎖住 */
		@Override
		public synchronized String get(String key) {
			return super.get(key);
		}

		@Override
		public synchronized void set(String key, String value) {
			settingWrites.add(key);
			super.set(key, value);
		}

		@Override
		public synchronized void remove(String key) {
			settingWrites.add(key);
			super.remove(key);
		}
	};
	private final CreditService credits = new CreditService();
	private final MessageUtils messages = TestMessages.load();
	private final Remote remote = new Remote();
	private final Admin superAdmin = new Admin();
	private final Admin limitedAdmin = new Admin();
	private final HaController controller = new HaController();
	private final HaSyncService syncService = new HaSyncService();
	/** 備機收到請求時，這一台的取消標記 */
	private volatile String disablingAtCall;
	private final ScheduleTask task = new ScheduleTask();

	/** 開著時設定檔一刪掉就回執 VIP 已放掉；關著代表服務停了，或 VIP 還在網卡上 */
	private boolean keepalivedUp = true;
	private int requestsWritten;
	private final List<String> steps = new ArrayList<>();
	private List<String> evidenceAtClear;
	private final HaService service = new HaService() {
		@Override
		public void writeAtomic(Path target, String content) throws IOException {
			super.writeAtomic(target, content);
			if (REQUEST.equals(target.getFileName().toString())) {
				requestsWritten++;
			}
		}

		@Override
		public void removeConf() throws IOException {
			super.removeConf();
			if (keepalivedUp) {
				answer();
			}
		}

		@Override
		public void clear(Map<String, String> extra) {
			steps.add("clear");
			evidenceAtClear = evidence();
			super.clear(extra);
		}

		@Override
		public void completeRelease() {
			steps.add("completeRelease");
			super.completeRelease();
		}
	};

	@BeforeEach
	void setUp() throws IOException {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/", exchange -> {
			try (exchange) {
				calls.add(new Call(exchange.getRequestMethod(), exchange.getRequestURI().toString(),
						new String(exchange.getRequestBody().readAllBytes(), UTF_8), haFiles()));
				// 控制器在等這個回覆，不會同時讀寫
				disablingAtCall = settings.get("ha.disabling");
				if (slowReply) {
					awaitReplyNow();
				}
				// 轉址的目的地一律回成功：跟著轉址就會被當成備機已放掉
				boolean moved = "/moved".equals(exchange.getRequestURI().getPath());
				byte[] bytes = (moved ? RELEASED : replyBody).getBytes(UTF_8);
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
		HaPeerService peers = new HaPeerService();
		ReflectUtil.setFieldValue(peers, "sqlHelper", sql);
		ReflectUtil.setFieldValue(peers, "settingService", settings);
		controller.haPeerService = peers;
		controller.haRequestService = newRequestService();
		ReflectUtil.setFieldValue(task, "haPeerService", peers);
		ReflectUtil.setFieldValue(task, "haAutoSyncService", new HaAutoSyncService() {
			@Override
			public void retry() {
			}
		});
		controller.haService = service;
		controller.haSyncService = syncService;
		controller.settingService = settings;
		controller.versionConfig = versionConfig;
		ReflectUtil.setFieldValue(task, "sqlHelper", sql);
		ReflectUtil.setFieldValue(task, "settingService", settings);
		ReflectUtil.setFieldValue(task, "haService", service);
		ReflectUtil.setFieldValue(task, "haSyncService", syncService);
		HaRekeyService rekeyService = new HaRekeyService();
		Map.of("sqlHelper", sql, "settingService", settings, "haService", service, "haPeerService", peers, "versionConfig",
				versionConfig).forEach((field, value) -> ReflectUtil.setFieldValue(rekeyService, field, value));
		ReflectUtil.setFieldValue(task, "haRekeyService", rekeyService);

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
		replyNow.countDown();
		server.stop(0);
		executor.shutdownNow();
	}

	@Test
	void disable_onPrimary_releasesBoth() throws Exception {
		assertPrimaryDisabled(BOTH, "兩台都確認");
		// 備機收到請求時主機還沒動：主機先放的話，備機會接手 VIP
		assertSameContent(List.of(new Call("POST", RELEASE, "creditKey=k1", List.of(CONF))), calls, "備機收到的請求不符");
		assertEquals("true", disablingAtCall, "請備機放掉之前就要停止同步");

		// 帶超管的 creditKey 呼叫，沒有 session
		enableWithConf("master");
		assertDisabled(withKey(credits.make(superAdmin.getId())), BOTH, "超管的 creditKey");
		assertEquals(2, calls.size());
		assertOnlyResultLeft(BOTH, "超管的 creditKey");
		assertEquals(List.of(), haFiles());
	}

	/** 兩個分頁同時按：後到的不可以再問備機，也不可以在清完之後留下標記或蓋掉結果 */
	@Test
	void disable_whileAnotherIsRunning_denied() throws Exception {
		enableWithConf("master");
		slowReply = true;
		Future<?> running = executor.submit(() -> {
			assertDisabled(BOTH, "先按的");
			return null;
		});
		for (long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(3); calls.isEmpty() && System.nanoTime() < end;) {
			Thread.sleep(5);
		}
		assertEquals(1, calls.size());

		FakeContext context = as(superAdmin);
		ContextHolder.currentSet(context);
		JsonResult<?> second = controller.disable();
		assertFalse(second.isSuccess());
		assertEquals(messages.get("remoteStr.haChecking"), second.getMsg());
		assertEquals(1, calls.size());

		replyNow.countDown();
		running.get(20, TimeUnit.SECONDS);
		assertOnlyResultLeft(BOTH, "先按的");
		// 做完之後可以再按
		assertDisabled(LOCAL_ONLY, "沒有啟用");
		assertOnlyResultLeft(BOTH, "結果不變");
	}

	@Test
	void disable_standbyUnreachable_reasonUnreachable() throws Exception {
		int open = remote.getPort();
		try (ServerSocket closed = new ServerSocket(0)) {
			remote.setPort(closed.getLocalPort());
		}
		assertPrimaryDisabled(UNREACHABLE, "沒有服務在聽的埠");

		// 等候佇列滿了又沒有人接受，新的連線會等到逾時
		assertEquals(3_000, controller.releaseConnectTimeoutMs);
		controller.releaseConnectTimeoutMs = 200;
		controller.releaseReadTimeoutMs = 2_000;
		try (ServerSocket full = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
			List<Socket> waiting = fillBacklog(full);
			try {
				remote.setPort(full.getLocalPort());
				// 沒設連線逾時也會等到系統放棄（約兩分鐘），結果相同，只能看時間
				assertTimeout(Duration.ofSeconds(10), () -> assertPrimaryDisabled(UNREACHABLE, "連線逾時"));
			} finally {
				for (Socket socket : waiting) {
					socket.close();
				}
			}
		}

		remote.setPort(open);
		sql.deleteById(remote.getId(), Remote.class);
		assertPrimaryDisabled(UNREACHABLE, "節點已刪除");
		assertSameContent(List.of(), calls, "備機不該收到請求");

		assertTrue(HaController.isConnectFailure(new IORuntimeException(new UnknownHostException("standby"))));
		assertTrue(HaController.isConnectFailure(new IORuntimeException(new NoRouteToHostException("No route to host"))));
		// 沒有路由；glibc 與 musl（正式 image）的訊息不同
		assertTrue(HaController.isConnectFailure(new IORuntimeException(new SocketException("Network is unreachable"))));
		assertTrue(HaController.isConnectFailure(new IORuntimeException(new SocketException("Network unreachable"))));
		assertFalse(HaController.isConnectFailure(new IORuntimeException(new SocketException("Connection reset"))), "可能已經連上");
		// TLS 交握時的讀取逾時也在送出階段丟出，但已經連上了
		assertFalse(HaController.isConnectFailure(new IORuntimeException(new SocketTimeoutException("Read timed out"))));
	}

	@Test
	void disable_standbyHoldsVip_reasonUnconfirmed() throws Exception {
		replyBody = NOT_RELEASED;
		assertPrimaryDisabled(UNCONFIRMED, "備機回沒放掉");
		assertEquals(1, calls.size());

		// 備機最多等這麼久才回，讀取逾時比它短就永遠等不到結果
		long standbyWait = (Long) ReflectUtil.getFieldValue(service, "releaseWaitMs");
		assertTrue(controller.releaseReadTimeoutMs > standbyWait);
		// 內容是成功的回應，只是太慢
		replyBody = RELEASED;
		slowReply = true;
		controller.releaseReadTimeoutMs = 300;
		assertPrimaryDisabled(UNCONFIRMED, "連上了但讀取逾時");
		assertEquals(2, calls.size());
	}

	@Test
	void disable_standbyBadReply_reasonUnconfirmed() throws Exception {
		int asked = 0;
		for (String body : List.of("", "<html>login</html>", "[]", "null", RELEASED + "x", "{\"success\":true}",
				RELEASED.replace("\"success\":true", "\"success\":false"), RELEASED.replace("\"success\":true", "\"success\":\"true\""),
				RELEASED.replace("\"released\":true", "\"released\":\"true\""), RELEASED.replace("\"released\":true", "\"released\":1"),
				RELEASED.replace("{\"released\":true}", "null"))) {
			replyBody = body;
			assertPrimaryDisabled(UNCONFIRMED, body);
			assertEquals(++asked, calls.size());
		}

		// 內容都是成功的回應，只有狀態碼不對；302 是 creditKey 失效，不可跟隨轉址
		replyBody = RELEASED;
		for (int status : new int[] { 404, 500, 302 }) {
			replyStatus = status;
			assertPrimaryDisabled(UNCONFIRMED, "HTTP " + status);
			assertEquals(++asked, calls.size());
		}
	}

	@Test
	void disable_primaryNotReleased_errorKeepsSettings() throws Exception {
		enableWithConf("master");
		serviceDown();
		List<String> before = settingRows();
		// 有內容的資料夾不能被檔案取代，請求寫不出去
		Path child = file(REQUEST).resolve("child");
		Files.createDirectories(child);
		assertError("remoteStr.haDisableError");
		List<String> marked = withMarks(before);
		assertSameContent(marked, settingRows(), "設定不符");
		assertEquals(List.of(CONF, REQUEST), haFiles());
		assertEquals(1, calls.size());
		Files.delete(child);
		Files.delete(file(REQUEST));

		// 備機已經確認過，它也已經不認得這一台，不可以再問
		assertError("remoteStr.haDisableError");
		assertSameContent(withPending(marked), settingRows(), "設定不符");
		assertEquals(List.of(REQUEST), haFiles());
		assertEquals(List.of(), steps);
		assertEquals(1, calls.size());
	}

	/** 備機沒有確認、主機自己也沒放掉：再按一次要重問備機 */
	@Test
	void disable_standbyNotConfirmed_retryAsksAgain() throws Exception {
		enableWithConf("master");
		serviceDown();
		List<String> before = settingRows();
		replyBody = NOT_RELEASED;
		assertError("remoteStr.haDisableError");
		List<String> expected = new ArrayList<>(before);
		expected.add(DISABLING);
		assertSameContent(withPending(expected), settingRows(), "設定不符");

		answer();
		replyBody = RELEASED;
		assertDisabled(BOTH, "重按時備機放掉了");
		assertEquals(2, calls.size());
		assertOnlyResultLeft(BOTH, "重按時備機放掉了");
	}

	@Test
	void disable_lateReceipt_retryCompletes() throws Exception {
		enableWithConf("master");
		serviceDown();
		assertError("remoteStr.haDisableError");
		answer();
		List<String> evidence = evidence();

		assertDisabled(BOTH, "回執晚到後重按");
		assertCompletedWith(evidence);
		assertOnlyResultLeft(BOTH, "回執晚到後重按");
		// 第一次就確認過的備機不再問，就算它現在連不上
		assertSameContent(List.of(RELEASE), calls.stream().map(Call::uri).toList(), "備機收到的請求不符");
	}

	@Test
	void disable_lateReceiptStatusReadServiceDown_retrySameUuid() throws Exception {
		enableWithConf("master");
		serviceDown();
		assertError("remoteStr.haDisableError");
		String id = settings.get(PENDING);
		assertNotNull(id);
		assertEquals(id, requestId());
		assertEquals(1, requestsWritten);

		answer();
		List<String> evidence = evidence();
		assertEquals(Boolean.FALSE, service.localStatus().get("releasePending"));
		assertEquals(evidence, evidence(), "還沒停用完，讀狀態不可清掉證據");

		// 服務還是停的：重發請求就不會有回執
		assertDisabled(BOTH, "讀過狀態後重按");
		assertCompletedWith(evidence);
		assertEquals(id, evidenceAtClear.get(0));
	}

	@Test
	void disable_clearsCertPushKeysOnlyWhenDone() throws Exception {
		syncService.commitSource(remote.getId(), "sync-1", syncService.fingerprints(HaSyncService.CATEGORIES));
		syncService.markFailed(remote.getId(), List.of("cert"));
		List<String> kept = settingRows();
		assertEquals(10, kept.size());
		enableWithConf("master");
		for (String key : List.of("ha.certPushIds", "ha.certPushPending", "ha.firstCertPending", "ha.peerNodeId", "ha.configSame",
				"ha.configCheckTime")) {
			settings.set(key, "true");
		}
		List<String> before = settingRows();
		serviceDown();
		assertError("remoteStr.haDisableError");
		assertSameContent(withPending(withMarks(before)), settingRows(), "沒停用完，重試前還要用");

		answer();
		assertDisabled(BOTH, "完成");
		assertSameContent(kept, withoutResult(), "設定不符");
	}

	/** E-1018：只解除備機的話主機會繼續持有 VIP，所以一律到主機取消 */
	@Test
	void disable_onStandby_denied() throws Exception {
		enableWithConf("backup");
		// 就算留著節點 id，備機也不呼叫對方
		settings.set("ha.peerId", remote.getId());
		List<String> before = settingRows();
		settingWrites.clear();
		assertError("remoteStr.haPrimaryDisables");
		assertEquals(List.of(), settingWrites);
		assertSameContent(before, settingRows(), "設定不符");
		assertEquals(List.of(CONF), haFiles());
		assertEquals(0, requestsWritten);
		assertEquals(List.of(), steps);
		assertSameContent(List.of(), calls, "備機不該收到請求");
	}

	@Test
	void disable_notEnabled_localOnly() throws Exception {
		assertDisabled(LOCAL_ONLY, "沒有啟用");
		assertEquals(0, requestsWritten);
		assertSameContent(List.of(), settingRows(), "設定不符");
		assertSameContent(List.of(), calls, "備機不該收到請求");
	}

	/** 備機照主機的要求解除了，但還沒確認放掉 VIP：這時已經不是備機，在它的畫面按才能接著確認 */
	@Test
	void disable_afterStandbyReleasedWithoutReceipt_finishesLater() throws Exception {
		enableWithConf("backup");
		serviceDown();
		ContextHolder.currentSet(as(superAdmin));
		controller.release();
		List<String> left = withPending(List.of());
		assertSameContent(left, settingRows(), "設定不符");
		assertError("remoteStr.haLocalError");
		assertSameContent(left, settingRows(), "設定不符");

		answer();
		List<String> evidence = evidence();
		steps.clear();
		assertDisabled(LOCAL_ONLY, "回執晚到後重按");
		assertCompletedWith(evidence);
		assertSameContent(List.of(), settingRows(), "設定不符");
		assertSameContent(List.of(), calls, "備機不該收到請求");
	}

	@Test
	void disable_keepsSyncBaselinesAndPending() throws Exception {
		syncService.ensureNodeId();
		syncService.commitSource(remote.getId(), "sync-1", syncService.fingerprints(HaSyncService.CATEGORIES));
		syncService.commitSelf("sync-2", HaSyncService.CATEGORIES);
		syncService.markFailed(remote.getId(), List.of("http", "cert"));
		List<String> kept = settingRows();
		assertEquals(20, kept.size(), "識別、兩組 9 類的基準、待套用");

		enableWithConf("master");
		task.haConfigCheck();
		assertNotNull(settings.get("ha.configSame"));
		assertNotNull(settings.get("ha.configCheckTime"));

		assertDisabled(BOTH, "停用");
		assertSameContent(kept, withoutResult(), "設定不符");
	}

	/** E-1018：新的授權送出過，備機可能已經存下，就只認它；還沒送出過的不可以拿出來用。取消後進度也要清掉 */
	@Test
	void disable_whileRekeying_sendsTheNewKeyOnceItWasSent() throws Exception {
		String key = "0123456789abcdef".repeat(4);
		for (String step : List.of("NEW", "SENT")) {
			calls.clear();
			enableWithConf("master");
			settings.set("ha.rekey", step + ":" + key);
			settings.set("ha.firstSync", "true");
			assertDisabled(BOTH, step);
			assertOnlyResultLeft(BOTH, step);
			List<String> expected = "NEW".equals(step) ? List.of("creditKey=k1") : List.of("creditKey=k1", "haKey=" + key);
			assertSameContent(expected, Stream.of(calls.get(0).body().split("&")).sorted().toList(), step + " 送出的授權不符");
			assertEquals(1, calls.size());
			settings.remove(RESULT);
		}
	}

	/** E-1004：正在背景啟用時不能停用，回目前的階段 */
	@Test
	void disable_whileEnabling_denied() throws Exception {
		settings.set("ha.request", JSON.writeValueAsString(new HaRequestService.HaRequest("ab".repeat(16), "enabling",
				System.currentTimeMillis(), "192.0.2.12", "192.0.2.13", "192.0.2.100", "http", 8080, UUID.randomUUID().toString(),
				UUID.randomUUID().toString())));
		settingWrites.clear();
		FakeContext context = as(superAdmin);
		ContextHolder.currentSet(context);
		assertFalse(controller.disable().isSuccess());
		ObjectNode output = (ObjectNode) JSON.readTree(context.outputText());
		assertEquals(messages.get("remoteStr.haChecking"), output.path("msg").textValue());
		assertEquals("enabling", output.path("obj").path("phase").textValue());
		assertEquals(List.of(), settingWrites);
		assertEquals(List.of(), steps);
		assertSameContent(List.of(), calls, "備機不該收到請求");
	}

	@Test
	void disable_limitedAdmin_denied() throws Exception {
		String denied = messages.get("remoteStr.noPermission");
		assertNotNull(denied);
		for (String role : List.of("master", "backup")) {
			enableWithConf(role);
			settingWrites.clear();
			for (FakeContext context : List.of(as(limitedAdmin), withKey(credits.make(limitedAdmin.getId())), withKey("unknown"))) {
				ContextHolder.currentSet(context);
				JsonResult<?> result = controller.disable();
				assertFalse(result.isSuccess());
				assertEquals(denied, result.getMsg());
				assertNull(result.getObj());
				assertEquals("", context.outputText());
			}
			assertEquals(List.of(), settingWrites);
			assertEquals(List.of(CONF), haFiles());
			assertEquals(List.of(), steps);
			assertSameContent(List.of(), calls, "備機不該收到請求");
		}
	}

	/** 啟用成主機再停用；不論備機的結果，主機自己確認了就要解除乾淨 */
	private void assertPrimaryDisabled(String expected, String reason) throws IOException {
		enableWithConf("master");
		steps.clear();
		int written = requestsWritten;
		assertDisabled(expected, reason);
		assertEquals(DONE, steps, reason);
		assertEquals(written + 1, requestsWritten, reason);
		assertOnlyResultLeft(expected, reason);
		assertEquals(List.of(), haFiles(), reason);
		settings.remove(RESULT);
	}

	/** 設定只剩這次的結果；讀的是新建的服務物件，和重新啟動後一樣。只給超管看 */
	private void assertOnlyResultLeft(String disabled, String reason) throws IOException {
		assertEquals(List.of(RESULT), sql.findAll(Setting.class).stream().map(Setting::getKey).toList(), reason);
		String cause = JSON.readTree(disabled).path("reason").textValue();
		ObjectNode expected = JSON.createObjectNode();
		expected.put("type", cause == null ? "disabled" : "disabledLocal");
		expected.put("cause", cause);
		expected.put("reason", cause == null ? null
				: "unreachable".equals(cause) ? messages.get("remoteStr.haPrimaryOnly").replace("{0}", "192.0.2.13")
						: messages.get("remoteStr.haPartial"));
		expected.put("standbyWritten", cause != null);
		HaRequestService restarted = newRequestService();
		assertEquals(expected, JSON.readTree(JSON.writeValueAsString(restarted.status(true).get("lastResult"))), reason);
		assertNull(restarted.status(false).get("lastResult"), reason);
	}

	private HaRequestService newRequestService() {
		HaRequestService requests = new HaRequestService();
		ReflectUtil.setFieldValue(requests, "settingService", settings);
		ReflectUtil.setFieldValue(requests, "haService", service);
		ReflectUtil.setFieldValue(requests, "m", messages);
		return requests;
	}

	private List<String> withoutResult() {
		return settingRows().stream().filter(row -> !row.startsWith(RESULT + "=")).toList();
	}

	/** 備機已經確認、這一台還沒放掉時多出來的設定 */
	private static List<String> withMarks(List<String> rows) {
		List<String> marked = new ArrayList<>(rows);
		marked.addAll(List.of(DISABLING, PEER_RELEASED));
		return marked;
	}

	/** 看實際送出的 JSON，整份相符：多出任何欄位都會失敗 */
	private void assertDisabled(String expected, String reason) throws IOException {
		assertDisabled(as(superAdmin), expected, reason);
	}

	private void assertDisabled(FakeContext context, String expected, String reason) throws IOException {
		ContextHolder.currentSet(context);
		controller.disable();
		assertTrue(context.getRendered(), reason);
		ObjectNode output = (ObjectNode) JSON.readTree(context.outputText());
		assertTrue(output.path("success").booleanValue(), reason);
		assertEquals(JSON.readTree(expected), output.get("obj"), reason);
	}

	private void assertError(String key) {
		String message = messages.get(key);
		assertNotNull(message);
		FakeContext context = as(superAdmin);
		ContextHolder.currentSet(context);
		JsonResult<?> result = controller.disable();
		assertFalse(result.isSuccess());
		assertEquals(message, result.getMsg());
		assertNull(result.getObj());
		assertEquals("", context.outputText());
	}

	/** 清設定時證據都還在、沒有重發，最後才全部清掉 */
	private void assertCompletedWith(List<String> evidence) throws IOException {
		assertEquals(evidence, evidenceAtClear);
		assertEquals(DONE, steps);
		assertEquals(1, requestsWritten);
		assertSameContent(List.of(), withoutResult(), "設定不符");
		assertEquals(List.of(), haFiles());
	}

	private void serviceDown() {
		keepalivedUp = false;
		ReflectUtil.setFieldValue(service, "releaseWaitMs", 50L);
	}

	/** 依現在的請求寫回執：VIP 已不在網卡上 */
	private void answer() throws IOException {
		ObjectNode receipt = (ObjectNode) JSON.readTree(Files.readString(file(REQUEST)));
		receipt.put("held", false);
		Files.writeString(file(RECEIPT), receipt.toString());
	}

	private String requestId() throws IOException {
		return JSON.readTree(Files.readString(file(REQUEST))).path("id").textValue();
	}

	/** ha.releasePending、請求與回執的內容，沒有的是 null */
	private List<String> evidence() {
		List<String> evidence = new ArrayList<>();
		evidence.add(settings.get(PENDING));
		try {
			for (String name : List.of(REQUEST, RECEIPT)) {
				evidence.add(Files.exists(file(name)) ? Files.readString(file(name)) : null);
			}
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
		return evidence;
	}

	private List<String> withPending(List<String> rows) throws IOException {
		List<String> expected = new ArrayList<>(rows);
		expected.add(PENDING + "=" + requestId());
		return expected;
	}

	/** 整張 setting 表；轉成字串，之後改了資料列也不會跟著變 */
	private List<String> settingRows() {
		return sql.findAll(Setting.class).stream().map(row -> row.getKey() + "=" + row.getValue()).toList();
	}

	/** 設定列有授權、備機收到的請求有 creditKey：整份比對，但失敗時只說哪裡不符，不印內容 */
	private static void assertSameContent(Object expected, Object actual, String what) {
		assertTrue(expected.equals(actual), what);
	}

	private List<String> haFiles() throws IOException {
		try (Stream<Path> files = Files.list(home.resolve("ha"))) {
			return files.map(p -> p.getFileName().toString()).sorted().toList();
		}
	}

	private Path file(String name) {
		return home.resolve("ha").resolve(name);
	}

	/** 一直連到連不上為止；回傳的連線關掉前佇列都是滿的 */
	private static List<Socket> fillBacklog(ServerSocket full) throws IOException {
		List<Socket> waiting = new ArrayList<>();
		for (int i = 0; i < 64; i++) {
			Socket socket = new Socket();
			try {
				socket.connect(full.getLocalSocketAddress(), 200);
				waiting.add(socket);
			} catch (SocketTimeoutException e) {
				socket.close();
				return waiting;
			}
		}
		return fail("等候佇列塞不滿");
	}

	private void awaitReplyNow() {
		try {
			replyNow.await(4, TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}

	private void enableWithConf(String role) throws IOException {
		HaConfig config = new HaConfig(role, "192.0.2.100", remote.getId(), "192.0.2.13", "192.0.2.12", "eth1", 24, 251, "Ha966Xyz");
		service.save(config);
		service.writeConf(config);
	}

	private static FakeContext as(Admin admin) {
		return new FakeContext("/adminPage/remote/ha/disable").method("POST").session("admin", admin);
	}

	private static FakeContext withKey(String creditKey) {
		return new FakeContext("/adminPage/remote/ha/disable").method("POST").param("creditKey", creditKey);
	}
}
