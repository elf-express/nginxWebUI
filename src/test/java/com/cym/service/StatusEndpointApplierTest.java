package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.controller.adminPage.ConfController;
import com.cym.ext.ConfExt;
import com.cym.ext.ConfFile;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.model.Location;
import com.cym.model.OperateLog;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.CrowdSecCredentials;

import cn.hutool.core.util.ReflectUtil;

/** 監控端點的套用交易（E-485）：預檢、暫存區檢查、備份、只寫主檔、reload、驗證、失敗還原 */
class StatusEndpointApplierTest {
	static final String TOKEN = QpsMonitorConfTest.TOKEN;
	static final String WITHOUT = "http {\n    server {\n        listen 80;\n    }\n}";
	static final QpsMonitorConf.Endpoint ENDPOINT = new QpsMonitorConf.Endpoint(18081, TOKEN);
	static final String LISTEN = "        listen 80;\n";
	static final String BLOCK = QpsMonitorConf.render(18081, TOKEN, false);
	/** 與 ConfService 的輸出同形：監控區塊接在 http 區塊最後，首行與結尾的 } 帶 http 層縮排 */
	static final String WITH = "http {\n    server {\n" + LISTEN + "    }\n    " + BLOCK.substring(0, BLOCK.length() - 1) + "    }\n}";
	static final String SUB = "server {\n    listen 81;\n}";

	@TempDir
	Path tmp;

	final Map<String, String> store = new HashMap<>();
	final List<List<String>> commands = new ArrayList<>();
	final List<Boolean> lockHeld = new ArrayList<>();
	final Deque<Integer> testExits = new ArrayDeque<>();
	final Deque<Integer> reloadExits = new ArrayDeque<>();
	boolean moduleOk = true;
	int stageExit = 0;
	boolean running = true;
	boolean portFree = true;
	boolean probeOk = true;
	boolean probeThrows;
	int probeCalls;
	String stagedConf;

	InMemorySqlHelper sql;
	ConfController controller;
	StatusEndpointApplier applier;
	Path main;
	Path sub;
	String home;

	@BeforeEach
	void setUp() throws Exception {
		home = tmp.resolve("home").toString().replace('\\', '/') + "/";
		Files.createDirectories(tmp.resolve("home"));
		Path nginx = tmp.resolve("nginx");
		Files.createDirectories(nginx.resolve("conf.d"));
		main = nginx.resolve("nginx.conf");
		sub = nginx.resolve("conf.d").resolve("a.conf");
		Files.writeString(main, WITHOUT);
		Files.writeString(sub, SUB);

		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.PENDING);
		store.put(QpsMonitorConf.TOKEN_KEY, TOKEN);
		store.put(QpsMonitorConf.PORT_KEY, "18081");
		store.put("nginxPath", main.toString().replace('\\', '/'));
		store.put("nginxExe", "nginx");
		store.put("decompose", "false");

		SettingService settings = new SettingService() {
			@Override
			public void set(String key, String value) {
				store.put(key, value);
			}

			@Override
			public String get(String key) {
				return store.get(key);
			}

			@Override
			public void remove(String key) {
				store.remove(key);
			}
		};
		ConfService conf = new ConfService() {
			@Override
			public ConfExt buildConf(Boolean decompose, Boolean check, boolean qpsMonitor) {
				return ext(qpsMonitor ? WITH : WITHOUT);
			}
		};
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home;
		sql = new InMemorySqlHelper();
		OperateLogService logs = new OperateLogService();
		ReflectUtil.setFieldValue(logs, "sqlHelper", sql);
		controller = new ConfController();

