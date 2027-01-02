package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.ServerSocketChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;
import java.util.stream.Stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.model.Admin;
import com.cym.model.Version;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.HaService;
import com.cym.service.OperateLogService;
import com.cym.service.PasswordVerifier;
import com.cym.service.RemoteCodeStore;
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
import com.cym.utils.AuthUtils;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** E-1014：線上升版的兩個端點。升版服務用替身，進度檔與 web.json 是真的檔案。 */
class UpdateControllerTest {
	private static final String PASS = java.util.UUID.randomUUID() + "Aa1";
	private static final String OLD = "6.0.0";
	private static final String NEW = "6.1.0";
	private static final String TOKEN = java.util.UUID.randomUUID().toString();
	private static final String SOCKET = "upgrader.sock";

	@TempDir
	Path dir;

	/** 升版服務的替身：記下收到的要求；接受 prepare 時照真的服務先寫進度檔再回應。 */
	private class Upgrader extends UpgradeClient {
		final List<String> ops = new CopyOnWriteArrayList<>();
		boolean down;
		/** prepare 回的拒絕代碼 */
		String refuse;
		/** 收到 prepare 之後才斷線；accepted 是斷線時升版服務有沒有接受 */
		boolean breaks;
		boolean accepted;
		/** 設定後，prepare 先停在這裡 */
		CountDownLatch gate;
		final CountDownLatch reached = new CountDownLatch(1);

		@Override
		public UpgradeProgress call(String op, String jobId, String version, boolean health) throws IOException {
			if (down) {
				throw new ConnectException("Connection refused");
			}
			ops.add(op);
			UpgradeProgress progress = UpgradeProgress.read(dir);
			if (!op.equals("prepare")) {
				return progress;
			}
			reached.countDown();
			if (gate != null) {
				await(gate);
			}
			if (refuse != null) {
				progress.refused = refuse;
				return progress;
			}
			if (!breaks || accepted) {
				progress = progress(jobId, Phase.preparing);
				save(progress);
			}
			if (breaks) {
				throw new SocketTimeoutException("no complete line in time");
			}
			return progress;
		}
	}

	private final Upgrader upgrader = new Upgrader();
	private final UpdateController controller = new UpdateController();
	private final UpgradeCoordinator coordinator = new UpgradeCoordinator();
	private final UpgradeLock lock = new UpgradeLock();
	private final InMemorySqlHelper sqlHelper = new InMemorySqlHelper();
	private final AuthUtils authUtils = new AuthUtils();
	private final SettingService settingService = new SettingService();
	private final MessageUtils m = TestMessages.load();
	private final VersionConfig versionConfig = new VersionConfig();
	private final LoginController login = new LoginController();
	private CreditService creditService;
	private Admin root;
	private long now = System.currentTimeMillis();

