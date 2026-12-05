package com.cym.service;

import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFilePermission;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Date;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import java.util.function.BiFunction;
import java.util.function.BooleanSupplier;
import java.util.function.IntPredicate;
import java.util.stream.Stream;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.HomeConfig;
import com.cym.controller.adminPage.ConfController;
import com.cym.ext.ConfExt;
import com.cym.ext.ConfFile;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.NginxUtils;
import com.cym.utils.ToolUtils;

import cn.hutool.core.date.DateUtil;
import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.StrUtil;

/**
 * 首頁 QPS 監控端點的套用交易（E-485）。持有 ConfController 物件的鎖，與「重新載入」互斥。
 * 預檢（nginx 執行中、stub_status 模組、埠可用、磁碟與產生結果一致）→ 暫存區 -t（用完即刪）→
 * 備份主檔與 conf.d 並逐檔驗證 SHA-256 → 只寫主檔 → -t 與 reload → 驗證端點；寫入後任一步失敗就還原主檔再 -t 與 reload。
 * 開啟時若主檔已是含監控區塊的產生結果（上次套用中斷），不寫檔、不 reload，只探測端點一次。
 * 外部指令一律以參數清單執行並看 exit code；備份目錄不會自動刪除。
 */
@Component
public class StatusEndpointApplier {
	private static final Logger logger = LoggerFactory.getLogger(StatusEndpointApplier.class);
	private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss-SSS");

	static final String STAGE_DIR = "temp-qps";
	static final String BACKUP_DIR = "bak-qps";
	static final String OPERATOR = "system";
	static final long COMMAND_TIMEOUT_MS = 30_000L;
	static final String STUB_STATUS_FLAG = "--with-http_stub_status_module";
	static final String TMP_SUFFIX = ".nwu-qps.tmp";

	static final String INVALID_SETTINGS = "invalidSettings";
	static final String BUILD_FAILED = "buildFailed";
	static final String STAGING_FAILED = "stagingFailed";
	static final String STAGING_TEST_FAILED = "stagingTestFailed";
	static final String BACKUP_FAILED = "backupFailed";
	static final String WRITE_FAILED = "writeFailed";
	static final String TEST_FAILED = "testFailed";
	static final String RELOAD_FAILED = "reloadFailed";
	static final String VERIFY_FAILED = "verifyFailed";
	static final String RESTORE_FAILED = "restoreFailed";
	static final String UNEXPECTED_ERROR = "unexpectedError";
	/** precheck 的內部結果：監控區塊已在磁碟上且端點探測通過，不是失敗原因 */
	private static final String ALREADY_LIVE = "alreadyLive";

	@Inject
	SettingService settingService;
	@Inject
	ConfService confService;
	@Inject
	HomeConfig homeConfig;
	@Inject
	SqlHelper sqlHelper;
	@Inject
	OperateLogService operateLogService;
	/** 鎖物件：ConfController.reload 是 synchronized 方法，鎖的正是這個 controller */
	@Inject
	ConfController confController;

	CommandRunner runner = CommandRunner.system();
	BooleanSupplier nginxRunning = NginxUtils::isRun;
	IntPredicate portFree = StatusEndpointApplier::canBind;
	BiFunction<Integer, String, DashboardStatusClient.Probe> probe = DashboardStatusClient::fetch;
	long verifyWindowMs = 10_000L;
	long verifyIntervalMs = 500L;

	/** pending 時最近一次預檢的原因；只存在記憶體 */
	private volatile String pendingReason;

	record Target(String nginxPath, String nginxExe, String nginxDir) {
	}

	record Backup(Path file, byte[] bytes, String sha256) {
	}

	public String state() {
		return settingService.get(QpsMonitorConf.STATE_KEY);
	}

	public String pendingReason() {
		return pendingReason;
	}

	private Object lock() {
		return confController != null ? confController : this;
	}

	/** 排程每分鐘呼叫：只處理 pending，failed 不自動重試 */
	public void checkPending() {
		synchronized (lock()) {
			if (QpsMonitorConf.PENDING.equals(state())) {
				transition(true);
			}
		}
	}

