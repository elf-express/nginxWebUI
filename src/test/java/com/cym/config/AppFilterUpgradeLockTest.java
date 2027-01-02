package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.lang.reflect.Method;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.FilterChain;
import org.noear.solon.core.util.PathUtil;

import com.cym.controller.adminPage.UpdateController;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.model.Version;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.HaService;
import com.cym.service.OperateLogService;
import com.cym.service.PasswordVerifier;
import com.cym.service.SettingService;
import com.cym.service.UpgradeCoordinator;
import com.cym.service.UpgradeLock;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.upgrade.UpgradeClient;
import com.cym.upgrade.UpgradeProgress;
import com.cym.upgrade.UpgradeProgress.Phase;
import com.cym.upgrade.UpgradeProgress.Result;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ClassUtil;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** E-1014：升版中擋下會改設定的請求，開始升版前先等進行中的寫入結束。路由由反射列出，新增端點會自動納入。 */
class AppFilterUpgradeLockTest {
	private static final String PASS = UUID.randomUUID() + "Aa1";
	private static final String TOKEN = UUID.randomUUID().toString();
	private static final String CSRF = UUID.randomUUID().toString();
	private static final String NEW = "6.1.0";
	private static final String WRITE = "/adminPage/server/addOver";
	private static final Duration LONG = Duration.ofSeconds(20);

	@TempDir
	Path dir;

	private final InMemorySqlHelper sqlHelper = new InMemorySqlHelper();
	private final MessageUtils m = TestMessages.load();
	private final UpgradeLock lock = new UpgradeLock();
	private final AppFilter filter = new AppFilter();
	private final UpgradeCoordinator coordinator = new UpgradeCoordinator();
	private final UpdateController controller = new UpdateController();
	private final List<String> ops = new CopyOnWriteArrayList<>();
	private final ExecutorService pool = Executors.newFixedThreadPool(2);
	private Admin root;

	@BeforeEach
	void setUp() throws IOException {
		SettingService settingService = new SettingService();
		inject(settingService, "sqlHelper", sqlHelper);
		m.setSettingService(settingService);
		CreditService creditService = new CreditService();
		inject(creditService, "sqlHelper", sqlHelper);
		AdminService adminService = new AdminService();
		inject(adminService, "sqlHelper", sqlHelper);
		inject(adminService, "creditService", creditService);

		filter.adminService = adminService;
		filter.m = m;
		filter.creditService = creditService;
		filter.projectName = "nginxWebUI";
		filter.settingService = settingService;
		filter.sqlHelper = sqlHelper;
		filter.upgradeLock = lock;

		Files.createFile(dir.resolve("upgrader.sock"));
		VersionConfig versionConfig = new VersionConfig();
		versionConfig.currentVersion = "6.0.0";
		inject(versionConfig, "newVersion", new Version(NEW, "https://github.com/elf-express/nginxWebUI/releases/tag/v" + NEW));
		HaService haService = new HaService();
		inject(haService, "settingService", settingService);
		inject(haService, "homeConfig", new HomeConfig());
		OperateLogService operateLogService = new OperateLogService();
		inject(operateLogService, "sqlHelper", sqlHelper);
		inject(coordinator, "installed", true);
		inject(coordinator, "upgradeDir", dir.toString());
		inject(coordinator, "haService", haService);
		inject(coordinator, "versionConfig", versionConfig);
		inject(coordinator, "operateLogService", operateLogService);
		inject(coordinator, "upgradeLock", lock);
		inject(coordinator, "client", new UpgradeClient() {
			@Override
			public UpgradeProgress call(String op, String jobId, String version, boolean health) throws IOException {
				ops.add(op);
				if (op.equals("prepare")) {
					save(jobId, Phase.preparing, null);
				}
				return UpgradeProgress.read(dir);
			}
		});

		PasswordVerifier passwordVerifier = new PasswordVerifier();
		inject(passwordVerifier, "adminService", adminService);
		inject(passwordVerifier, "m", m);
		inject(controller, "sqlHelper", sqlHelper);
		inject(controller, "m", m);
		inject(controller, "passwordVerifier", passwordVerifier);
		inject(controller, "upgradeCoordinator", coordinator);
		inject(controller, "upgradeLock", lock);

		root = store("root", 0);
		root.setApi(true);
		root.setToken(TOKEN);
		root.setTokenTimeout(Long.MAX_VALUE);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		pool.shutdownNow();
	}

