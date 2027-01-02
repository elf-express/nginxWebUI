package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Date;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.config.VersionConfig;
import com.cym.model.Admin;
import com.cym.model.OperateLog;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.upgrade.UpgradeClient;
import com.cym.upgrade.UpgradeProgress;
import com.cym.upgrade.UpgradeProgress.Phase;
import com.cym.upgrade.UpgradeProgress.Result;

import cn.hutool.core.date.DateUtil;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** E-1014：升版作業的推進、重啟後接續與操作記錄。升版服務用替身，進度檔與 web.json 是真的檔案。 */
class UpgradeCoordinatorTest {
	private static final String OLD = "6.0.0";
	private static final String NEW = "6.1.0";

	@TempDir
	Path dir;

	/** 升版服務的替身：和真的一樣，只在對的階段接受要求，先寫進度檔再回應。背景做完的部分由 {@link #reach} 代替。 */
	private class Upgrader extends UpgradeClient {
		final List<String> ops = new CopyOnWriteArrayList<>();
		boolean down;
		/** 下一個要求沒有送到 */
		boolean losesRequest;
		/** 下一個要求有照做，但回應沒有收到 */
		boolean losesAnswer;
		boolean refusesPrepare;
		/** 設定後，收到要求先停在這裡 */
		volatile CountDownLatch gate;
		final CountDownLatch reached = new CountDownLatch(1);

		@Override
		public UpgradeProgress call(String op, String jobId, String version, boolean health) throws IOException {
			if (down) {
				throw new ConnectException("Connection refused");
			}
			ops.add(op);
			CountDownLatch waiting = gate;
			if (waiting != null) {
				reached.countDown();
				await(waiting);
			}
			if (losesRequest) {
				losesRequest = false;
				throw new SocketTimeoutException("no complete line in time");
			}
			UpgradeProgress progress = UpgradeProgress.read(dir);
			Phase next = switch (op + " " + progress.phase) {
				case "prepare idle", "prepare done" -> Phase.preparing;
				case "execute prepared" -> Phase.executing;
				case "confirm executed" -> Phase.selfReplacing;
				default -> null;
			};
			if (next == null || op.equals("prepare") && refusesPrepare) {
				progress.refused = next == null ? "phase" : "release";
				return progress;
			}
			if (op.equals("prepare")) {
				progress = new UpgradeProgress();
				progress.jobId = jobId;
				progress.from = OLD;
				progress.to = version;
			} else if (!jobId.equals(progress.jobId)) {
				progress.refused = "jobId";
				return progress;
			}
			progress.phase = next;
			write(progress);
			if (losesAnswer) {
				losesAnswer = false;
				throw new SocketTimeoutException("no complete line in time");
			}
			return progress;
		}
	}

	/** 資料庫連不到時寫不進去 */
	private static class Database extends InMemorySqlHelper {
		boolean down;

		@Override
		public String insert(Object object) {
			if (down) {
				throw new IllegalStateException("database is down");
			}
			return super.insert(object);
		}
	}

	private final Upgrader upgrader = new Upgrader();
	private final Admin root = new Admin();
	private Database database = new Database();
	private UpgradeCoordinator coordinator;
	private UpgradeLock lock;
	private ExecutorService pool;
	private boolean diskFull;
	private long now = 1_800_000_000_000L;

	@BeforeEach
	void setUp() throws IOException {
		// 替身不聽 socket，只讓檔案在
		Files.createFile(dir.resolve("upgrader.sock"));
		root.setName("root");
		pool = Executors.newFixedThreadPool(2);
		restart();
	}

	@AfterEach
	void tearDown() {
		pool.shutdownNow();
	}