	/** 使用者按重試：applied 或 applying 時不做事，其餘狀態一律重新套用 */
	public void retry() {
		synchronized (lock()) {
			String state = state();
			if (QpsMonitorConf.APPLIED.equals(state) || QpsMonitorConf.APPLYING.equals(state)) {
				return;
			}
			setState(QpsMonitorConf.PENDING);
			transition(true);
		}
	}

	/** enable 為 true 時加上監控區塊，false 時移除；必須在 lock() 內呼叫 */
	void transition(boolean enable) {
		QpsMonitorConf.Endpoint endpoint = QpsMonitorConf.read(settingService).endpoint();
		if (endpoint == null) {
			pendingReason = null;
			setState(enable ? QpsMonitorConf.failed(INVALID_SETTINGS) : QpsMonitorConf.DISABLED);
			return;
		}
		Target target = target();
		String reason = precheck(target, endpoint, enable);
		if (ALREADY_LIVE.equals(reason)) {
			pendingReason = null;
			setState(QpsMonitorConf.APPLIED);
			return;
		}
		if (reason != null) {
			if (enable) {
				pendingReason = reason;
			} else {
				pendingReason = null;
				setState(QpsMonitorConf.DISABLED);
			}
			return;
		}
		pendingReason = null;
		if (enable) {
			setState(QpsMonitorConf.APPLYING);
		}
		// 不論 apply 怎麼結束都寫入最終狀態，不會停在 applying
		String result = null;
		try {
			result = apply(target, endpoint, enable);
		} catch (RuntimeException e) {
			logger.error("qps monitor transaction stopped unexpectedly: {}", e.getClass().getSimpleName());
		} finally {
			setState(result != null ? result : abort(enable, UNEXPECTED_ERROR));
		}
	}

	private String precheck(Target target, QpsMonitorConf.Endpoint endpoint, boolean enable) {
		if (target == null || !isRunning()) {
			return QpsMonitorConf.NGINX_NOT_RUNNING;
		}
		if (enable) {
			// 中斷復原：主檔已是含監控區塊的產生結果時不寫檔、不 reload，只探測端點一次
			ConfExt live = confService.buildConf(decompose(), false, true);
			if (live != null && diskMatches(target, live)) {
				return probeOnce(endpoint) ? ALREADY_LIVE : QpsMonitorConf.PENDING_CHANGES;
			}
			CommandRunner.Result version = run(List.of(target.nginxExe(), "-V"));
			if (!ok(version) || version.output() == null || !version.output().contains(STUB_STATUS_FLAG)) {
				return QpsMonitorConf.MODULE_MISSING;
			}
			if (!portFree.test(endpoint.port())) {
				return QpsMonitorConf.PORT_IN_USE;
			}
		}
		ConfExt current = confService.buildConf(decompose(), false, !enable);
		if (current == null || !diskMatches(target, current)) {
			return QpsMonitorConf.PENDING_CHANGES;
		}
		return null;
	}

	/** 回傳交易結束後的狀態 */
	private String apply(Target target, QpsMonitorConf.Endpoint endpoint, boolean enable) {
		ConfExt candidate = confService.buildConf(decompose(), false, enable);
		if (candidate == null || candidate.getConf() == null || candidate.getConf().contains(QpsMonitorConf.PATH) != enable) {
			return abort(enable, BUILD_FAILED);
		}
		String staged = stage(target, candidate);
		if (staged != null) {
			return abort(enable, staged);
		}
		Path main = Path.of(target.nginxPath());
		Backup backup;
		try {
			backup = backup(main);
		} catch (IOException | RuntimeException e) {
			logger.warn("qps monitor backup failed: {}", e.getClass().getSimpleName());
			return abort(enable, BACKUP_FAILED);
		}
		String failure;
		try {
			failure = writeAndReload(target, main, candidate.getConf(), endpoint, enable);
		} catch (RuntimeException e) {
			logger.warn("qps monitor write or reload stopped unexpectedly: {}", e.getClass().getSimpleName());
			failure = UNEXPECTED_ERROR;
		}
		if (failure == null) {
			record(new String(backup.bytes(), StandardCharsets.UTF_8), candidate);
			return enable ? QpsMonitorConf.APPLIED : QpsMonitorConf.DISABLED;
		}
		logger.warn("qps monitor {} failed at {}; restoring {} from {}", enable ? "apply" : "removal", failure, main, backup.file());
		if (!restore(target, main, backup)) {
			logger.error("qps monitor restore failed; restore {} by hand from {} (sha256 {}) and reload nginx", main, backup.file(),
					backup.sha256());
			return QpsMonitorConf.failed(RESTORE_FAILED);
		}
		return abort(enable, failure);
	}