	private static void inject(Object target, String field, Object value) {
		ReflectUtil.setFieldValue(target, field, value);
	}

	private Admin store(String name, int type) {
		Admin admin = new Admin();
		admin.setName(name);
		admin.setPass(EncodePassUtils.encode(PASS));
		admin.setAuth(false);
		admin.setApi(false);
		admin.setType(type);
		sqlHelper.insertOrUpdate(admin);
		return admin;
	}

	private void save(String jobId, Phase phase, Result result) throws IOException {
		UpgradeProgress progress = new UpgradeProgress();
		progress.jobId = jobId;
		progress.phase = phase;
		progress.result = result;
		Files.writeString(dir.resolve(UpgradeProgress.FILE), progress.toJson());
	}

	/** 後台路徑用登入中的 session，/api/ 用 token */
	private FakeContext request(String method, String path, Admin admin) {
		return new FakeContext(path).method(method).session("isLogin", true).session("admin", admin)
				.session(AdminCsrfGuard.SESSION_KEY, CSRF).header(AdminCsrfGuard.HEADER, CSRF).header("token", TOKEN);
	}

	private FakeContext post(String path) {
		return request("POST", path, root);
	}

	private void run(FakeContext ctx, FilterChain chain) throws Throwable {
		ContextHolder.currentSet(ctx);
		try {
			filter.doFilter(ctx, chain);
		} finally {
			ContextHolder.currentRemove();
		}
	}

	/** 跑一次過濾器，回傳後面的 handler 被呼叫幾次 */
	private int run(FakeContext ctx) throws Throwable {
		AtomicInteger calls = new AtomicInteger();
		run(ctx, c -> calls.incrementAndGet());
		return calls.get();
	}

	private void assertBlocked(FakeContext ctx) throws Throwable {
		assertEquals(0, run(ctx), ctx.path() + "：升版中不應送到 handler");
		assertTrue(ctx.getHandled(), ctx.path());
		assertEquals(200, ctx.status(), ctx.path());
		assertEquals("application/json;charset=utf-8", ctx.contentType(), ctx.path());
		JSONObject body = JSONUtil.parseObj(ctx.outputText());
		assertEquals(Boolean.FALSE, body.get("success"), ctx.path());
		assertEquals(m.get("upgradeStr.running"), body.getStr("msg"), ctx.path());
		assertFalse("401".equals(body.getStr("status")), ctx.path());
	}

	private void assertReaches(FakeContext ctx) throws Throwable {
		assertEquals(1, run(ctx), ctx.method() + " " + ctx.path() + "：應送到 handler，實際回應 " + ctx.outputText());
	}

	/** 沒有寫入在進行中，也沒有人在開始升版 */
	private void assertIdle() {
		assertTrue(lock.awaitIdle(Duration.ZERO), "還有寫入沒有結束");
		lock.release();
	}

	private static void await(CountDownLatch latch) throws InterruptedException {
		assertTrue(latch.await(20, TimeUnit.SECONDS));
	}

	private static void until(BooleanSupplier condition) throws InterruptedException {
		long deadline = System.nanoTime() + LONG.toNanos();
		while (!condition.getAsBoolean()) {
			assertTrue(System.nanoTime() < deadline, "等不到預期的狀態");
			Thread.sleep(2);
		}
	}