	/** nginxWebUI 重啟：記憶體裡的都沒有了，只剩檔案與資料庫 */
	private void restart() {
		OperateLogService operateLogService = new OperateLogService();
		operateLogService.sqlHelper = database;
		VersionConfig versionConfig = new VersionConfig();
		versionConfig.currentVersion = OLD;
		coordinator = new UpgradeCoordinator();
		coordinator.installed = true;
		coordinator.upgradeDir = dir.toString();
		coordinator.haService = new HaService() {
			@Override
			public void writeAtomic(Path target, String content) throws IOException {
				if (diskFull) {
					throw new IOException("No space left on device");
				}
				super.writeAtomic(target, content);
			}
		};
		coordinator.versionConfig = versionConfig;
		coordinator.operateLogService = operateLogService;
		lock = new UpgradeLock();
		coordinator.upgradeLock = lock;
		LongSupplier clock = () -> now;
		ReflectUtil.setFieldValue(coordinator, "clock", clock);
		coordinator.init();
		ReflectUtil.setFieldValue(coordinator, "client", upgrader);
	}

	private static void await(CountDownLatch latch) {
		try {
			assertTrue(latch.await(20, TimeUnit.SECONDS));
		} catch (InterruptedException e) {
			throw new IllegalStateException(e);
		}
	}

	/** 和升版服務一樣改名置換，別的執行緒才不會讀到寫一半的 */
	private void write(UpgradeProgress progress) throws IOException {
		Path temp = Files.writeString(dir.resolve("progress.tmp"), progress.toJson());
		Files.move(temp, dir.resolve(UpgradeProgress.FILE), StandardCopyOption.ATOMIC_MOVE);
	}

	/** 升版服務在背景做到這個階段 */
	private void reach(Phase phase) throws IOException {
		UpgradeProgress progress = UpgradeProgress.read(dir);
		progress.phase = phase;
		write(progress);
	}

	private void finish(Result result, String reason) throws IOException {
		UpgradeProgress progress = UpgradeProgress.read(dir);
		progress.phase = Phase.done;
		progress.result = result;
		progress.reason = reason;
		progress.updatedAt = now;
		write(progress);
	}

	private JSONObject saved() throws IOException {
		return JSONUtil.parseObj(Files.readString(dir.resolve("web.json")));
	}

	private List<OperateLog> logs() {
		return database.findAll(OperateLog.class);
	}

	private String start() throws UpgradeCoordinator.Refused {
		return coordinator.start(root, NEW);
	}

	private void assertState(String state, String jobId) throws IOException {
		assertEquals(List.of(state, jobId), List.of(coordinator.view().get("state"), coordinator.view().get("jobId")));
	}

	@Test
	void runsPrepareExecuteConfirmInOrder() throws Exception {
		String jobId = start();
		coordinator.tick();
		assertEquals(List.of("prepare"), upgrader.ops);

		reach(Phase.prepared);
		coordinator.tick();
		// 執行中只等，不再送
		coordinator.tick();
		assertEquals(List.of("prepare", "execute"), upgrader.ops);
		assertEquals("execute", saved().getStr("step"));

		reach(Phase.executed);
		coordinator.tick();
		coordinator.tick();
		assertEquals(List.of("prepare", "execute", "confirm"), upgrader.ops);
		assertEquals("confirm", saved().getStr("step"));
		assertState("running", jobId);

		finish(Result.success, null);
		coordinator.tick();
		coordinator.tick();
		assertEquals(List.of("prepare", "execute", "confirm"), upgrader.ops);
		assertState("success", jobId);
	}

	@ParameterizedTest
	@ValueSource(booleans = { true, false })
	void resumesWithoutRestarting(boolean healthy) throws Exception {
		String jobId = start();
		List<Phase> phases = healthy ? List.of(Phase.preparing, Phase.prepared, Phase.executing, Phase.executed, Phase.selfReplacing)
				: List.of(Phase.preparing, Phase.prepared, Phase.executing, Phase.rollingBack);
		for (Phase phase : phases) {
			reach(phase);
			restart();
			assertState("running", jobId);
			coordinator.tick();
			assertState("running", jobId);
		}
		finish(healthy ? Result.success : Result.rolledBack, null);
		restart();
		coordinator.tick();

		assertState(healthy ? "success" : "rolledBack", jobId);
		assertEquals(healthy ? List.of("prepare", "execute", "confirm") : List.of("prepare", "execute"), upgrader.ops);
		assertEquals(1, logs().size());
	}