	/** 寫入前中止：開啟時記 failed，關閉時仍記 disabled（區塊留到下次產生設定時移除） */
	private static String abort(boolean enable, String reason) {
		return enable ? QpsMonitorConf.failed(reason) : QpsMonitorConf.DISABLED;
	}

	/** 在暫存區產生完整設定並 -t；不論結果如何都刪掉暫存區 */
	private String stage(Target target, ConfExt candidate) {
		String dir = homeConfig.home + STAGE_DIR + "/";
		String stageMain = dir + "nginx.conf";
		try {
			try {
				FileUtil.del(dir);
				FileUtil.mkdir(dir);
				List<String> names = new ArrayList<>();
				List<String> contents = new ArrayList<>();
				for (ConfFile file : candidate.getFileList()) {
					names.add(file.getName());
					contents.add(file.getConf());
				}
				confService.replace(stageMain, candidate.getConf(), contents, names, false, null);
			} catch (RuntimeException e) {
				logger.warn("qps monitor staging failed: {}", e.getClass().getSimpleName());
				return STAGING_FAILED;
			}
			return ok(nginx(target, "-t", "-c", stageMain)) ? null : STAGING_TEST_FAILED;
		} finally {
			try {
				FileUtil.del(dir);
			} catch (RuntimeException e) {
				logger.warn("qps monitor staging directory was not removed: {}", dir);
			}
		}
	}

	private Backup backup(Path main) throws IOException {
		Path base = Path.of(homeConfig.home, BACKUP_DIR);
		String stamp = LocalDateTime.now().format(STAMP);
		Path dir = base.resolve(stamp);
		for (int n = 1; Files.exists(dir); n++) {
			dir = base.resolve(stamp + "-" + n);
		}
		Files.createDirectories(dir);
		byte[] bytes = Files.readAllBytes(main);
		Path copy = dir.resolve(main.getFileName().toString());
		String sha = copyVerified(bytes, copy);
		Path confd = main.getParent().resolve("conf.d");
		if (Files.isDirectory(confd)) {
			Path confdCopy = dir.resolve("conf.d");
			Files.createDirectories(confdCopy);
			List<Path> files;
			try (Stream<Path> walk = Files.walk(confd)) {
				files = walk.filter(Files::isRegularFile).toList();
			}
			for (Path file : files) {
				Path target = confdCopy.resolve(confd.relativize(file).toString());
				Files.createDirectories(target.getParent());
				copyVerified(Files.readAllBytes(file), target);
			}
		}
		return new Backup(copy, bytes, sha);
	}

	/** 寫入新檔並讀回比對 SHA-256，回傳雜湊值 */
	private static String copyVerified(byte[] bytes, Path target) throws IOException {
		Files.write(target, bytes, StandardOpenOption.CREATE_NEW);
		String sha = sha256(bytes);
		if (!sha.equals(sha256(Files.readAllBytes(target)))) {
			throw new IOException("backup checksum mismatch: " + target.getFileName());
		}
		return sha;
	}

	private String writeAndReload(Target target, Path main, String content, QpsMonitorConf.Endpoint endpoint, boolean enable) {
		try {
			writeAtomically(main, content.getBytes(StandardCharsets.UTF_8));
		} catch (IOException | RuntimeException e) {
			logger.warn("qps monitor could not write {}: {}", main, e.getClass().getSimpleName());
			return WRITE_FAILED;
		}
		if (!ok(nginx(target, "-t", "-c", target.nginxPath()))) {
			return TEST_FAILED;
		}
		if (!ok(nginx(target, "-s", "reload", "-c", target.nginxPath()))) {
			return RELOAD_FAILED;
		}
		if (enable && !verify(endpoint)) {
			return VERIFY_FAILED;
		}
		return null;
	}