	/** 全部 controller 的網址，合併方式與 Solon 註冊路由時相同（寫法同 ApiTokenGuardTest） */
	private static Set<String> routes() {
		Set<String> routes = new TreeSet<>();
		for (Class<?> type : ClassUtil.scanPackage("com.cym.controller")) {
			if (!type.isAnnotationPresent(Controller.class)) {
				continue;
			}
			Mapping base = type.getAnnotation(Mapping.class);
			for (Method method : type.getMethods()) {
				Mapping mapping = method.getAnnotation(Mapping.class);
				if (mapping != null) {
					routes.add(PathUtil.mergePath(base == null ? "" : pathOf(base), pathOf(mapping)));
				}
			}
		}
		return routes;
	}

	private static String pathOf(Mapping mapping) {
		return mapping.value().isEmpty() ? mapping.path() : mapping.value();
	}

	private static boolean isGuarded(String route) {
		String path = route.toLowerCase();
		return path.startsWith("/adminpage/") || path.startsWith("/api/");
	}

	/** 決定 8 的例外：唯讀白名單、登入家族、/adminPage/update/。自己寫一份，不用正式程式的判斷 */
	private static boolean isException(String route) {
		String path = route.toLowerCase();
		return AdminCsrfGuard.SAFE_GET_PATHS.contains(path) || path.equals("/adminpage/login") || path.startsWith("/adminpage/login/")
				|| path.equals("/adminpage/sso/code") || path.equals("/adminpage/sso/redirect") || path.startsWith("/adminpage/update/");
	}

	// ───────────── 請求 ─────────────

	@Test
	void blocksEveryWriteRoute() throws Throwable {
		List<String> writes = new ArrayList<>();
		List<String> outside = new ArrayList<>();
		for (String route : routes()) {
			if (!isGuarded(route)) {
				outside.add(route);
			} else if (!isException(route)) {
				writes.add(route);
			}
			assertEquals(isGuarded(route) && !isException(route), AppFilter.isBlockedDuringUpgrade(route), route);
		}
		// 首頁、說明頁的轉址、用帳密換 token 的入口，都不改設定
		assertEquals(List.of("/", "/doc.html", "/token/getToken"), outside);
		assertTrue(writes.size() > 200, "掃到的寫入路由太少：" + writes.size());

		for (String route : writes) {
			lock.setRunning(true);
			assertBlocked(post(route));
			lock.setRunning(false);
			assertReaches(post(route));
		}
		assertIdle();
	}

	@Test
	void readsStillWork() throws Throwable {
		lock.setRunning(true);
		int reads = 0;
		for (String route : routes()) {
			if (!isGuarded(route) || !isException(route) || AppFilter.legacyPageRedirect(route) != null) {
				continue;
			}
			assertReaches(post(route));
			if (AdminCsrfGuard.isSafeGetPath(route)) {
				assertReaches(request("GET", route, root));
			}
			reads++;
		}
		assertTrue(reads > 80, "掃到的唯讀路由太少：" + reads);

		// 唯讀的請求不算寫入，進行中時照樣可以開始升版
		lock.setRunning(false);
		AtomicInteger idle = new AtomicInteger();
		run(request("GET", "/adminPage/server/detail", root), ctx -> {
			assertIdle();
			idle.incrementAndGet();
		});
		assertEquals(1, idle.get());
	}

	@ParameterizedTest
	@ValueSource(strings = { "/ADMINPAGE/Server/AddOver", "/adminPage//server/addOver", "/adminPage/server/addOver/",
			"/adminPage/server/addOver;x=1", "/adminPage/update/../server/addOver", "/adminPage/login/../server/addOver",
			"/API/server//insertOrUpdate;x=1" })
	void pathVariantsAreBlockedToo(String path) throws Throwable {
		lock.setRunning(true);
		assertBlocked(post(path));
	}