	@ParameterizedTest
	@CsvSource(nullValues = "-", value = { "success, -", "stopped, space", "rolledBack, health", "failed, rollback" })
	void mapsFourResults(Result result, String reason) throws Exception {
		long startedAt = now;
		String jobId = start();
		now += TimeUnit.MINUTES.toMillis(7);
		long endedAt = now;
		finish(result, reason);
		now += TimeUnit.MINUTES.toMillis(1);
		coordinator.tick();

		assertState(result.name(), jobId);
		OperateLog log = logs().get(0);
		assertEquals("root", log.getAdminName());
		assertTrue(log.getBeforeConf().contains(OLD), log.getBeforeConf());
		assertTrue(log.getBeforeConf().contains(DateUtil.formatDateTime(new Date(startedAt))), log.getBeforeConf());
		for (String part : List.of(NEW, DateUtil.formatDateTime(new Date(endedAt)), result.name(), reason == null ? "" : reason)) {
			assertTrue(log.getAfterConf().contains(part), log.getAfterConf());
		}
		assertFalse(log.getAfterConf().contains("null"), log.getAfterConf());
	}

	/** 退回時資料庫還原成升版前的備份，裡面沒有這次的記錄 */
	@Test
	void logsOnce() throws Exception {
		start();
		reach(Phase.rollingBack);
		coordinator.tick();
		assertEquals(0, logs().size());

		database = new Database();
		finish(Result.rolledBack, "health");
		for (int i = 0; i < 2; i++) {
			restart();
			coordinator.tick();
			coordinator.tick();
			assertEquals(1, logs().size());
		}
	}

	@Test
	void unreachableUpgraderKeepsRunning() throws Exception {
		String jobId = start();
		reach(Phase.prepared);
		upgrader.down = true;
		try (LogCapture log = LogCapture.attach(UpgradeCoordinator.class)) {
			for (int i = 0; i < 3; i++) {
				coordinator.tick();
				assertState("running", jobId);
			}
			assertEquals(1, log.messages().stream().filter(message -> message.contains("Connection refused")).count(), log.messages().toString());
		}

		upgrader.down = false;
		coordinator.tick();
		assertEquals(List.of("prepare", "execute"), upgrader.ops);
		assertState("running", jobId);
	}

	/** 要求沒送到就再送，送到了只是沒收到回應就不重複 */
	@ParameterizedTest
	@ValueSource(booleans = { true, false })
	void aLostRequestIsSentAgain(boolean arrived) throws Exception {
		start();
		reach(Phase.prepared);
		upgrader.losesAnswer = arrived;
		upgrader.losesRequest = !arrived;
		coordinator.tick();
		coordinator.tick();
		coordinator.tick();

		assertEquals(arrived ? List.of("prepare", "execute") : List.of("prepare", "execute", "execute"), upgrader.ops);
		assertEquals(Phase.executing, UpgradeProgress.read(dir).phase);
	}

	/** 進度檔是別的作業，或網頁沒有作業（例如用命令列升版）：不插手 */
	@ParameterizedTest
	@ValueSource(booleans = { true, false })
	void leavesOtherJobsAlone(boolean hasJob) throws Exception {
		if (hasJob) {
			start();
			upgrader.ops.clear();
			now += TimeUnit.HOURS.toMillis(1);
		}
		UpgradeProgress other = new UpgradeProgress();
		other.jobId = "other";
		for (Phase phase : List.of(Phase.prepared, Phase.executed)) {
			other.phase = phase;
			write(other);
			coordinator.tick();
		}
		assertEquals(List.of(), upgrader.ops);
		assertEquals(0, logs().size());
	}

	/** 檔案壞掉時不能讓排程停掉，也不能每 2 秒記一次 */
	@ParameterizedTest
	@ValueSource(strings = { UpgradeProgress.FILE, "web.json" })
	void aBrokenFileIsReportedOnce(String file) throws Exception {
		start();
		reach(Phase.prepared);
		Files.writeString(dir.resolve(file), "{");
		try (LogCapture log = LogCapture.attach(UpgradeCoordinator.class)) {
			for (int i = 0; i < 3; i++) {
				coordinator.tick();
			}
			assertEquals(1, log.messages().size(), log.messages().toString());
		}
		assertEquals(List.of("prepare"), upgrader.ops);
	}