	/** 主檔與備份不同時才寫回（寫入失敗時主檔沒變，不必再寫），之後 -t 與 reload */
	private boolean restore(Target target, Path main, Backup backup) {
		try {
			byte[] saved = Files.readAllBytes(backup.file());
			if (!backup.sha256().equals(sha256(saved))) {
				logger.error("qps monitor backup {} no longer matches its checksum", backup.file());
				return false;
			}
			if (!backup.sha256().equals(currentSha256(main))) {
				writeAtomically(main, saved);
				if (!backup.sha256().equals(currentSha256(main))) {
					logger.error("qps monitor restored {} does not match the backup checksum", main);
					return false;
				}
			}
		} catch (IOException | RuntimeException e) {
			logger.error("qps monitor could not write the backup back to {}: {}", main, e.getClass().getSimpleName());
			return false;
		}
		if (!ok(nginx(target, "-t", "-c", target.nginxPath()))) {
			logger.error("qps monitor restored {} but nginx -t failed", main);
			return false;
		}
		if (!ok(nginx(target, "-s", "reload", "-c", target.nginxPath()))) {
			logger.error("qps monitor restored {} but nginx reload failed", main);
			return false;
		}
		return true;
	}

	/** 讀不到時回 null */
	private static String currentSha256(Path file) {
		try {
			return sha256(Files.readAllBytes(file));
		} catch (IOException e) {
			return null;
		}
	}

	/** 在 verifyWindowMs 內輪詢：200、token 相符且能解析才算成功 */
	private boolean verify(QpsMonitorConf.Endpoint endpoint) {
		long deadline = System.nanoTime() + verifyWindowMs * 1_000_000L;
		while (true) {
			if (probeOnce(endpoint)) {
				return true;
			}
			if (System.nanoTime() >= deadline) {
				return false;
			}
			try {
				Thread.sleep(verifyIntervalMs);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
				return false;
			}
		}
	}

	/** 探測端點一次；例外視為失敗 */
	private boolean probeOnce(QpsMonitorConf.Endpoint endpoint) {
		try {
			DashboardStatusClient.Probe result = probe.apply(endpoint.port(), endpoint.token());
			return result != null && result.ok();
		} catch (RuntimeException e) {
			logger.warn("qps monitor probe failed: {}", e.getClass().getSimpleName());
			return false;
		}
	}

	/** 判斷 nginx 是否執行中；判斷本身出錯時視為沒有執行 */
	private boolean isRunning() {
		try {
			return nginxRunning.getAsBoolean();
		} catch (RuntimeException e) {
			logger.warn("qps monitor could not tell whether nginx is running: {}", e.getClass().getSimpleName());
			return false;
		}
	}

	private void record(String before, ConfExt candidate) {
		try {
			Bak bak = new Bak();
			bak.setTime(DateUtil.format(new Date(), "yyyy-MM-dd HH:mm:ss"));
			bak.setContent(candidate.getConf());
			sqlHelper.insert(bak);
			for (ConfFile file : candidate.getFileList()) {
				BakSub bakSub = new BakSub();
				bakSub.setBakId(bak.getId());
				bakSub.setName(file.getName());
				bakSub.setContent(file.getConf());
				sqlHelper.insert(bakSub);
			}
			operateLogService.addLog(before, candidate.getConf(), OPERATOR);
		} catch (RuntimeException e) {
			logger.warn("qps monitor change applied but history was not recorded: {}", e.getClass().getSimpleName());
		}
	}

	/** nginxPath 須是既有檔案、nginxExe 不可空白，否則視為無法在本機操作 */
	Target target() {
		String path = ToolUtils.handlePath(settingService.get("nginxPath"));
		String exe = ToolUtils.handlePath(settingService.get("nginxExe"));
		String dir = ToolUtils.handlePath(settingService.get("nginxDir"));
		if (StrUtil.isBlank(path) || StrUtil.isBlank(exe)) {
			return null;
		}
		try {
			if (!Files.isRegularFile(Path.of(path))) {
				return null;
			}
		} catch (RuntimeException e) {
			return null;
		}
		return new Target(path, exe, StrUtil.isBlank(dir) ? null : dir);
	}