	/** 沒有登入或沒有權限的人照舊得到原本的回應，不會知道正在升版 */
	@Test
	void othersDoNotLearnAboutTheUpgrade() throws Throwable {
		lock.setRunning(true);
		FakeContext signedOut = new FakeContext(WRITE).method("POST");
		assertEquals(0, run(signedOut));
		assertEquals("/adminPage/login", signedOut.redirectUrl());
		assertEquals("", signedOut.outputText());

		// 靜態檔的路徑不檢查登入，也不是端點
		FakeContext asset = new FakeContext("/adminPage/css/x");
		assertEquals(1, run(asset));
		assertEquals("", asset.outputText());

		Admin limited = store("limited", 1);
		FakeContext noCsrf = new FakeContext(WRITE).method("POST").session("isLogin", true).session("admin", root);
		Map<FakeContext, String> refused = Map.of(noCsrf, "commonStr.csrfRejected",
				request("POST", WRITE, limited), "loginStr.notPermission",
				request("POST", "/adminPage/admin/addOver", limited), "loginStr.notPermission",
				new FakeContext("/api/server/delete").method("POST").header("token", "guess"), "apiStr.wrongToken");
		for (Map.Entry<FakeContext, String> entry : refused.entrySet()) {
			assertEquals(0, run(entry.getKey()));
			assertEquals(m.get(entry.getValue()), JSONUtil.parseObj(entry.getKey().outputText()).getStr("msg"), entry.getKey().path());
		}
	}

	@Test
	void remoteWritesAreNotForwarded() throws Throwable {
		List<String> received = new CopyOnWriteArrayList<>();
		HttpServer node = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		node.createContext("/", exchange -> {
			try (exchange) {
				received.add(exchange.getRequestURI().getPath());
				exchange.sendResponseHeaders(200, -1);
			}
		});
		node.start();
		try {
			Remote remote = new Remote();
			remote.setProtocol("http");
			remote.setIp("127.0.0.1");
			remote.setPort(node.getAddress().getPort());
			remote.setCreditKey(UUID.randomUUID().toString());
			sqlHelper.insertOrUpdate(remote);

			lock.setRunning(true);
			assertBlocked(viewing(WRITE, remote, root));
			assertBlocked(viewing("/adminPage/export/dataImport", remote, root));
			FakeContext limited = viewing("/adminPage/export/dataImport", remote, store("limited", 1));
			assertEquals(0, run(limited));
			assertEquals(m.get("exportStr.noPermission"), JSONUtil.parseObj(limited.outputText()).getStr("msg"));
			assertEquals(List.of(), received);

			assertEquals(0, run(viewing("/adminPage/server/detail", remote, root)));
			assertEquals(List.of("/adminPage/server/detail"), received);

			lock.setRunning(false);
			assertEquals(0, run(viewing(WRITE, remote, root)));
			assertEquals(List.of("/adminPage/server/detail", WRITE), received);
		} finally {
			node.stop(0);
		}
	}

	private FakeContext viewing(String path, Remote remote, Admin admin) {
		return request("POST", path, admin).session("localType", "remote").session("remote", remote);
	}

	@Test
	void aFailedWriteIsNotCountedForever() throws Throwable {
		List<Boolean> idleInside = new ArrayList<>();
		run(post(WRITE), ctx -> {
			idleInside.add(lock.awaitIdle(Duration.ZERO));
			throw new IllegalStateException("write failed");
		});
		assertEquals(List.of(false), idleInside);
		assertIdle();
	}

	// ───────────── 開始與結束升版 ─────────────

	private JsonResult<?> start() {
		ContextHolder.currentSet(request("POST", "/adminPage/update/start", root));
		try {
			return controller.start(NEW, PASS, "");
		} finally {
			ContextHolder.currentRemove();
		}
	}

	/** 送出一個停在 handler 裡的寫入，release 放開後才結束 */
	private Future<?> slowWrite(CountDownLatch release) throws InterruptedException {
		CountDownLatch entered = new CountDownLatch(1);
		Future<?> write = pool.submit(() -> {
			try {
				run(post(WRITE), ctx -> {
					entered.countDown();
					await(release);
				});
			} catch (Throwable e) {
				throw new IllegalStateException(e);
			}
		});
		await(entered);
		return write;
	}