	@Test
	void aFailedLogIsWrittenLater() throws Exception {
		start();
		finish(Result.success, null);
		database.down = true;
		coordinator.tick();
		assertFalse(saved().getBool("logged"));

		database.down = false;
		coordinator.tick();
		coordinator.tick();
		assertEquals(1, logs().size());
		assertTrue(saved().getBool("logged"));
	}

	/** 記錄寫了、web.json 存不了時，不能每 2 秒多一筆 */
	@Test
	void aFullDiskDoesNotRepeatTheLog() throws Exception {
		start();
		finish(Result.success, null);
		diskFull = true;
		for (int i = 0; i < 3; i++) {
			coordinator.tick();
		}
		assertEquals(1, logs().size());

		diskFull = false;
		coordinator.tick();
		assertEquals(1, logs().size());
		assertTrue(saved().getBool("logged"));
	}

	@Test
	void startLogsTheLastJobFirst() throws Exception {
		start();
		finish(Result.stopped, "space");
		start();
		assertEquals(1, logs().size());
		assertTrue(logs().get(0).getAfterConf().contains("space"));
		assertFalse(saved().getBool("logged"));

		finish(Result.success, null);
		coordinator.tick();
		assertEquals(2, logs().size());
	}

	/** 被拒絕而還原時，還原成已經寫過記錄的樣子 */
	@Test
	void aRefusedStartDoesNotLogTheLastJobTwice() throws Exception {
		String first = start();
		finish(Result.stopped, "space");
		upgrader.refusesPrepare = true;
		assertThrows(UpgradeCoordinator.Refused.class, this::start);
		coordinator.tick();

		assertEquals(1, logs().size());
		assertState("stopped", first);
	}

	@Test
	void aFailedLogDoesNotStopTheNextJob() throws Exception {
		String first = start();
		finish(Result.stopped, "space");
		database.down = true;
		String second = start();
		assertState("running", second);
		assertFalse(first.equals(second));
	}

	/** 準備最久要等 60 秒，這段時間排程與別的請求不能跟著等 */
	@Test
	void waitingForTheUpgraderBlocksNobody() throws Exception {
		upgrader.gate = new CountDownLatch(1);
		Future<String> first = pool.submit(this::start);
		await(upgrader.reached);

		pool.submit(coordinator::tick).get(20, TimeUnit.SECONDS);
		ExecutionException second = assertThrows(ExecutionException.class, () -> pool.submit(this::start).get(20, TimeUnit.SECONDS));
		assertEquals("upgradeStr.running", ((UpgradeCoordinator.Refused) second.getCause()).messageKey);

		upgrader.gate.countDown();
		assertState("running", first.get(20, TimeUnit.SECONDS));
		assertEquals(List.of("prepare"), upgrader.ops);
	}

	/** 排程器不等上一輪結束 */
	@Test
	void aSlowTickIsNotRepeated() throws Exception {
		start();
		reach(Phase.prepared);
		upgrader.gate = new CountDownLatch(1);
		Future<?> slow = pool.submit(coordinator::tick);
		await(upgrader.reached);

		pool.submit(coordinator::tick).get(20, TimeUnit.SECONDS);
		ExecutionException blocked = assertThrows(ExecutionException.class, () -> pool.submit(this::start).get(20, TimeUnit.SECONDS));
		assertEquals("upgradeStr.running", ((UpgradeCoordinator.Refused) blocked.getCause()).messageKey);

		upgrader.gate.countDown();
		slow.get(20, TimeUnit.SECONDS);
		assertEquals(List.of("prepare", "execute"), upgrader.ops);
	}