	/** 主檔與產生結果裡每個 conf.d 檔都要相同（只正規化換行）；conf.d 多出的檔案不比 */
	boolean diskMatches(Target target, ConfExt expected) {
		try {
			Path main = Path.of(target.nginxPath());
			if (!normalize(Files.readString(main)).equals(normalize(expected.getConf()))) {
				return false;
			}
			Path confd = main.getParent().resolve("conf.d");
			for (ConfFile file : expected.getFileList()) {
				Path path = confd.resolve(file.getName().replace(" ", "_"));
				if (!Files.isRegularFile(path) || !normalize(Files.readString(path)).equals(normalize(file.getConf()))) {
					return false;
				}
			}
			return true;
		} catch (IOException | RuntimeException e) {
			return false;
		}
	}

	private boolean decompose() {
		return "true".equals(settingService.get("decompose"));
	}

	/** 與 ConfController.check／reload 相同的參數：-c 指定設定檔，有 nginxDir 時加 -p */
	private CommandRunner.Result nginx(Target target, String... args) {
		List<String> cmd = new ArrayList<>();
		cmd.add(target.nginxExe());
		cmd.addAll(List.of(args));
		if (target.nginxDir() != null) {
			cmd.add("-p");
			cmd.add(target.nginxDir());
		}
		return run(cmd);
	}

	private CommandRunner.Result run(List<String> cmd) {
		try {
			return runner.run(cmd, COMMAND_TIMEOUT_MS);
		} catch (IOException | RuntimeException e) {
			logger.warn("qps monitor command failed to start: {}", e.getClass().getSimpleName());
			return null;
		}
	}

	private static boolean ok(CommandRunner.Result result) {
		return result != null && result.exitCode() == 0;
	}

	private void setState(String state) {
		settingService.set(QpsMonitorConf.STATE_KEY, state);
	}

	static String normalize(String text) {
		return text.replace("\r\n", "\n").replace('\r', '\n');
	}

	/**
	 * 先寫同目錄暫存檔、套上目標檔的 POSIX 權限，再搬移覆蓋；檔案系統不支援原子搬移時改用一般搬移。
	 * 目標是符號連結時寫到連結指向的實體檔，連結本身保留。擁有者不複製。
	 */
	static void writeAtomically(Path target, byte[] bytes) throws IOException {
		Path file = Files.isSymbolicLink(target) ? target.toRealPath() : target;
		Path tmp = file.resolveSibling(file.getFileName() + TMP_SUFFIX);
		try {
			Files.write(tmp, bytes);
			copyPosixPermissions(file, tmp);
			try {
				Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
			} catch (AtomicMoveNotSupportedException e) {
				Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
			}
		} finally {
			Files.deleteIfExists(tmp);
		}
	}

	/** 目標檔存在且檔案系統支援 POSIX 權限時，把權限套到暫存檔；Windows 等不支援的檔案系統直接略過 */
	private static void copyPosixPermissions(Path from, Path to) throws IOException {
		if (!Files.exists(from)) {
			return;
		}
		try {
			Set<PosixFilePermission> permissions = Files.getPosixFilePermissions(from);
			Files.setPosixFilePermissions(to, permissions);
		} catch (UnsupportedOperationException e) {
			return;
		}
	}

	static String sha256(byte[] bytes) {
		try {
			return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
		} catch (NoSuchAlgorithmException e) {
			throw new IllegalStateException(e);
		}
	}

	/** 127.0.0.1 上這個埠目前能不能被綁定 */
	static boolean canBind(int port) {
		try (ServerSocket socket = new ServerSocket()) {
			socket.bind(new InetSocketAddress(InetAddress.getByAddress(new byte[] { 127, 0, 0, 1 }), port));
			return true;
		} catch (IOException e) {
			return false;
		}
	}
}