	@Test
	void waitsForRunningWrites() throws Throwable {
		CountDownLatch release = new CountDownLatch(1);
		Future<?> write = slowWrite(release);

		inject(controller, "writeLimit", Duration.ofMillis(50));
		JsonResult<?> busy = start();
		assertFalse(busy.isSuccess());
		assertNotNull(m.get("upgradeStr.busy"));
		assertEquals(m.get("upgradeStr.busy"), busy.getMsg());
		assertFalse(ops.contains("prepare"));
		assertFalse(Files.exists(dir.resolve("web.json")));
		assertFalse(lock.active());
		assertReaches(post(WRITE));

		inject(controller, "writeLimit", LONG);
		Future<JsonResult<?>> start = pool.submit(this::start);
		until(lock::active);
		// 等的期間不收新的寫入，也還沒有送準備
		assertBlocked(post(WRITE));
		assertFalse(ops.contains("prepare"));
		assertFalse(start.isDone());

		release.countDown();
		JsonResult<?> started = start.get(20, TimeUnit.SECONDS);
		assertTrue(started.isSuccess(), started.getMsg());
		assertTrue(ops.contains("prepare"));
		write.get(20, TimeUnit.SECONDS);
		assertBlocked(post(WRITE));
	}

	@ParameterizedTest
	@EnumSource(Result.class)
	void unlocksWhenTheJobEnds(Result result) throws Throwable {
		JsonResult<?> started = start();
		assertTrue(started.isSuccess(), started.getMsg());
		coordinator.tick();
		assertBlocked(post(WRITE));

		save((String) ((Map<?, ?>) started.getObj()).get("jobId"), Phase.done, result);
		coordinator.tick();
		assertReaches(post(WRITE));
		assertIdle();
	}

	// ───────────── UpgradeLock ─────────────

	/** 第二個開始的人不能等，也不能解掉第一個的鎖 */
	@Test
	void onlyOneStarterAtATime() throws Exception {
		assertTrue(lock.beginWrite());
		Future<Boolean> first = pool.submit(() -> lock.awaitIdle(LONG));
		until(lock::active);

		assertFalse(pool.submit(() -> lock.awaitIdle(LONG)).get(10, TimeUnit.SECONDS));
		assertTrue(lock.active());
		assertFalse(lock.beginWrite());

		lock.endWrite();
		assertTrue(first.get(10, TimeUnit.SECONDS));
		assertFalse(lock.awaitIdle(Duration.ZERO));
		assertTrue(lock.active());
		lock.release();
		assertFalse(lock.active());
		assertTrue(lock.beginWrite());
	}

	/** 要等全部的寫入都結束，不是只等一個 */
	@Test
	void waitsForEveryWrite() {
		lock.beginWrite();
		lock.beginWrite();
		lock.endWrite();
		assertFalse(lock.awaitIdle(Duration.ofMillis(20)));
		assertFalse(lock.active());
		lock.endWrite();
		assertIdle();
	}

	@Test
	void anInterruptedStarterUnlocks() throws Exception {
		lock.beginWrite();
		AtomicInteger seen = new AtomicInteger();
		Thread starter = new Thread(() -> {
			if (!lock.awaitIdle(LONG) && Thread.currentThread().isInterrupted()) {
				seen.incrementAndGet();
			}
		});
		starter.start();
		until(lock::active);
		starter.interrupt();
		starter.join(LONG.toMillis());
		assertEquals(1, seen.get());
		assertFalse(lock.active());
		assertTrue(lock.beginWrite());
	}

	/** 兩個來源互不影響：開始的人放手後，作業還在做就繼續鎖 */
	@Test
	void startingAndRunningAreSeparate() {
		assertTrue(lock.awaitIdle(Duration.ZERO));
		lock.setRunning(false);
		assertTrue(lock.active());
		lock.setRunning(true);
		lock.release();
		assertTrue(lock.active());
		assertFalse(lock.beginWrite());
		lock.setRunning(false);
		assertFalse(lock.active());
	}
}