	/** 等回應時 web.json 已經換成別的作業，就不能拿舊的蓋回去 */
	@Test
	void aRefusedStartOnlyRemovesItsOwnJob() throws Exception {
		upgrader.refusesPrepare = true;
		upgrader.gate = new CountDownLatch(1);
		Future<String> refused = pool.submit(this::start);
		await(upgrader.reached);
		String other = saved().set("jobId", "other").toString();
		Files.writeString(dir.resolve("web.json"), other);

		upgrader.gate.countDown();
		assertThrows(ExecutionException.class, () -> refused.get(20, TimeUnit.SECONDS));
		assertEquals(other, Files.readString(dir.resolve("web.json")));
	}

	/** 重啟後第一個 tick 之前就要鎖住 */
	@Test
	void aRestartKeepsWritesLocked() throws Exception {
		assertFalse(lock.active());
		start();
		assertTrue(lock.active());
		reach(Phase.executing);
		restart();
		assertTrue(lock.active());

		finish(Result.success, null);
		restart();
		assertFalse(lock.active());
	}

	@Test
	void aRefusedStartUnlocks() throws Exception {
		upgrader.refusesPrepare = true;
		upgrader.gate = new CountDownLatch(1);
		Future<String> refused = pool.submit(this::start);
		await(upgrader.reached);
		assertTrue(lock.active());
		coordinator.tick();
		assertTrue(lock.active());

		upgrader.gate.countDown();
		assertThrows(ExecutionException.class, () -> refused.get(20, TimeUnit.SECONDS));
		assertFalse(lock.active());
	}

	/** 還原了作業但讀不到進度檔：照樣說明被拒的原因，鎖等讀得到再解 */
	@Test
	void aRefusedStartUnlocksOnceTheProgressIsReadable() throws Exception {
		Path file = dir.resolve(UpgradeProgress.FILE);
		ReflectUtil.setFieldValue(coordinator, "client", new UpgradeClient() {
			@Override
			public UpgradeProgress call(String op, String jobId, String version, boolean health) throws IOException {
				Files.writeString(file, "{");
				UpgradeProgress answer = new UpgradeProgress();
				answer.refused = "release";
				return answer;
			}
		});

		assertEquals("upgradeStr.release", assertThrows(UpgradeCoordinator.Refused.class, this::start).messageKey);
		assertFalse(Files.exists(dir.resolve("web.json")));
		assertTrue(lock.active());
		coordinator.tick();
		assertTrue(lock.active());

		Files.delete(file);
		coordinator.tick();
		assertFalse(lock.active());
	}

	/** 用命令列升版時沒有 web.json，一樣要鎖 */
	@Test
	void aJobFromTheCommandLineLocksToo() throws Exception {
		UpgradeProgress other = new UpgradeProgress();
		other.jobId = "other";
		other.phase = Phase.executing;
		write(other);
		coordinator.tick();
		assertTrue(lock.active());

		finish(Result.success, null);
		coordinator.tick();
		assertFalse(lock.active());
	}

	/** 推進失敗不影響解鎖 */
	@Test
	void unlocksEvenIfTheLogCannotBeWritten() throws Exception {
		start();
		assertTrue(lock.active());
		finish(Result.success, null);
		database.down = true;
		coordinator.tick();
		assertFalse(saved().getBool("logged"));
		assertFalse(lock.active());
	}

	/** 讀不到就是不知道：維持原狀，剛啟動時沒有原狀，先鎖住 */
	@Test
	void unreadableProgressKeepsTheLockAsItWas() throws Exception {
		Files.writeString(dir.resolve(UpgradeProgress.FILE), "{");
		coordinator.tick();
		assertFalse(lock.active());

		restart();
		assertTrue(lock.active());
		coordinator.tick();
		assertTrue(lock.active());

		Files.delete(dir.resolve(UpgradeProgress.FILE));
		coordinator.tick();
		assertFalse(lock.active());
	}

	@Test
	void withoutTheUpgraderNothingIsLocked() throws Exception {
		Files.writeString(dir.resolve(UpgradeProgress.FILE), "{");
		coordinator.installed = false;
		for (Path folder : List.of(dir, dir.resolve("missing"))) {
			coordinator.upgradeDir = folder.toString();
			coordinator.init();
			assertFalse(lock.active(), folder.toString());
			coordinator.tick();
			assertFalse(lock.active(), folder.toString());
		}
	}
}