	@BeforeEach
	void setUp() throws IOException {
		// 替身不聽 socket，只讓檔案在
		Files.createFile(dir.resolve(SOCKET));
		inject(settingService, "sqlHelper", sqlHelper);
		m.setSettingService(settingService);
		creditService = new CreditService();
		inject(creditService, "sqlHelper", sqlHelper);
		AdminService adminService = new AdminService();
		inject(adminService, "sqlHelper", sqlHelper);
		inject(adminService, "creditService", creditService);
		HaService haService = new HaService();
		inject(haService, "settingService", settingService);
		inject(haService, "homeConfig", new HomeConfig());
		PasswordVerifier passwordVerifier = new PasswordVerifier();
		inject(passwordVerifier, "adminService", adminService);
		inject(passwordVerifier, "authUtils", authUtils);
		inject(passwordVerifier, "m", m);

		versionConfig.currentVersion = OLD;
		inject(versionConfig, "newVersion", new Version(NEW, "https://github.com/elf-express/nginxWebUI/releases/tag/v" + NEW));

		inject(coordinator, "installed", true);
		inject(coordinator, "upgradeDir", dir.toString());
		inject(coordinator, "client", upgrader);
		inject(coordinator, "haService", haService);
		inject(coordinator, "versionConfig", versionConfig);
		OperateLogService operateLogService = new OperateLogService();
		inject(operateLogService, "sqlHelper", sqlHelper);
		inject(coordinator, "operateLogService", operateLogService);
		LongSupplier clock = () -> now;
		inject(coordinator, "clock", clock);
		inject(coordinator, "upgradeLock", lock);

		inject(controller, "sqlHelper", sqlHelper);
		inject(controller, "adminService", adminService);
		inject(controller, "m", m);
		inject(controller, "passwordVerifier", passwordVerifier);
		inject(controller, "upgradeCoordinator", coordinator);
		inject(controller, "upgradeLock", lock);

		inject(login, "sqlHelper", sqlHelper);
		inject(login, "adminService", adminService);
		inject(login, "settingService", settingService);
		inject(login, "m", m);
		inject(login, "passwordVerifier", passwordVerifier);
		inject(login, "remoteCodeStore", new RemoteCodeStore());

		root = store("root", 0);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private static void inject(Object target, String field, Object value) {
		ReflectUtil.setFieldValue(target, field, value);
	}

	private static void await(CountDownLatch latch) {
		try {
			assertTrue(latch.await(20, TimeUnit.SECONDS));
		} catch (InterruptedException e) {
			throw new IllegalStateException(e);
		}
	}

	private Admin store(String name, int type) {
		Admin admin = new Admin();
		admin.setName(name);
		admin.setPass(EncodePassUtils.encode(PASS));
		admin.setAuth(false);
		admin.setType(type);
		sqlHelper.insertOrUpdate(admin);
		return admin;
	}

	private static UpgradeProgress progress(String jobId, Phase phase) {
		UpgradeProgress progress = new UpgradeProgress();
		progress.jobId = jobId;
		progress.from = OLD;
		progress.to = NEW;
		progress.phase = phase;
		return progress;
	}

	/** 照升版服務的格式寫進度檔；也和它一樣改名置換，別的執行緒才不會讀到寫一半的 */
	private void save(UpgradeProgress progress) throws IOException {
		Path temp = Files.writeString(dir.resolve("progress.tmp"), progress.toJson());
		Files.move(temp, dir.resolve(UpgradeProgress.FILE), StandardCopyOption.ATOMIC_MOVE);
	}

	private static FakeContext request() {
		FakeContext ctx = new FakeContext("/adminPage/update");
		ContextHolder.currentSet(ctx);
		return ctx;
	}

	/** session 裡是登入當時的副本，和資料庫的不是同一個物件 */
	private static FakeContext signedIn(Admin admin) {
		Admin copy = new Admin();
		copy.setId(admin.getId());
		copy.setName(admin.getName());
		copy.setType(admin.getType());
		return request().session("isLogin", true).session("admin", copy);
	}

	private JsonResult<?> start(String version, String password, String code) {
		signedIn(root);
		return controller.start(version, password, code);
	}

	private String started() {
		JsonResult<?> result = start(NEW, PASS, "");
		assertTrue(result.isSuccess(), result.getMsg());
		String jobId = (String) ((Map<?, ?>) result.getObj()).get("jobId");
		assertTrue(jobId.matches("[A-Za-z0-9-]{1,64}"), jobId);
		return jobId;
	}

	/** 實際送出的 JSON */
	private JSONObject status() {
		FakeContext ctx = signedIn(root);
		controller.status();
		JSONObject answer = JSONUtil.parseObj(ctx.outputText());
		assertTrue(answer.getBool("success"), ctx.outputText());
		return answer.getJSONObject("obj");
	}

	private void assertRefused(String messageKey, JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertNotNull(m.get(messageKey), messageKey);
		assertEquals(m.get(messageKey), result.getMsg());
		assertNull(result.getObj());
	}

	private void assertNothingStarted() throws IOException {
		assertFalse(upgrader.ops.contains("prepare"));
		try (Stream<Path> files = Files.list(dir)) {
			assertEquals(List.of(), files.filter(file -> !file.endsWith(UpgradeProgress.FILE) && !file.endsWith(SOCKET)).toList());
		}
	}

	@ParameterizedTest
	@ValueSource(strings = { "restricted", "demoted", "deleted", "creditKey", "token", "signedOut" })
	void needsASuperAdminSession(String who) throws IOException {
		UpgradeProgress running = progress("job-secret", Phase.executing);
		running.reason = "health";
		running.backupPath = "/backup/secret";
		save(running);
		root.setApi(true);
		root.setToken(TOKEN);
		root.setTokenTimeout(Long.MAX_VALUE);
		String creditKey = creditService.make(root.getId());

		for (boolean start : new boolean[] { true, false }) {
			FakeContext ctx = switch (who) {
				case "restricted" -> signedIn(store("limited-" + start, 1));
				// 登入之後才被改成受限帳號，session 裡還是超管
				case "demoted" -> {
					Admin demoted = store("demoted-" + start, 0);
					FakeContext session = signedIn(demoted);
					demoted.setType(1);
					yield session;
				}
				case "deleted" -> {
					Admin deleted = store("deleted-" + start, 0);
					sqlHelper.deleteById(deleted.getId(), Admin.class);
					yield signedIn(deleted);
				}
				case "creditKey" -> request().param("creditKey", creditKey);
				case "token" -> request().header("token", TOKEN);
				// 有帳號但沒有登入狀態
				default -> request().session("admin", root);
			};
			JsonResult<?> result = start ? controller.start(NEW, PASS, "") : controller.status();

			assertRefused("loginStr.notPermission", result);
			assertEquals("401", result.getStatus());
			String sent = ctx.outputText() + JSONUtil.toJsonStr(result);
			for (String secret : List.of("job-secret", "jobId", "steps", "health", "/backup", OLD, NEW)) {
				assertFalse(sent.contains(secret), secret);
			}
		}
		assertNothingStarted();
	}

	@ParameterizedTest
	@CsvSource({ "notInstalled, upgradeStr.notInstalled", "unreachable, upgradeStr.unreachable", "running, upgradeStr.running",
			"otherVersion, upgradeStr.versionMismatch", "noNewVersion, upgradeStr.noNewVersion", "wrongPassword, loginStr.backError2",
			"wrongCode, loginStr.backError6", "ha, upgradeStr.haNotReady" })
	void refusesWithItsOwnMessage(String reason, String messageKey) throws IOException {
		String version = NEW;
		String password = PASS;
		switch (reason) {
			case "notInstalled" -> inject(coordinator, "installed", false);
			case "unreachable" -> upgrader.down = true;
			case "running" -> save(progress("other", Phase.prepared));
			case "otherVersion" -> version = OLD;
			case "noNewVersion" -> {
				version = OLD;
				inject(versionConfig, "newVersion", null);
			}
			case "wrongPassword" -> password = "wrong";
			case "wrongCode" -> {
				root.setAuth(true);
				root.setKey(authUtils.makeKey());
			}
			default -> settingService.set("ha.enabled", "true");
		}

		assertRefused(messageKey, start(version, password, "x"));
		assertNothingStarted();
	}

	/** 前面的檢查沒過就不比對密碼，不會用掉失敗次數 */
	@Test
	void earlierChecksDoNotCountAsFailures() {
		for (int i = 0; i < 6; i++) {
			assertRefused("upgradeStr.versionMismatch", start(OLD, "wrong", ""));
		}
		started();
	}

	@Test
	void startsWithPasswordAndCode() throws IOException {
		root.setAuth(true);
		root.setKey(authUtils.makeKey());
		String code = String.valueOf(authUtils.getCode(root.getKey()));

		assertTrue(start(NEW, PASS, code).isSuccess());

		assertEquals(List.of("status", "prepare"), upgrader.ops);
		String saved = Files.readString(dir.resolve("web.json"));
		JSONObject job = JSONUtil.parseObj(saved);
		assertEquals(Set.of("jobId", "admin", "from", "to", "startedAt", "step", "logged"), job.keySet());
		assertEquals(status().getStr("jobId"), job.getStr("jobId"));
		assertEquals(List.of("root", OLD, NEW), List.of(job.getStr("admin"), job.getStr("from"), job.getStr("to")));
		assertFalse(saved.contains(PASS));
	}

	@Test
	void failuresShareTheLoginLimit() {
		String wrong = Base64.encode(Base64.encode("wrong"));
		String name = Base64.encode(Base64.encode("root"));
		String captcha = Base64.encode(Base64.encode("1234"));
		for (int i = 0; i < 3; i++) {
			request().session("captcha", "1234");
			assertRefused("loginStr.backError2", login.submitLogin(name, wrong, captcha, null, null));
		}
		for (int i = 0; i < 2; i++) {
			assertRefused("loginStr.backError2", start(NEW, "wrong", ""));
		}

		JsonResult<?> sixth = start(NEW, PASS, "");
		assertFalse(sixth.isSuccess());
		assertEquals(m.get("loginStr.locked").replace("{0}", "15"), sixth.getMsg());
		assertFalse(upgrader.ops.contains("prepare"));
	}

	@Test
	void statusHasEveryField() {
		JSONObject idle = status();
		assertEquals(Set.of("jobId", "state", "from", "to", "steps", "reason", "warnings", "backupPath", "nodes", "syncPaused",
				"installed", "codeRequired"), idle.keySet());
		assertEquals("idle", idle.getStr("state"));
		assertTrue(idle.isNull("jobId") && idle.isNull("nodes"));
		assertEquals(Boolean.FALSE, idle.get("syncPaused"));
		assertEquals(Boolean.FALSE, idle.get("codeRequired"));
		assertEquals(0, idle.getJSONArray("steps").size());

		root.setAuth(true);
		assertEquals(Boolean.TRUE, status().get("codeRequired"));
		root.setAuth(false);

		String jobId = started();
		JSONObject running = status();
		assertEquals(List.of(jobId, "running", OLD, NEW),
				List.of(running.getStr("jobId"), running.getStr("state"), running.getStr("from"), running.getStr("to")));
		assertEquals(List.of("backup:running", "upgradeSelf:waiting", "verifySelf:waiting"), steps(running));
		JSONObject step = running.getJSONArray("steps").getJSONObject(0);
		assertEquals(Set.of("key", "node", "state", "message"), step.keySet());
		assertTrue(step.isNull("node") && step.isNull("message"));
	}

	private static List<String> steps(JSONObject status) {
		return status.getJSONArray("steps").stream().map(JSONObject.class::cast)
				.map(step -> step.getStr("key") + ":" + step.getStr("state") + (step.isNull("message") ? "" : ":" + step.getStr("message"))).toList();
	}

	@ParameterizedTest
	@CsvSource(nullValues = "-", value = {
			"prepared, -, -, -, running, backup:done upgradeSelf:waiting verifySelf:waiting",
			"executing, -, -, -, running, backup:done upgradeSelf:running verifySelf:waiting",
			"executed, -, -, -, running, backup:done upgradeSelf:done verifySelf:done",
			"selfReplacing, -, -, -, running, backup:done upgradeSelf:done verifySelf:done",
			"rollingBack, -, replace, start, running, backup:done upgradeSelf:failed:start verifySelf:waiting rollbackSelf:running",
			"done, success, -, -, success, backup:done upgradeSelf:done verifySelf:done",
			"done, stopped, -, timeout, stopped, backup:done upgradeSelf:waiting verifySelf:waiting",
			"done, rolledBack, health, health, rolledBack, backup:done upgradeSelf:done verifySelf:failed:health rollbackSelf:restored",
			"done, rolledBack, replace, start, rolledBack, backup:done upgradeSelf:failed:start verifySelf:waiting rollbackSelf:restored",
			"done, failed, replace, backup, failed, backup:done upgradeSelf:failed:backup verifySelf:waiting",
			"done, failed, rollback, rollback, failed, backup:done upgradeSelf:failed verifySelf:waiting rollbackSelf:failed:rollback" })
	void stepsFollowTheProgress(Phase phase, Result result, String failedStep, String reason, String state, String steps) throws IOException {
		UpgradeProgress progress = progress("job", phase);
		progress.result = result;
		progress.failedStep = failedStep;
		progress.reason = reason;
		progress.backupPath = "/backup/job";
		progress.warnings.add("upgraderOld");
		save(progress);

		JSONObject status = status();
		assertEquals(state, status.getStr("state"));
		assertEquals(List.of(steps.split(" ")), steps(status));
		assertEquals(reason, status.getStr("reason"));
		assertEquals("/backup/job", status.getStr("backupPath"));
		assertEquals(List.of("upgraderOld"), status.getJSONArray("warnings").toList(String.class));
	}

	@Test
	void installedFollowsTheMark() throws IOException {
		inject(coordinator, "installed", false);
		assertEquals(Boolean.FALSE, status().get("installed"));
		inject(coordinator, "installed", true);
		assertEquals(Boolean.TRUE, status().get("installed"));

		String jobId = started();
		save(progress(jobId, Phase.executing));
		for (boolean down : new boolean[] { true, false }) {
			upgrader.down = down;
			JSONObject status = status();
			assertEquals(Boolean.TRUE, status.get("installed"));
			assertEquals(jobId, status.getStr("jobId"));
			assertEquals("running", status.getStr("state"));
		}
	}

	@ParameterizedTest
	@CsvSource({ "release, upgradeStr.release", "version, upgradeStr.versionMismatch", "phase, upgradeStr.running", "request, upgradeStr.startFailed" })
	void reportsARefusedPrepare(String code, String messageKey) throws IOException {
		upgrader.refuse = code;

		assertRefused(messageKey, start(NEW, PASS, ""));

		assertEquals(List.of("status", "prepare"), upgrader.ops);
		assertFalse(Files.exists(dir.resolve("web.json")));
		assertFalse(coordinator.running());
		assertFalse(lock.active());
		assertEquals("idle", status().getStr("state"));

		upgrader.refuse = null;
		started();
		assertTrue(lock.active());
	}

	/** 被拒絕的這一次不算開始，上一次的結果要留著 */
	@Test
	void aRefusedPrepareKeepsTheLastResult() throws IOException {
		String first = started();
		UpgradeProgress done = progress(first, Phase.done);
		done.result = Result.stopped;
		done.failedStep = done.reason = "space";
		save(done);
		// 先寫好操作記錄，web.json 就不會再變
		coordinator.tick();
		String saved = Files.readString(dir.resolve("web.json"));

		upgrader.refuse = "release";
		assertRefused("upgradeStr.release", start(NEW, PASS, ""));

		assertEquals(saved, Files.readString(dir.resolve("web.json")));
		JSONObject status = status();
		assertEquals(first, status.getStr("jobId"));
		assertEquals("stopped", status.getStr("state"));
		assertEquals("space", status.getStr("reason"));
		assertEquals(List.of("backup:failed:space", "upgradeSelf:waiting", "verifySelf:waiting"), steps(status));

		upgrader.refuse = null;
		assertNotEquals(first, started());
	}

	/** 送出後連線中斷：升版服務可能已經在做，不能說沒有作業 */
	@Test
	void aLostAnswerIsStillAJob() throws IOException {
		upgrader.breaks = true;
		upgrader.accepted = true;
		String jobId = started();
		assertEquals(jobId, status().getStr("jobId"));
		assertEquals("running", status().getStr("state"));
		now += TimeUnit.HOURS.toMillis(1);
		assertTrue(coordinator.running());
		assertRefused("upgradeStr.running", start(NEW, PASS, ""));
	}

	/** 中斷後升版服務一直沒有開始：先當成進行中，過了它還可能接受的時間才算沒有開始 */
	@Test
	void aPrepareThatNeverArrivedEndsAsInterrupted() {
		upgrader.breaks = true;
		String jobId = started();
		assertEquals("running", status().getStr("state"));
		assertRefused("upgradeStr.running", start(NEW, PASS, ""));

		now += TimeUnit.MINUTES.toMillis(5);
		JSONObject status = status();
		assertEquals(List.of(jobId, "stopped", "interrupted"), List.of(status.getStr("jobId"), status.getStr("state"), status.getStr("reason")));
		upgrader.breaks = false;
		assertNotEquals(jobId, started());
	}

	/** 檢查過了、驗密碼的期間升版服務停掉：socket 檔不見了，或檔案還在但沒有人在聽。送準備的是真的 client */
	@ParameterizedTest
	@ValueSource(booleans = { true, false })
	void aPrepareThatCannotConnectLeavesNoJob(boolean socketLeft) throws IOException {
		Files.delete(dir.resolve(SOCKET));
		if (socketLeft) {
			try (ServerSocketChannel closed = ServerSocketChannel.open(StandardProtocolFamily.UNIX)) {
				closed.bind(UnixDomainSocketAddress.of(dir.resolve(SOCKET)));
			}
		}
		UpgradeClient real = new UpgradeClient(dir);
		inject(coordinator, "client", new UpgradeClient() {
			@Override
			public UpgradeProgress call(String op, String jobId, String version, boolean health) throws IOException {
				return (op.equals("prepare") ? real : upgrader).call(op, jobId, version, health);
			}
		});

		assertRefused("upgradeStr.unreachable", start(NEW, PASS, ""));
		assertFalse(Files.exists(dir.resolve("web.json")));
		assertFalse(coordinator.running());
		assertEquals("idle", status().getStr("state"));
	}

	/** 正在升版而服務剛好重啟：說正在升版，不說連不到 */
	@Test
	void aRunningJobIsReportedWhileTheUpgraderIsDown() throws IOException {
		save(progress("job", Phase.executing));
		upgrader.down = true;
		assertEquals("upgradeStr.running", coordinator.check(NEW));
		assertRefused("upgradeStr.running", start(NEW, PASS, ""));
		UpgradeCoordinator.Refused refused = assertThrows(UpgradeCoordinator.Refused.class, () -> coordinator.start(root, NEW));
		assertEquals("upgradeStr.running", refused.messageKey);
		assertNothingStarted();
	}

	/** 進度檔壞掉時不知道有沒有在升版：查狀態回錯誤，也不能開始 */
	@Test
	void unreadableProgressIsNotIdle() throws IOException {
		Files.writeString(dir.resolve(UpgradeProgress.FILE), "{");
		assertRefused("upgradeStr.statusFailed", start(NEW, PASS, ""));
		UpgradeCoordinator.Refused refused = assertThrows(UpgradeCoordinator.Refused.class, () -> coordinator.start(root, NEW));
		assertEquals("upgradeStr.statusFailed", refused.messageKey);
		signedIn(root);
		assertRefused("upgradeStr.statusFailed", controller.status());
		assertNothingStarted();
	}

	/** 寫著結束卻沒有結果：不知道怎麼結束的，和壞掉一樣處理 */
	@Test
	void aFinishedJobWithoutAResultIsUnreadable() throws IOException {
		save(progress("job", Phase.done));
		signedIn(root);
		assertRefused("upgradeStr.statusFailed", controller.status());
		assertRefused("upgradeStr.statusFailed", start(NEW, PASS, ""));
		assertNothingStarted();
	}

	/** 密碼不對的請求不能讓別人的寫入停下來 */
	@Test
	void locksWritesOnlyAfterThePassword() throws Exception {
		assertTrue(lock.beginWrite());
		assertRefused("loginStr.backError2", start(NEW, "wrong", ""));
		assertFalse(lock.active());

		inject(controller, "writeLimit", Duration.ofMillis(20));
		assertRefused("upgradeStr.busy", start(NEW, PASS, ""));
		assertFalse(lock.active());
		assertNothingStarted();

		lock.endWrite();
		started();
	}

	/** 第一個還在等寫入結束，第二個被擋的原因是正在開始升版，不是寫入 */
	@Test
	void aSecondStartIsToldThatAnUpgradeIsStarting() throws Exception {
		assertTrue(lock.beginWrite());
		ExecutorService pool = Executors.newSingleThreadExecutor();
		try {
			Future<JsonResult<?>> first = pool.submit(() -> start(NEW, PASS, ""));
			long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
			while (!lock.active()) {
				assertTrue(System.nanoTime() < deadline);
				Thread.sleep(5);
			}
			assertRefused("upgradeStr.running", start(NEW, PASS, ""));
			assertNothingStarted();

			lock.endWrite();
			assertTrue(first.get(20, TimeUnit.SECONDS).isSuccess());
		} finally {
			pool.shutdownNow();
		}
	}

	@Test
	void onlyOneOfTwoStartsWins() throws Exception {
		upgrader.gate = new CountDownLatch(1);
		ExecutorService pool = Executors.newFixedThreadPool(2);
		try {
			List<Future<String>> starts = new ArrayList<>();
			starts.add(pool.submit(() -> coordinator.start(root, NEW)));
			await(upgrader.reached);
			// 第一個還在等回應時就查得到作業
			String jobId = status().getStr("jobId");
			assertEquals("running", status().getStr("state"));
			assertRefused("upgradeStr.running", start(NEW, PASS, ""));
			// 已經通過前面檢查的第二個
			starts.add(pool.submit(() -> coordinator.start(root, NEW)));
			upgrader.gate.countDown();

			Set<String> results = new HashSet<>();
			for (Future<String> start : starts) {
				try {
					results.add(start.get(20, TimeUnit.SECONDS));
				} catch (ExecutionException e) {
					results.add(((UpgradeCoordinator.Refused) e.getCause()).messageKey);
				}
			}
			assertEquals(Set.of(jobId, "upgradeStr.running"), results);
			assertEquals(1, upgrader.ops.stream().filter("prepare"::equals).count());
		} finally {
			pool.shutdownNow();
		}
	}
}