		applier = new StatusEndpointApplier();
		applier.settingService = settings;
		applier.confService = conf;
		applier.homeConfig = homeConfig;
		applier.sqlHelper = sql;
		applier.operateLogService = logs;
		applier.confController = controller;
		applier.haAutoSyncService = new HaAutoSyncService() {
			@Override public void trigger() {
			}
		};
		applier.haAppliedConf = new HaAppliedConf() {
			@Override public Map<String, String> beforeReload() {
				return null;
			}
		};
		applier.nginxRunning = () -> running;
		applier.portFree = port -> portFree;
		applier.probe = (port, token) -> {
			probeCalls++;
			lockHeld.add(ConfWriteLock.isHeldByCurrentThread());
			if (probeThrows) {
				throw new IllegalStateException("probe exploded");
			}
			return probeOk
					? new DashboardStatusClient.Probe(new DashboardStatusClient.Counters(1, 1, 1), null)
					: new DashboardStatusClient.Probe(null, DashboardStatusClient.FETCH_FAILED);
		};
		applier.verifyWindowMs = 0L;
		applier.verifyIntervalMs = 1L;
		applier.runner = (cmd, timeoutMs) -> {
			commands.add(List.copyOf(cmd));
			lockHeld.add(ConfWriteLock.isHeldByCurrentThread());
			return switch (kind(cmd)) {
			case "version" -> new CommandRunner.Result(0, moduleOk
					? "configure arguments: --with-http_ssl_module --with-http_stub_status_module"
					: "configure arguments: --with-http_ssl_module");
			case "stageTest" -> {
				stagedConf = Files.readString(Path.of(cmd.get(cmd.indexOf("-c") + 1)));
				yield new CommandRunner.Result(stageExit, "");
			}
			case "test" -> new CommandRunner.Result(testExits.isEmpty() ? 0 : testExits.removeFirst(), "");
			case "reload" -> new CommandRunner.Result(reloadExits.isEmpty() ? 0 : reloadExits.removeFirst(), "");
			default -> throw new IllegalStateException("unexpected command " + cmd);
			};
		};
	}

	static ConfExt ext(String content) {
		ConfExt ext = new ConfExt();
		ext.setConf(content);
		ConfFile file = new ConfFile();
		file.setName("a.conf");
		file.setConf(SUB);
		List<ConfFile> files = new ArrayList<>();
		files.add(file);
		ext.setFileList(files);
		return ext;
	}

	static String kind(List<String> cmd) {
		if (cmd.contains("-V")) {
			return "version";
		}
		if (cmd.contains("-s")) {
			return "reload";
		}
		if (cmd.contains("-t")) {
			return cmd.get(cmd.indexOf("-c") + 1).contains(StatusEndpointApplier.STAGE_DIR) ? "stageTest" : "test";
		}
		return "other";
	}

	List<String> kinds() {
		return commands.stream().map(StatusEndpointApplierTest::kind).toList();
	}

	String state() {
		return store.get(QpsMonitorConf.STATE_KEY);
	}

	List<Path> backups() throws Exception {
		Path dir = Path.of(home, StatusEndpointApplier.BACKUP_DIR);
		if (!Files.isDirectory(dir)) {
			return List.of();
		}
		try (java.util.stream.Stream<Path> list = Files.list(dir)) {
			return list.toList();
		}
	}

	Path stageDir() {
		return Path.of(home, StatusEndpointApplier.STAGE_DIR);
	}

	@Test
	void appliesWhenPendingAndEverythingChecksOut() throws Exception {
		applier.checkPending();

		assertEquals(QpsMonitorConf.APPLIED, state());
		assertEquals(WITH, Files.readString(main));
		assertEquals(SUB, Files.readString(sub));
		assertEquals(List.of("version", "stageTest", "test", "reload"), kinds());
		assertTrue(lockHeld.stream().allMatch(Boolean::booleanValue), lockHeld.toString());
		assertEquals(WITH, stagedConf);
		assertFalse(Files.exists(stageDir()), "staging directory must be removed after use");
		assertFalse(Files.exists(main.resolveSibling("nginx.conf.nwu-qps.tmp")));

		List<Path> backups = backups();
		assertEquals(1, backups.size());
		assertEquals(WITHOUT, Files.readString(backups.get(0).resolve("nginx.conf")));

		List<Bak> baks = sql.findAll(Bak.class);
		assertEquals(1, baks.size());
		assertEquals(WITH, baks.get(0).getContent());
		List<BakSub> subs = sql.findAll(BakSub.class);
		assertEquals(1, subs.size());
		assertEquals(baks.get(0).getId(), subs.get(0).getBakId());
		assertEquals("a.conf", subs.get(0).getName());
		List<OperateLog> logs = sql.findAll(OperateLog.class);
		assertEquals(1, logs.size());
		assertEquals(StatusEndpointApplier.OPERATOR, logs.get(0).getAdminName());
		assertEquals(WITHOUT, logs.get(0).getBeforeConf());
		assertEquals(WITH, logs.get(0).getAfterConf());
		assertNull(applier.pendingReason());
	}

	@Test
	void commandsAreArgumentListsWithConfigAndPrefix() throws Exception {
		String prefix = Files.createDirectory(tmp.resolve("prefix")).toString().replace('\\', '/');
		store.put("nginxDir", prefix);

		applier.checkPending();

		assertEquals(QpsMonitorConf.APPLIED, state());
		String stageMain = home + StatusEndpointApplier.STAGE_DIR + "/nginx.conf";
		String live = store.get("nginxPath");
		assertEquals(List.of("nginx", "-V"), commands.get(0));
		assertEquals(List.of("nginx", "-t", "-c", stageMain, "-p", prefix), commands.get(1));
		assertEquals(List.of("nginx", "-t", "-c", live, "-p", prefix), commands.get(2));
		assertEquals(List.of("nginx", "-s", "reload", "-c", live, "-p", prefix), commands.get(3));
	}

	@Test
	void crlfOnDiskStillMatches() throws Exception {
		Files.writeString(main, WITHOUT.replace("\n", "\r\n"));

		applier.checkPending();

		assertEquals(QpsMonitorConf.APPLIED, state());
	}

	@Test
	void stagingFailureLeavesDiskUntouched() throws Exception {
		stageExit = 1;
		byte[] before = Files.readAllBytes(main);

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.STAGING_TEST_FAILED), state());
		assertArrayEquals(before, Files.readAllBytes(main));
		assertEquals(List.of("version", "stageTest"), kinds());
		assertTrue(backups().isEmpty());
		assertTrue(sql.findAll(Bak.class).isEmpty());
		assertFalse(Files.exists(stageDir()), "staging directory must be removed after use");
	}

	@Test
	void liveTestFailureRestores() throws Exception {
		testExits.add(1);

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.TEST_FAILED), state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version", "stageTest", "test", "test", "reload"), kinds());
		assertTrue(sql.findAll(Bak.class).isEmpty());
	}

	@Test
	void verifyFailureRestores() throws Exception {
		probeOk = false;

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.VERIFY_FAILED), state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version", "stageTest", "test", "reload", "test", "reload"), kinds());
		assertTrue(sql.findAll(OperateLog.class).isEmpty());
	}

	@Test
	void probeExceptionIsVerifyFailureAndNeverStaysApplying() throws Exception {
		probeThrows = true;

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.VERIFY_FAILED), state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(1, backups().size(), "backup must be kept");
	}

	@Test
	void restoreReloadFailureIsRestoreFailed() throws Exception {
		probeOk = false;
		reloadExits.add(0);
		reloadExits.add(1);

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.RESTORE_FAILED), state());
		assertEquals(WITHOUT, Files.readString(main));
		List<Path> backups = backups();
		assertEquals(1, backups.size(), "backup must be kept for manual restore");
		assertEquals(WITHOUT, Files.readString(backups.get(0).resolve("nginx.conf")));
	}

	@Test
	void writeFailureKeepsOriginalAndIsNotRestoreFailed() throws Exception {
		// 暫存檔路徑被非空目錄佔住，寫入必定失敗
		Path blocker = main.resolveSibling("nginx.conf.nwu-qps.tmp");
		Files.createDirectories(blocker);
		Files.writeString(blocker.resolve("keep"), "x");

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.WRITE_FAILED), state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version", "stageTest"), kinds());
	}

	@Test
	void diskMismatchKeepsPending() throws Exception {
		Files.writeString(main, WITHOUT + "\n# edited by hand\n");

		applier.checkPending();

		assertEquals(QpsMonitorConf.PENDING, state());
		assertEquals(QpsMonitorConf.PENDING_CHANGES, applier.pendingReason());
		assertTrue(commands.isEmpty(), commands.toString());
	}

	@Test
	void diskMismatchSkipsModuleAndPortChecks() throws Exception {
		Files.writeString(main, WITHOUT + "\n# edited by hand\n");
		moduleOk = false;
		int[] portChecks = { 0 };
		applier.portFree = port -> {
			portChecks[0]++;
			return false;
		};

		applier.checkPending();

		assertEquals(QpsMonitorConf.PENDING, state());
		assertEquals(QpsMonitorConf.PENDING_CHANGES, applier.pendingReason());
		assertFalse(commands.stream().anyMatch(cmd -> cmd.contains("-V")), commands.toString());
		assertEquals(0, portChecks[0]);
		assertEquals(0, probeCalls);
	}

	@Test
	void confdMismatchKeepsPending() throws Exception {
		Files.delete(sub);

		applier.checkPending();

		assertEquals(QpsMonitorConf.PENDING, state());
		assertEquals(QpsMonitorConf.PENDING_CHANGES, applier.pendingReason());
	}

	@Test
	void prechecksKeepPendingWithReason() throws Exception {
		running = false;
		applier.checkPending();
		assertEquals(QpsMonitorConf.NGINX_NOT_RUNNING, applier.pendingReason());
		assertTrue(commands.isEmpty());

		running = true;
		moduleOk = false;
		applier.checkPending();
		assertEquals(QpsMonitorConf.MODULE_MISSING, applier.pendingReason());

		moduleOk = true;
		portFree = false;
		applier.checkPending();
		assertEquals(QpsMonitorConf.PORT_IN_USE, applier.pendingReason());

		portFree = true;
		store.put("nginxPath", tmp.resolve("missing.conf").toString().replace('\\', '/'));
		applier.checkPending();
		assertEquals(QpsMonitorConf.NGINX_NOT_RUNNING, applier.pendingReason());

		assertEquals(QpsMonitorConf.PENDING, state());
		assertFalse(kinds().contains("stageTest"));
	}

	@Test
	void runningCheckErrorCountsAsNotRunning() {
		applier.nginxRunning = () -> {
			throw new IllegalStateException("ps failed");
		};

		applier.checkPending();

		assertEquals(QpsMonitorConf.PENDING, state());
		assertEquals(QpsMonitorConf.NGINX_NOT_RUNNING, applier.pendingReason());
		assertTrue(commands.isEmpty());
	}

	@Test
	void invalidTokenFails() {
		store.put(QpsMonitorConf.TOKEN_KEY, "bad");

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.INVALID_SETTINGS), state());
		assertTrue(commands.isEmpty());
	}

	@Test
	void rerunIsIdempotent() throws Exception {
		applier.checkPending();
		int after = commands.size();

		applier.checkPending();
		applier.retry();

		assertEquals(after, commands.size());
		assertEquals(QpsMonitorConf.APPLIED, state());
		assertEquals(1, sql.findAll(Bak.class).size());
	}

	@Test
	void failedIsNotRetriedAutomaticallyButRetryWorks() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.failed(StatusEndpointApplier.VERIFY_FAILED));

		applier.checkPending();
		assertTrue(commands.isEmpty());
		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.VERIFY_FAILED), state());

		applier.retry();
		assertEquals(QpsMonitorConf.APPLIED, state());
		assertEquals(WITH, Files.readString(main));
	}

	@Test
	void interruptedApplyWithLiveBlockRecoversWithoutWriting() throws Exception {
		Files.writeString(main, WITH);
		byte[] before = Files.readAllBytes(main);

		applier.checkPending();

		assertEquals(QpsMonitorConf.APPLIED, state());
		assertNull(applier.pendingReason());
		assertEquals(1, probeCalls);
		assertTrue(lockHeld.stream().allMatch(Boolean::booleanValue), lockHeld.toString());
		assertTrue(commands.isEmpty(), commands.toString());
		assertArrayEquals(before, Files.readAllBytes(main));
		assertTrue(backups().isEmpty());
		assertTrue(sql.findAll(Bak.class).isEmpty());
	}

	@Test
	void interruptedApplyWithDeadEndpointStaysPending() throws Exception {
		Files.writeString(main, WITH);
		probeOk = false;

		applier.checkPending();

		assertEquals(QpsMonitorConf.PENDING, state());
		assertEquals(QpsMonitorConf.PENDING_CHANGES, applier.pendingReason());
		assertEquals(1, probeCalls);
		assertTrue(commands.isEmpty(), commands.toString());
		assertEquals(WITH, Files.readString(main));
	}

	@Test
	void backupIncludesEveryConfdFile() throws Exception {
		Files.writeString(sub.resolveSibling("extra.conf"), "# not generated\n");

		applier.checkPending();

		assertEquals(QpsMonitorConf.APPLIED, state());
		List<Path> backups = backups();
		assertEquals(1, backups.size());
		Path confd = backups.get(0).resolve("conf.d");
		assertEquals(SUB, Files.readString(confd.resolve("a.conf")));
		assertEquals("# not generated\n", Files.readString(confd.resolve("extra.conf")));
		assertEquals(WITHOUT, Files.readString(backups.get(0).resolve("nginx.conf")));
	}

	@Test
	void writeAtomicallyKeepsPosixPermissions() throws Exception {
		assumeTrue(FileSystems.getDefault().supportedFileAttributeViews().contains("posix"));
		Files.setPosixFilePermissions(main, PosixFilePermissions.fromString("rw-r-----"));

		StatusEndpointApplier.writeAtomically(main, WITH.getBytes(StandardCharsets.UTF_8));

		assertEquals("rw-r-----", PosixFilePermissions.toString(Files.getPosixFilePermissions(main)));
		assertEquals(WITH, Files.readString(main));
		assertFalse(Files.exists(main.resolveSibling("nginx.conf.nwu-qps.tmp")));
	}

	@Test
	void writeAtomicallyWorksWithoutPosixAttributes() throws Exception {
		StatusEndpointApplier.writeAtomically(main, WITH.getBytes(StandardCharsets.UTF_8));

		assertEquals(WITH, Files.readString(main));
		assertFalse(Files.exists(main.resolveSibling("nginx.conf.nwu-qps.tmp")));
	}

	@Test
	void writeAtomicallyKeepsSymlink() throws Exception {
		Path real = tmp.resolve("real.conf");
		Files.writeString(real, WITHOUT);
		Path link = tmp.resolve("link.conf");
		try {
			Files.createSymbolicLink(link, real);
		} catch (IOException | UnsupportedOperationException e) {
			assumeTrue(false, "symbolic links are not available here");
		}

		StatusEndpointApplier.writeAtomically(link, WITH.getBytes(StandardCharsets.UTF_8));

		assertTrue(Files.isSymbolicLink(link));
		assertEquals(WITH, Files.readString(real));
	}

	static final String USER = WITHOUT + "\n# replaced by user\n";

	static void write(Path file, String content) {
		try {
			Files.writeString(file, content);
		} catch (IOException e) {
			throw new java.io.UncheckedIOException(e);
		}
	}

	/** 執行指定種類的指令前先跑 action，模擬使用者在那個時間點替換主檔 */
	void beforeCommand(String kind, Runnable action) {
		CommandRunner base = applier.runner;
		applier.runner = (cmd, timeoutMs) -> {
			if (kind.equals(kind(cmd))) {
				action.run();
			}
			return base.run(cmd, timeoutMs);
		};
	}

	void assertUserFileKept(int backupCount) throws Exception {
		assertEquals(USER, Files.readString(main));
		List<Path> backups = backups();
		assertEquals(backupCount, backups.size(), "backup must be kept");
		assertFalse(Files.exists(stageDir()), "staging directory must be removed after use");
		assertFalse(Files.exists(main.resolveSibling("nginx.conf.nwu-qps.tmp")));
	}

	@Test
	void replaceBeforeBackupIsNotOverwritten() throws Exception {
		beforeCommand("stageTest", () -> write(main, USER));

		applier.checkPending();

		assertEquals(QpsMonitorConf.PENDING, state());
		assertEquals(QpsMonitorConf.PENDING_CHANGES, applier.pendingReason());
		assertEquals(List.of("version", "stageTest"), kinds());
		assertUserFileKept(1);
		assertTrue(sql.findAll(Bak.class).isEmpty());
	}

	@Test
	void replaceAfterBackupIsNotOverwritten() throws Exception {
		applier.beforeWrite = () -> write(main, USER);

		applier.checkPending();

		assertEquals(QpsMonitorConf.PENDING, state());
		assertEquals(QpsMonitorConf.PENDING_CHANGES, applier.pendingReason());
		assertEquals(List.of("version", "stageTest"), kinds());
		assertUserFileKept(1);
		assertEquals(WITHOUT, Files.readString(backups().get(0).resolve("nginx.conf")));
		assertTrue(sql.findAll(OperateLog.class).isEmpty());
	}

	/** 主檔目錄下以 TMP_SUFFIX 結尾的檔案 */
	List<Path> leftoverTemps() throws Exception {
		try (java.util.stream.Stream<Path> list = Files.list(main.getParent())) {
			return list.filter(p -> p.getFileName().toString().endsWith(StatusEndpointApplier.TMP_SUFFIX)).toList();
		}
	}

	@Test
	void mainIsComparedAfterTempFileIsWrittenAndSynced() throws Exception {
		List<String> steps = new ArrayList<>();
		Path temp = main.resolveSibling("nginx.conf" + StatusEndpointApplier.TMP_SUFFIX);
		applier.syncer = channel -> steps.add("sync");
		applier.beforeWrite = () -> {
			try {
				steps.add("compare:" + (Files.exists(temp) ? Files.readString(temp) : "no temp file"));
			} catch (IOException e) {
				throw new java.io.UncheckedIOException(e);
			}
		};

		applier.checkPending();

		assertEquals(QpsMonitorConf.APPLIED, state());
		assertEquals(List.of("sync", "compare:" + WITH), steps);
		assertEquals(WITH, Files.readString(main));
		assertTrue(leftoverTemps().isEmpty(), leftoverTemps().toString());
	}

	@Test
	void replaceAfterTempFileIsWrittenLeavesNoTempFile() throws Exception {
		Path temp = main.resolveSibling("nginx.conf" + StatusEndpointApplier.TMP_SUFFIX);
		boolean[] tempExisted = { false };
		applier.beforeWrite = () -> {
			tempExisted[0] = Files.exists(temp);
			write(main, USER);
		};

		applier.checkPending();

		assertTrue(tempExisted[0], "temp file must be written before the comparison");
		assertEquals(QpsMonitorConf.PENDING, state());
		assertEquals(QpsMonitorConf.PENDING_CHANGES, applier.pendingReason());
		assertEquals(List.of("version", "stageTest"), kinds());
		assertUserFileKept(1);
		assertTrue(leftoverTemps().isEmpty(), leftoverTemps().toString());
		assertTrue(sql.findAll(OperateLog.class).isEmpty());
	}

	@Test
	void replaceAfterRestoreTempFileIsWrittenIsNotOverwritten() throws Exception {
		testExits.add(1);
		Path temp = main.resolveSibling("nginx.conf" + StatusEndpointApplier.TMP_SUFFIX);
		List<String> steps = new ArrayList<>();
		applier.syncer = channel -> steps.add("sync");
		applier.beforeRestore = () -> {
			try {
				steps.add("compare:" + (Files.exists(temp) ? Files.readString(temp) : "no temp file"));
			} catch (IOException e) {
				throw new java.io.UncheckedIOException(e);
			}
			write(main, USER);
		};

		applier.checkPending();

		assertEquals(List.of("sync", "sync", "compare:" + WITHOUT), steps);
		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.TEST_FAILED), state());
		assertEquals(List.of("version", "stageTest", "test"), kinds());
		assertUserFileKept(1);
		assertTrue(leftoverTemps().isEmpty(), leftoverTemps().toString());
		assertEquals(WITHOUT, Files.readString(backups().get(0).resolve("nginx.conf")));
		assertTrue(sql.findAll(Bak.class).isEmpty());
	}

	@Test
	void tempWriteFailureWithMainEqualToCandidateIsNotRestored() throws Exception {
		applier.syncer = channel -> {
			write(main, WITH);
			throw new IllegalStateException("temp write failed");
		};

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.WRITE_FAILED), state());
		assertEquals(WITH, Files.readString(main));
		assertEquals(List.of("version", "stageTest"), kinds());
		assertTrue(leftoverTemps().isEmpty(), leftoverTemps().toString());
	}

	@Test
	void tempWriteFailureLeavesNoTempFile() throws Exception {
		applier.syncer = channel -> {
			throw new java.io.UncheckedIOException(new IOException("disk full"));
		};

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.WRITE_FAILED), state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version", "stageTest"), kinds());
		assertTrue(leftoverTemps().isEmpty(), leftoverTemps().toString());
	}

	@Test
	void renameFailureLeavesNoTempFile() throws Exception {
		Path temp = main.resolveSibling("nginx.conf" + StatusEndpointApplier.TMP_SUFFIX);
		java.nio.channels.FileChannel[] held = { null };
		// 比對仍相符，但搬移覆蓋主檔必定失敗：Windows 以不共用刪除權限開著主檔；其他系統把暫存檔換成空目錄
		applier.beforeWrite = () -> {
			try {
				if (System.getProperty("os.name", "").startsWith("Windows")) {
					held[0] = java.nio.channels.FileChannel.open(main, java.nio.file.StandardOpenOption.READ,
							com.sun.nio.file.ExtendedOpenOption.NOSHARE_DELETE);
				} else {
					Files.delete(temp);
					Files.createDirectory(temp);
				}
			} catch (IOException e) {
				throw new java.io.UncheckedIOException(e);
			}
		};

		try {
			applier.checkPending();
		} finally {
			if (held[0] != null) {
				held[0].close();
			}
		}

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.WRITE_FAILED), state());
		assertTrue(Files.isRegularFile(main));
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version", "stageTest"), kinds());
		assertTrue(leftoverTemps().isEmpty(), leftoverTemps().toString());
	}

	@Test
	void invalidSettingsIsLoggedWithoutToken() {
		store.put(QpsMonitorConf.PORT_KEY, "80");
		ch.qos.logback.classic.Logger logger = (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory
				.getLogger(StatusEndpointApplier.class);
		ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent> appender = new ch.qos.logback.core.read.ListAppender<>();
		appender.start();
		logger.addAppender(appender);
		try {
			applier.checkPending();
		} finally {
			logger.detachAppender(appender);
		}

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.INVALID_SETTINGS), state());
		List<String> warnings = appender.list.stream().filter(e -> e.getLevel() == ch.qos.logback.classic.Level.WARN)
				.map(ch.qos.logback.classic.spi.ILoggingEvent::getFormattedMessage).toList();
		assertEquals(1, warnings.size(), warnings.toString());
		assertTrue(warnings.get(0).contains(StatusEndpointApplier.INVALID_SETTINGS), warnings.get(0));
		assertFalse(warnings.get(0).contains(TOKEN), warnings.get(0));
	}

	@Test
	void replaceDuringRemovalIsNotOverwritten() throws Exception {
		Files.writeString(main, WITH);
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.DISABLED);
		applier.beforeWrite = () -> write(main, USER);

		ConfWriteLock.lock();
		try {
			applier.transition(false);
		} finally {
			ConfWriteLock.unlock();
		}

		assertEquals(QpsMonitorConf.DISABLED, state());
		assertEquals(List.of("stageTest"), kinds());
		assertUserFileKept(1);
	}

	@Test
	void replaceDuringFailedTestIsNotRestoredOver() throws Exception {
		testExits.add(1);
		beforeCommand("test", () -> write(main, USER));

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.TEST_FAILED), state());
		assertEquals(List.of("version", "stageTest", "test"), kinds());
		assertUserFileKept(1);
		assertEquals(WITHOUT, Files.readString(backups().get(0).resolve("nginx.conf")));
	}

	@Test
	void replaceDuringFailedReloadIsNotRestoredOver() throws Exception {
		reloadExits.add(1);
		beforeCommand("reload", () -> write(main, USER));

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.RELOAD_FAILED), state());
		assertEquals(List.of("version", "stageTest", "test", "reload"), kinds());
		assertUserFileKept(1);
	}

	@Test
	void replaceDuringFailedVerifyIsNotRestoredOver() throws Exception {
		probeOk = false;
		java.util.function.BiFunction<Integer, String, DashboardStatusClient.Probe> base = applier.probe;
		applier.probe = (port, token) -> {
			write(main, USER);
			return base.apply(port, token);
		};

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.VERIFY_FAILED), state());
		assertEquals(List.of("version", "stageTest", "test", "reload"), kinds());
		assertUserFileKept(1);
	}

	@Test
	void restoreLeavesConfdAlone() throws Exception {
		testExits.add(1);
		beforeCommand("test", () -> write(sub, "# edited during the transaction\n"));

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.TEST_FAILED), state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals("# edited during the transaction\n", Files.readString(sub));
		assertEquals(SUB, Files.readString(backups().get(0).resolve("conf.d").resolve("a.conf")));
	}

	@Test
	void reloadFailureRestores() throws Exception {
		reloadExits.add(1);

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.RELOAD_FAILED), state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version", "stageTest", "test", "reload", "test", "reload"), kinds());
		assertEquals(1, backups().size());
		assertTrue(sql.findAll(Bak.class).isEmpty());
	}

	@Test
	void unexpectedErrorBeforeMainWriteKeepsFileAndSkipsRestore() throws Exception {
		applier.beforeWrite = () -> {
			throw new IllegalStateException("boom");
		};

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.UNEXPECTED_ERROR), state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version", "stageTest"), kinds());
		assertEquals(1, backups().size());
	}

	@Test
	void unexpectedErrorBeforeWriteNeverStaysApplying() throws Exception {
		int[] calls = { 0 };
		applier.confService = new ConfService() {
			@Override
			public ConfExt buildConf(Boolean decompose, Boolean check, boolean qpsMonitor) {
				// 預檢會呼叫兩次，第三次（交易內）丟出例外
				if (++calls[0] > 2) {
					throw new IllegalStateException("build exploded");
				}
				return ext(qpsMonitor ? WITH : WITHOUT);
			}
		};

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.UNEXPECTED_ERROR), state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version"), kinds());
		assertTrue(backups().isEmpty());
	}

	@Test
	void backupFailureLeavesDiskUntouched() throws Exception {
		// 備份根目錄的位置被一般檔案佔住，建立備份目錄必定失敗
		Files.writeString(Path.of(home, StatusEndpointApplier.BACKUP_DIR), "x");
		byte[] before = Files.readAllBytes(main);

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.BACKUP_FAILED), state());
		assertArrayEquals(before, Files.readAllBytes(main));
		assertEquals(List.of("version", "stageTest"), kinds());
		assertFalse(Files.exists(stageDir()), "staging directory must be removed after use");
		assertTrue(sql.findAll(Bak.class).isEmpty());
	}

	@Test
	void canBindReportsPortInUse() throws Exception {
		try (java.net.ServerSocket taken = new java.net.ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))) {
			assertFalse(StatusEndpointApplier.canBind(taken.getLocalPort()));
		}
	}

	@Test
	void disableRemovesBlock() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		Files.writeString(main, WITH);

		applier.disable();

		assertEquals(QpsMonitorConf.DISABLED, state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("stageTest", "test", "reload"), kinds());
		assertFalse(lockHeld.isEmpty());
		assertTrue(lockHeld.stream().allMatch(Boolean::booleanValue), lockHeld.toString());
		assertEquals(WITHOUT, sql.findAll(Bak.class).get(0).getContent());
		assertEquals(WITH, sql.findAll(OperateLog.class).get(0).getBeforeConf());
	}

	@Test
	void disableWithoutBlockOnDiskOnlySetsState() {
		applier.disable();
		assertEquals(QpsMonitorConf.DISABLED, state());

		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.failed(StatusEndpointApplier.VERIFY_FAILED));
		applier.disable();
		assertEquals(QpsMonitorConf.DISABLED, state());

		applier.disable();
		assertEquals(QpsMonitorConf.DISABLED, state());
		assertTrue(commands.isEmpty());
	}

	@Test
	void disableWithDiskMismatchLeavesFileAlone() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		Files.writeString(main, WITHOUT);

		applier.disable();

		assertEquals(QpsMonitorConf.DISABLED, state());
		assertEquals(WITHOUT, Files.readString(main));
		assertTrue(commands.isEmpty());
	}

	@Test
	void disableTestFailureRestoresBlock() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		Files.writeString(main, WITH);
		testExits.add(1);

		applier.disable();

		assertEquals(QpsMonitorConf.DISABLED, state());
		assertEquals(WITH, Files.readString(main));
		assertEquals(List.of("stageTest", "test", "test", "reload"), kinds());
		assertTrue(sql.findAll(Bak.class).isEmpty());
	}

	@Test
	void disableRestoreFailureIsRestoreFailed() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		Files.writeString(main, WITH);
		testExits.add(1);
		testExits.add(1);

		applier.disable();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.RESTORE_FAILED), state());
	}

	/** 以真正的 ConfService 產生設定；env 放 CrowdSec 環境變數，settings 是 ConfService 讀到的設定 */
	ConfService realConfService(Map<String, String> env, Map<String, String> settings) throws Exception {
		Path dir = Files.createDirectories(tmp.resolve("real"));
		Path marker = dir.resolve("nwu_crowdsec.lua");
		Files.writeString(marker, "-- marker");
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = Files.createDirectories(dir.resolve("home")).toString().replace('\\', '/') + "/";
		InMemorySqlHelper db = new InMemorySqlHelper();
		SettingService settingService = new SettingService() {
			@Override
			public String get(String key) {
				return settings.get(key);
			}
		};
		NginxService nginxService = new NginxService() {
			@Override
			public boolean hasModule(String keyword) {
				return Set.of("ndk_http_module", "ngx_http_lua_module").contains(keyword);
			}

			@Override
			public List<String> getEnabledModulePaths() {
				return List.of();
			}
		};
		CrowdSecNginxConf crowdsec = new CrowdSecNginxConf();
		ReflectUtil.setFieldValue(crowdsec, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(crowdsec, "settingService", settingService);
		ReflectUtil.setFieldValue(crowdsec, "nginxService", nginxService);
		ReflectUtil.setFieldValue(crowdsec, "credentials", new CrowdSecCredentials(env::get, dir.resolve("no-secrets")));
		ReflectUtil.setFieldValue(crowdsec, "markerPath", marker.toString());

		Server server = new Server();
		server.setProxyType(0);
		server.setListen("80");
		server.setServerName("example.test");
		server.setEnable(true);
		server.setIpv6(0);
		server.setSsl(0);
		server.setDef(0);
		server.setProxyProtocol(0);
		db.insertOrUpdate(server);
		List<Server> servers = List.of(server);

		ConfService real = new ConfService();
		ReflectUtil.setFieldValue(real, "sqlHelper", db);
		UpstreamService upstreams = new UpstreamService();
		ReflectUtil.setFieldValue(upstreams, "sqlHelper", db);
		ReflectUtil.setFieldValue(real, "upstreamService", upstreams);
		ReflectUtil.setFieldValue(real, "settingService", settingService);
		ReflectUtil.setFieldValue(real, "nginxService", nginxService);
		ReflectUtil.setFieldValue(real, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(real, "crowdSecNginxConf", crowdsec);
		ReflectUtil.setFieldValue(real, "serverService", new ServerService() {
			@Override
			public List<Server> getListByProxyType(String[] types) {
				return servers.stream().filter(s -> List.of(types).contains(String.valueOf(s.getProxyType()))).toList();
			}

			@Override
			public List<Location> getLocationByServerId(String serverId) {
				return List.of();
			}
		});
		ReflectUtil.setFieldValue(real, "paramService", new ParamService() {
			@Override
			public List<Param> getListByTypeId(String id, String type) {
				return List.of();
			}
		});
		TemplateService templates = new TemplateService();
		ReflectUtil.setFieldValue(templates, "sqlHelper", db);
		ReflectUtil.setFieldValue(real, "templateService", templates);
		DenyAllowService denyAllow = new DenyAllowService();
		ReflectUtil.setFieldValue(denyAllow, "sqlHelper", db);
		ReflectUtil.setFieldValue(real, "denyAllowService", denyAllow);
		return real;
	}

	static void crowdSecOn(Map<String, String> env) {
		env.put("CROWDSEC_BOUNCER_KEY", "s3cr3t-bouncer-key-123456");
		env.put("CROWDSEC_LAPI_URL", "http://crowdsec:8080/");
	}

	@Test
	void realBuildsDifferOnlyByMonitorBlock() throws Exception {
		Map<String, String> env = new HashMap<>();
		Map<String, String> settings = new HashMap<>();
		settings.put(QpsMonitorConf.TOKEN_KEY, TOKEN);
		settings.put(QpsMonitorConf.PORT_KEY, "18081");
		ConfService real = realConfService(env, settings);

		for (boolean crowdSec : new boolean[] { false, true }) {
			env.clear();
			if (crowdSec) {
				crowdSecOn(env);
			}
			for (boolean decompose : new boolean[] { false, true }) {
				ConfExt with = real.buildConf(decompose, false, true);
				ConfExt without = real.buildConf(decompose, false, false);
				String label = "crowdSec " + crowdSec + ", decompose " + decompose;
				assertEquals(crowdSec, with.getConf().contains("include conf.d/crowdsec_http.conf;"), label);
				assertTrue(StatusEndpointApplier.onlyMonitorBlockDiffers(with, without, ENDPOINT), label);
				assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(without, with, ENDPOINT), label);
				assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(with, with, ENDPOINT), label);
				assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(with, without, new QpsMonitorConf.Endpoint(18082, TOKEN)),
						label);
			}
		}
	}

	@Test
	void crowdSecReadyInOnlyOneBuildIsNotOnlyMonitorBlock() throws Exception {
		Map<String, String> env = new HashMap<>();
		Map<String, String> settings = new HashMap<>();
		settings.put(QpsMonitorConf.TOKEN_KEY, TOKEN);
		settings.put(QpsMonitorConf.PORT_KEY, "18081");
		ConfService real = realConfService(env, settings);

		crowdSecOn(env);
		ConfExt withCrowdSec = real.buildConf(false, false, true);
		ConfExt withoutBlockWithCrowdSec = real.buildConf(false, false, false);
		env.clear();
		ConfExt withNoCrowdSec = real.buildConf(false, false, true);
		ConfExt withoutBlockNoCrowdSec = real.buildConf(false, false, false);

		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(withNoCrowdSec, withoutBlockWithCrowdSec, ENDPOINT));
		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(withCrowdSec, withoutBlockNoCrowdSec, ENDPOINT));
	}

	@Test
	void onlyMonitorBlockDiffersIsStrict() {
		assertTrue(StatusEndpointApplier.onlyMonitorBlockDiffers(ext(WITH), ext(WITHOUT), ENDPOINT));
		assertTrue(StatusEndpointApplier.onlyMonitorBlockDiffers(ext(WITH.replace("\n", "\r\n")), ext(WITHOUT), ENDPOINT));
		// 主檔另有差異
		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(ext(WITH.replace(LISTEN, "")), ext(WITHOUT), ENDPOINT));
		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(ext(WITH), ext(WITHOUT.replace(LISTEN, "")), ENDPOINT));
		// 區塊前後多出空行、區塊縮排不同、區塊重複
		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(ext(WITH.replace("    }\n    server {\n        listen 127", "    }\n\n    server {\n        listen 127")),
				ext(WITHOUT), ENDPOINT));
		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(ext(WITH.replace("    }\n}", "\n    }\n}")), ext(WITHOUT), ENDPOINT));
		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(ext(WITH.replace("    server {\n        listen 127", "  server {\n        listen 127")),
				ext(WITHOUT), ENDPOINT));
		String twice = WITH.substring(0, WITH.length() - 1) + "    " + BLOCK.substring(0, BLOCK.length() - 1) + "    }\n}";
		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(ext(twice), ext(WITH), ENDPOINT));
		// 區塊內容不是 QpsMonitorConf.render 的結果
		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(ext(WITH.replace("return 404;", "return 403;")), ext(WITHOUT), ENDPOINT));
		// 分檔不同
		ConfExt otherSub = ext(WITH);
		otherSub.getFileList().get(0).setConf("server {\n    listen 82;\n}");
		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(otherSub, ext(WITHOUT), ENDPOINT));
		ConfExt renamed = ext(WITH);
		renamed.getFileList().get(0).setName("b.conf");
		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(renamed, ext(WITHOUT), ENDPOINT));
		ConfExt extra = ext(WITH);
		ConfFile more = new ConfFile();
		more.setName("crowdsec_http.conf");
		more.setConf("# crowdsec");
		extra.getFileList().add(more);
		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(extra, ext(WITHOUT), ENDPOINT));
		assertFalse(StatusEndpointApplier.onlyMonitorBlockDiffers(ext(WITH), extra, ENDPOINT));
	}

	@Test
	void compareBuildsClassifiesMismatch() {
		StatusEndpointApplier.Mismatch same = StatusEndpointApplier.compareBuilds(ext(WITH), ext(WITHOUT), ENDPOINT);
		assertEquals(StatusEndpointApplier.MismatchKind.NONE, same.kind());

		assertEquals(StatusEndpointApplier.MismatchKind.INCOMPLETE,
				StatusEndpointApplier.compareBuilds(null, ext(WITHOUT), ENDPOINT).kind());

		ConfExt otherSub = ext(WITH);
		otherSub.getFileList().get(0).setConf("server {\n    listen 82;\n}");
		StatusEndpointApplier.Mismatch changed = StatusEndpointApplier.compareBuilds(otherSub, ext(WITHOUT), ENDPOINT);
		assertEquals(StatusEndpointApplier.MismatchKind.FILES, changed.kind());
		assertTrue(changed.detail().contains("content differs: [a.conf]"), changed.detail());
		assertFalse(changed.detail().contains("listen"), changed.detail());

		ConfExt renamed = ext(WITH);
		renamed.getFileList().get(0).setName("b.conf");
		StatusEndpointApplier.Mismatch names = StatusEndpointApplier.compareBuilds(renamed, ext(WITHOUT), ENDPOINT);
		assertEquals(StatusEndpointApplier.MismatchKind.FILES, names.kind());
		assertTrue(names.detail().contains("only with block: [b.conf]"), names.detail());
		assertTrue(names.detail().contains("only without block: [a.conf]"), names.detail());

		ConfExt extra = ext(WITH);
		ConfFile more = new ConfFile();
		more.setName("crowdsec_http.conf");
		more.setConf("# crowdsec");
		extra.getFileList().add(more);
		StatusEndpointApplier.Mismatch missing = StatusEndpointApplier.compareBuilds(ext(WITH), extra, ENDPOINT);
		assertEquals(StatusEndpointApplier.MismatchKind.FILES, missing.kind());
		assertTrue(missing.detail().contains("only without block: [crowdsec_http.conf]"), missing.detail());

		StatusEndpointApplier.Mismatch outside = StatusEndpointApplier.compareBuilds(ext(WITH.replace(LISTEN, "")), ext(WITHOUT), ENDPOINT);
		assertEquals(StatusEndpointApplier.MismatchKind.MAIN, outside.kind());
		assertEquals(3, outside.line());
		assertFalse(outside.detail().contains(TOKEN), outside.detail());
		assertFalse(outside.detail().contains("listen"), outside.detail());

		StatusEndpointApplier.Mismatch noBlock = StatusEndpointApplier.compareBuilds(ext(WITH), ext(WITHOUT),
				new QpsMonitorConf.Endpoint(18082, TOKEN));
		assertEquals(StatusEndpointApplier.MismatchKind.MAIN, noBlock.kind());
		assertEquals(5, noBlock.line());
		assertFalse(noBlock.detail().contains(TOKEN), noBlock.detail());
	}

	@Test
	void sameMismatchInARowWarnsOnce() {
		assertTrue(applier.shouldWarnMismatch("apply FILES a.conf"));
		assertFalse(applier.shouldWarnMismatch("apply FILES a.conf"));
		assertTrue(applier.shouldWarnMismatch("apply MAIN line 3"));
		assertFalse(applier.shouldWarnMismatch("apply MAIN line 3"));
		assertFalse(applier.shouldWarnMismatch(null));
		assertTrue(applier.shouldWarnMismatch("apply MAIN line 3"));
	}

	/** 依 qpsMonitor 回傳不同的產生結果 */
	void builds(ConfExt with, ConfExt without) {
		applier.confService = new ConfService() {
			@Override
			public ConfExt buildConf(Boolean decompose, Boolean check, boolean qpsMonitor) {
				return qpsMonitor ? with : without;
			}
		};
	}

	@Test
	void candidateMissingOtherContentIsNotWritten() throws Exception {
		builds(ext(WITH.replace(LISTEN, "")), ext(WITHOUT));

		applier.checkPending();

		assertEquals(QpsMonitorConf.PENDING, state());
		assertEquals(QpsMonitorConf.PENDING_CHANGES, applier.pendingReason());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version"), kinds());
		assertTrue(backups().isEmpty());
		assertFalse(Files.exists(stageDir()));
		assertTrue(sql.findAll(Bak.class).isEmpty());
	}

	@Test
	void candidateWithDifferentSubFileIsNotWritten() throws Exception {
		ConfExt candidate = ext(WITH);
		candidate.getFileList().get(0).setConf("server {\n    listen 82;\n}");
		builds(candidate, ext(WITHOUT));

		applier.checkPending();

		assertEquals(QpsMonitorConf.PENDING, state());
		assertEquals(QpsMonitorConf.PENDING_CHANGES, applier.pendingReason());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(SUB, Files.readString(sub));
		assertEquals(List.of("version"), kinds());
		assertFalse(Files.exists(stageDir()));
	}

	@Test
	void removalCandidateMissingOtherContentIsNotWritten() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		Files.writeString(main, WITH);
		builds(ext(WITH), ext(WITHOUT.replace(LISTEN, "")));

		applier.disable();

		assertEquals(QpsMonitorConf.DISABLED, state());
		assertEquals(WITH, Files.readString(main));
		assertTrue(commands.isEmpty(), commands.toString());
		assertFalse(Files.exists(stageDir()));
		assertTrue(sql.findAll(Bak.class).isEmpty());
	}

	@Test
	void verifyRetriesUntilEndpointAnswers() throws Exception {
		applier.verifyWindowMs = 1_000L;
		applier.verifyIntervalMs = 1L;
		java.util.function.BiFunction<Integer, String, DashboardStatusClient.Probe> base = applier.probe;
		applier.probe = (port, token) -> {
			probeOk = probeCalls >= 3;
			return base.apply(port, token);
		};

		applier.checkPending();

		assertEquals(QpsMonitorConf.APPLIED, state());
		assertEquals(4, probeCalls);
		assertEquals(WITH, Files.readString(main));
		assertEquals(List.of("version", "stageTest", "test", "reload"), kinds());
	}

	@Test
	void verifyFailingForWholeWindowRestores() throws Exception {
		probeOk = false;
		applier.verifyWindowMs = 50L;
		applier.verifyIntervalMs = 1L;

		applier.checkPending();

		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.VERIFY_FAILED), state());
		assertTrue(probeCalls > 1, "probe calls " + probeCalls);
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version", "stageTest", "test", "reload", "test", "reload"), kinds());
	}

	@Test
	void interruptWhileWaitingIsVerifyFailureAndKeepsFlag() throws Exception {
		probeOk = false;
		applier.verifyWindowMs = 5_000L;
		applier.verifyIntervalMs = 1_000L;
		java.util.function.BiFunction<Integer, String, DashboardStatusClient.Probe> base = applier.probe;
		applier.probe = (port, token) -> {
			Thread.currentThread().interrupt();
			return base.apply(port, token);
		};

		boolean interrupted;
		try {
			applier.checkPending();
		} finally {
			interrupted = Thread.interrupted();
		}

		assertTrue(interrupted, "interrupt flag must be kept");
		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.VERIFY_FAILED), state());
		assertEquals(1, probeCalls);
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version", "stageTest", "test", "reload", "test", "reload"), kinds());
	}

	/** 執行交易並回傳交易結束時執行緒是否帶著中斷旗標；同時清掉旗標 */
	boolean checkPendingAndClearInterrupt() {
		boolean interrupted;
		try {
			applier.checkPending();
		} finally {
			interrupted = Thread.interrupted();
		}
		return interrupted;
	}

	@Test
	void interruptDuringProbeStillRestoresAndKeepsFlag() throws Exception {
		probeOk = false;
		java.util.function.BiFunction<Integer, String, DashboardStatusClient.Probe> base = applier.probe;
		applier.probe = (port, token) -> {
			DashboardStatusClient.Probe result = base.apply(port, token);
			Thread.currentThread().interrupt();
			return result;
		};

		boolean interrupted = checkPendingAndClearInterrupt();

		assertTrue(interrupted, "interrupt flag must be kept");
		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.VERIFY_FAILED), state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version", "stageTest", "test", "reload", "test", "reload"), kinds());
	}

	/** 第一次執行指定種類的指令時中斷目前執行緒並回傳失敗，之後照常執行 */
	void interruptOnFirst(String kind) {
		CommandRunner base = applier.runner;
		boolean[] done = { false };
		applier.runner = (cmd, timeoutMs) -> {
			if (!done[0] && kind.equals(kind(cmd))) {
				done[0] = true;
				commands.add(List.copyOf(cmd));
				Thread.currentThread().interrupt();
				return new CommandRunner.Result(-1, "interrupted");
			}
			return base.run(cmd, timeoutMs);
		};
	}

	@Test
	void interruptDuringLiveTestStillRestoresAndKeepsFlag() throws Exception {
		interruptOnFirst("test");

		boolean interrupted = checkPendingAndClearInterrupt();

		assertTrue(interrupted, "interrupt flag must be kept");
		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.TEST_FAILED), state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version", "stageTest", "test", "test", "reload"), kinds());
	}

	@Test
	void interruptDuringReloadStillRestoresAndKeepsFlag() throws Exception {
		interruptOnFirst("reload");

		boolean interrupted = checkPendingAndClearInterrupt();

		assertTrue(interrupted, "interrupt flag must be kept");
		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.RELOAD_FAILED), state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("version", "stageTest", "test", "reload", "test", "reload"), kinds());
	}

	@Test
	void maskOutputHidesTokenAndTruncates() {
		String masked = StatusEndpointApplier.maskOutput("nginx: [emerg] add_header X-NWU-Status-Token " + TOKEN + " always", TOKEN);
		assertFalse(masked.contains(TOKEN), masked);
		assertTrue(masked.contains("X-NWU-Status-Token ***"), masked);

		String longOutput = "x".repeat(5_000) + TOKEN;
		String truncated = StatusEndpointApplier.maskOutput(longOutput, TOKEN);
		assertTrue(truncated.length() <= StatusEndpointApplier.MAX_LOGGED_OUTPUT + 20, String.valueOf(truncated.length()));
		assertFalse(truncated.contains(TOKEN));
		String cut = StatusEndpointApplier.maskOutput("y".repeat(StatusEndpointApplier.MAX_LOGGED_OUTPUT - 5) + TOKEN, TOKEN);
		assertFalse(cut.contains(TOKEN.substring(0, 10)), cut);

		assertEquals("", StatusEndpointApplier.maskOutput(null, TOKEN));
		assertEquals("plain", StatusEndpointApplier.maskOutput("plain", null));
	}

	@Test
	void writeAtomicallySyncsBeforeMoving() throws Exception {
		List<String> seen = new ArrayList<>();

		StatusEndpointApplier.writeAtomically(main, WITH.getBytes(StandardCharsets.UTF_8), channel -> {
			seen.add(channel.size() + ":" + Files.readString(main));
		});

		assertEquals(List.of(WITH.getBytes(StandardCharsets.UTF_8).length + ":" + WITHOUT), seen);
		assertEquals(WITH, Files.readString(main));
	}

	@Test
	void writeAtomicallyIgnoresSyncFailure() throws Exception {
		StatusEndpointApplier.writeAtomically(main, WITH.getBytes(StandardCharsets.UTF_8), channel -> {
			throw new IOException("sync not supported");
		});

		assertEquals(WITH, Files.readString(main));
		assertFalse(Files.exists(main.resolveSibling("nginx.conf.nwu-qps.tmp")));
	}

	@Test
	void disableFromPendingRemovesBlockOnDisk() throws Exception {
		Files.writeString(main, WITH);

		applier.disable();

		assertEquals(QpsMonitorConf.DISABLED, state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("stageTest", "test", "reload"), kinds());
	}

	@Test
	void disableFromRestoreFailedRemovesBlockOnDisk() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.failed(StatusEndpointApplier.RESTORE_FAILED));
		Files.writeString(main, WITH);

		applier.disable();

		assertEquals(QpsMonitorConf.DISABLED, state());
		assertEquals(WITHOUT, Files.readString(main));
		assertEquals(List.of("stageTest", "test", "reload"), kinds());
	}

	@Test
	void disableWhenNginxNotRunningLeavesFile() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		Files.writeString(main, WITH);
		running = false;

		applier.disable();

		assertEquals(QpsMonitorConf.DISABLED, state());
		assertEquals(WITH, Files.readString(main));
		assertTrue(commands.isEmpty(), commands.toString());
	}

	@Test
	void disableStagingFailureLeavesFile() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		Files.writeString(main, WITH);
		stageExit = 1;

		applier.disable();

		assertEquals(QpsMonitorConf.DISABLED, state());
		assertEquals(WITH, Files.readString(main));
		assertEquals(List.of("stageTest"), kinds());
		assertTrue(backups().isEmpty());
		assertFalse(Files.exists(stageDir()));
	}

	@Test
	void disableReloadFailureRestoresBlock() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		Files.writeString(main, WITH);
		reloadExits.add(1);

		applier.disable();

		assertEquals(QpsMonitorConf.DISABLED, state());
		assertEquals(WITH, Files.readString(main));
		assertEquals(List.of("stageTest", "test", "reload", "test", "reload"), kinds());
		assertTrue(sql.findAll(Bak.class).isEmpty());
	}

	@Test
	void disableWithMainReplacedBeforeWriteLeavesFile() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		Files.writeString(main, WITH);
		applier.beforeWrite = () -> write(main, USER);

		applier.disable();

		assertEquals(QpsMonitorConf.DISABLED, state());
		assertEquals(List.of("stageTest"), kinds());
		assertUserFileKept(1);
	}

	@Test
	void disableSkippedRestoreLeavesReplacedFile() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		Files.writeString(main, WITH);
		testExits.add(1);
		beforeCommand("test", () -> write(main, USER));

		applier.disable();

		assertEquals(QpsMonitorConf.DISABLED, state());
		assertEquals(List.of("stageTest", "test"), kinds());
		assertUserFileKept(1);
	}

	@Test
	void retryReenablesAfterDisable() throws Exception {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.DISABLED);

		applier.checkPending();
		assertTrue(commands.isEmpty());
		assertEquals(QpsMonitorConf.DISABLED, state());

		applier.retry();
		assertEquals(QpsMonitorConf.APPLIED, state());
		assertEquals(WITH, Files.readString(main));
	}
}
