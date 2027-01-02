package com.cym.service;

import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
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
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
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
import com.cym.utils.ConfWriteLock;
import com.cym.utils.NginxPathGuard;
import com.cym.utils.NginxPathGuard.Kind;
import com.cym.utils.NginxUtils;
import com.cym.utils.ToolUtils;

import cn.hutool.core.date.DateUtil;
import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.StrUtil;

/**
 * 首頁 QPS 監控端點的套用交易（E-485）。整段持有 ConfWriteLock，與「重新載入」互斥。
 * 預檢（nginx 執行中、磁碟與產生結果一致、stub_status 模組、埠可用）→ 比對含與不含監控區塊的兩份產生結果只差該區塊 →
 * 暫存區 -t（用完即刪）→ 備份主檔與 conf.d 並逐檔驗證 SHA-256 → 寫好同目錄暫存檔並寫到儲存裝置 → 再比對主檔 →
 * 搬移覆蓋主檔（只寫主檔）→ -t 與 reload → 驗證端點；
 * 主檔寫入後任一步失敗就還原主檔再 -t 與 reload，主檔沒寫入時不還原、不執行指令。
 * 兩份產生結果另有差異、或寫入前主檔與備份或產生結果不同時不寫入，開啟時留在 pending（pendingChanges）；
 * 還原前主檔已不是本交易寫入的內容時不覆蓋；這把鎖管不到程式以外的人改主檔，所以比對仍要做。
 * 開啟時若主檔已是含監控區塊的產生結果（上次套用中斷），不寫檔、不 reload，只探測端點一次。
 * 外部指令一律以參數清單執行並看 exit code，nginx 指令失敗時把遮掉 token 的輸出記進 log；備份目錄不會自動刪除。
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
	/** 記進 log 的指令輸出上限（字元） */
	static final int MAX_LOGGED_OUTPUT = 2000;
	static final String MASK = "***";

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
	/** writeAndReload 的內部結果：寫入前主檔已被改過，沒有寫入，不是失敗原因 */
	private static final String CHANGED_ON_DISK = "changedOnDisk";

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
	/** 程式裡沒有讀它：鎖改用 ConfWriteLock；欄位保留給會設定它的既有測試 */
	@Inject
	ConfController confController;
	@Inject
	HaAppliedConf haAppliedConf;
	@Inject
	HaAutoSyncService haAutoSyncService;

	CommandRunner runner = CommandRunner.system();
	BooleanSupplier nginxRunning = NginxUtils::isRun;
	IntPredicate portFree = StatusEndpointApplier::canBind;
	BiFunction<Integer, String, DashboardStatusClient.Probe> probe = DashboardStatusClient::fetch;
	long verifyWindowMs = 10_000L;
	long verifyIntervalMs = 500L;
	/** 寫好主檔的暫存檔之後、比對磁碟之前呼叫；預設不做事 */
	Runnable beforeWrite = () -> {
	};
	/** 還原時寫好主檔的暫存檔之後、比對磁碟之前呼叫；預設不做事 */
	Runnable beforeRestore = () -> {
	};
	/** 寫入或還原主檔時把暫存檔寫到儲存裝置 */
	Syncer syncer = channel -> channel.force(true);

	/** pending 時最近一次預檢的原因；只存在記憶體 */
	private volatile String pendingReason;
	/** 本次交易中執行緒被中斷過；交易結束、狀態寫入後重新設定中斷旗標。只在持有 ConfWriteLock 時存取 */
	private boolean interruptedDuringTransaction;
	/** 上一次候選比對不符的 key（動作、種類與說明）；比對相符時清掉。只在持有 ConfWriteLock 時存取 */
	private String lastMismatch;

	record Target(String nginxPath, String nginxExe, String nginxDir) {
	}

	record Backup(Path file, byte[] bytes, String sha256) {
	}

	/** 把暫存檔內容寫到儲存裝置 */
	interface Syncer {
		void sync(FileChannel channel) throws IOException;
	}

	/** 本次交易是否已改寫主檔、是否確認成功，以及重新載入前一刻的指紋 */
	private static final class Progress {
		boolean written;
		boolean confirmed;
		Map<String, String> beforeReload;
	}

	/**
	 * 還原結果：DONE 已還原並 reload，SKIPPED 主檔期間被替換過而未覆蓋，
	 * WRITE_BACK_FAILED 主檔沒能寫回備份內容，RELOAD_FAILED 主檔已是備份內容但 -t 或 reload 失敗
	 */
	private enum Restore {
		DONE, SKIPPED, WRITE_BACK_FAILED, RELOAD_FAILED
	}

	public String state() {
		return settingService.get(QpsMonitorConf.STATE_KEY);
	}

	public String pendingReason() {
		return pendingReason;
	}

	/** 排程每分鐘呼叫：只處理 pending，failed 不自動重試 */
	public void checkPending() {
		boolean reloaded = false;
		ConfWriteLock.lock();
		try {
			if (QpsMonitorConf.PENDING.equals(state())) {
				reloaded = transition(true);
			}
		} finally {
			ConfWriteLock.unlock();
		}
		syncAfter(reloaded);
	}

	/** 使用者按重試：applied 或 applying 時不做事，其餘狀態一律重新套用 */
	public void retry() {
		boolean reloaded;
		ConfWriteLock.lock();
		try {
			String state = state();
			if (QpsMonitorConf.APPLIED.equals(state) || QpsMonitorConf.APPLYING.equals(state)) {
				return;
			}
			setState(QpsMonitorConf.PENDING);
			reloaded = transition(true);
		} finally {
			ConfWriteLock.unlock();
		}
		syncAfter(reloaded);
	}

	/**
	 * 使用者按停用：已是 disabled 時不做事；其餘狀態一律走移除交易，
	 * 主檔是含監控區塊的產生結果時移除區塊並 reload，否則只改成 disabled
	 */
	public void disable() {
		boolean reloaded;
		ConfWriteLock.lock();
		try {
			if (QpsMonitorConf.DISABLED.equals(state())) {
				return;
			}
			reloaded = transition(false);
		} finally {
			ConfWriteLock.unlock();
		}
		syncAfter(reloaded);
	}

	/** 監控區塊也在備機的設定裡；放開鎖之後才叫 */
	private void syncAfter(boolean reloaded) {
		if (reloaded) {
			haAutoSyncService.trigger();
		}
	}

	/** enable 為 true 時加上監控區塊，false 時移除；必須在持有 ConfWriteLock 時呼叫。回傳是否確認重新載入成功 */
	boolean transition(boolean enable) {
		interruptedDuringTransaction = false;
		try {
			return transitionLocked(enable);
		} finally {
			if (interruptedDuringTransaction) {
				interruptedDuringTransaction = false;
				Thread.currentThread().interrupt();
			}
		}
	}

	private boolean transitionLocked(boolean enable) {
		QpsMonitorConf.Endpoint endpoint = QpsMonitorConf.read(settingService).endpoint();
		if (endpoint == null) {
			pendingReason = null;
			if (enable) {
				logger.warn("qps monitor port or token setting is invalid; state set to failed:{}", INVALID_SETTINGS);
			}
			setState(enable ? QpsMonitorConf.failed(INVALID_SETTINGS) : QpsMonitorConf.DISABLED);
			return false;
		}
		Target target = target();
		String reason = precheck(target, endpoint, enable);
		if (ALREADY_LIVE.equals(reason)) {
			pendingReason = null;
			setState(QpsMonitorConf.APPLIED);
			return false;
		}
		if (reason != null) {
			if (enable) {
				pendingReason = reason;
			} else {
				pendingReason = null;
				setState(QpsMonitorConf.DISABLED);
			}
			return false;
		}
		pendingReason = null;
		if (enable) {
			setState(QpsMonitorConf.APPLYING);
		}
		// 不論 apply 怎麼結束都寫入最終狀態，不會停在 applying
		String result = null;
		Progress progress = new Progress();
		try {
			result = apply(target, endpoint, enable, progress);
		} catch (RuntimeException e) {
			logger.error("qps monitor transaction stopped unexpectedly: {}", e.getClass().getSimpleName());
		} finally {
			setState(result != null ? result : abort(enable, UNEXPECTED_ERROR));
		}
		if (progress.confirmed) {
			// 產生的設定帶不帶監控區塊要看狀態，所以寫入最終狀態之後才能比對
			haAppliedConf.recordAfterReload(progress.beforeReload);
		}
		return progress.confirmed;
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
		}
		// 磁碟與產生結果不同時直接回 pendingChanges，不執行 nginx -V 與埠測試
		ConfExt current = confService.buildConf(decompose(), false, !enable);
		if (current == null || !diskMatches(target, current)) {
			return QpsMonitorConf.PENDING_CHANGES;
		}
		if (enable) {
			CommandRunner.Result version = run(List.of(target.nginxExe(), "-V"));
			if (!ok(version) || version.output() == null || !version.output().contains(STUB_STATUS_FLAG)) {
				return QpsMonitorConf.MODULE_MISSING;
			}
			if (!portFree.test(endpoint.port())) {
				return QpsMonitorConf.PORT_IN_USE;
			}
		}
		return null;
	}

	/** 回傳交易結束後的狀態 */
	private String apply(Target target, QpsMonitorConf.Endpoint endpoint, boolean enable, Progress progress) {
		ConfExt candidate = confService.buildConf(decompose(), false, enable);
		if (candidate == null || candidate.getConf() == null || candidate.getConf().contains(QpsMonitorConf.PATH) != enable) {
			return abort(enable, BUILD_FAILED);
		}
		ConfExt current = confService.buildConf(decompose(), false, !enable);
		if (current == null || current.getConf() == null) {
			return abort(enable, BUILD_FAILED);
		}
		String action = enable ? "apply" : "removal";
		Mismatch mismatch = compareBuilds(enable ? candidate : current, enable ? current : candidate, endpoint);
		if (mismatch.kind() != MismatchKind.NONE) {
			String message = "qps monitor {} stopped before staging: the configurations built with and without the monitor block "
					+ "differ ({}: {})";
			if (shouldWarnMismatch(action + " " + mismatch.kind() + " " + mismatch.detail())) {
				logger.warn(message, action, mismatch.kind(), mismatch.detail());
			} else {
				logger.debug(message, action, mismatch.kind(), mismatch.detail());
			}
			return changedOnDisk(enable);
		}
		shouldWarnMismatch(null);
		String staged = stage(target, candidate, endpoint.token());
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
		byte[] written = candidate.getConf().getBytes(StandardCharsets.UTF_8);
		String writtenSha256 = sha256(written);
		String failure;
		try {
			failure = writeAndReload(target, main, backup, current, written, endpoint, enable, progress);
		} catch (RuntimeException e) {
			logger.warn("qps monitor write or reload stopped unexpectedly: {}", e.getClass().getSimpleName());
			failure = UNEXPECTED_ERROR;
		}
		if (CHANGED_ON_DISK.equals(failure)) {
			logger.warn("qps monitor {} stopped before writing: {} changed during the transaction; backup kept at {}", action, main,
					backup.file());
			return changedOnDisk(enable);
		}
		if (failure == null) {
			progress.confirmed = true;
			record(new String(backup.bytes(), StandardCharsets.UTF_8), candidate);
			return enable ? QpsMonitorConf.APPLIED : QpsMonitorConf.DISABLED;
		}
		if (!progress.written) {
			logger.warn("qps monitor {} failed at {}; {} was not changed; backup kept at {}", action, failure, main, backup.file());
			return abort(enable, failure);
		}
		logger.warn("qps monitor {} failed at {}; restoring {} from {}", action, failure, main, backup.file());
		Restore restored = restore(target, main, backup, writtenSha256, endpoint.token());
		switch (restored) {
		case WRITE_BACK_FAILED:
			logger.error("qps monitor could not write the backup back; restore {} by hand from {} (sha256 {}) and reload nginx", main,
					backup.file(), backup.sha256());
			return QpsMonitorConf.failed(RESTORE_FAILED);
		case RELOAD_FAILED:
			logger.error("qps monitor wrote the backup back to {} (sha256 {}) but nginx -t or reload failed; the file needs no restore, "
					+ "reload nginx by hand", main, backup.sha256());
			return QpsMonitorConf.failed(RESTORE_FAILED);
		case SKIPPED:
			logger.warn("qps monitor left {} as is because it changed during the transaction; backup kept at {} (sha256 {})", main,
					backup.file(), backup.sha256());
			break;
		default:
			break;
		}
		return abort(enable, failure);
	}

	/** 寫入前中止：開啟時記 failed，關閉時仍記 disabled（區塊留到下次產生設定時移除） */
	private static String abort(boolean enable, String reason) {
		return enable ? QpsMonitorConf.failed(reason) : QpsMonitorConf.DISABLED;
	}

	/**
	 * 主檔被改過、或含與不含監控區塊的產生結果另有差異時，不寫入就結束：
	 * 與預檢「磁碟與產生結果不同」相同，開啟時留在 pending（pendingChanges），關閉時記 disabled
	 */
	private String changedOnDisk(boolean enable) {
		if (!enable) {
			return QpsMonitorConf.DISABLED;
		}
		pendingReason = QpsMonitorConf.PENDING_CHANGES;
		return QpsMonitorConf.PENDING;
	}

	/** 在暫存區產生完整設定並 -t；不論結果如何都刪掉暫存區 */
	private String stage(Target target, ConfExt candidate, String token) {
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
			return nginxOk(target, token, "-t", "-c", stageMain) ? null : STAGING_TEST_FAILED;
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

	/**
	 * 以 swapIn 寫入主檔：先寫好同目錄暫存檔並寫到儲存裝置，再比對主檔，相符才立刻搬移覆蓋主檔。
	 * 主檔的位元組與備份時不同、或內容（只正規化換行）與目前產生結果（current）不同時回 CHANGED_ON_DISK，不搬移；
	 * 其餘失敗回原因，成功回 null。搬移成功後把 progress.written 設為 true；搬移之前的失敗一律視為未改寫，
	 * 搬移本身失敗時依主檔目前內容是否等於 content 判斷是否已改寫
	 */
	private String writeAndReload(Target target, Path main, Backup backup, ConfExt current, byte[] content,
			QpsMonitorConf.Endpoint endpoint, boolean enable, Progress progress) {
		Swap swap = swapIn(main, content, beforeWrite, () -> unchangedSinceBackup(main, backup, current));
		switch (swap) {
		case CHANGED:
			return CHANGED_ON_DISK;
		case TEMP_FAILED:
			return WRITE_FAILED;
		case MOVE_FAILED:
			progress.written = sha256(content).equals(currentSha256(main));
			return WRITE_FAILED;
		default:
			progress.written = true;
			break;
		}
		if (!nginxOk(target, endpoint.token(), "-t", "-c", target.nginxPath())) {
			return TEST_FAILED;
		}
		progress.beforeReload = haAppliedConf.beforeReload();
		if (!nginxOk(target, endpoint.token(), "-s", "reload", "-c", target.nginxPath())) {
			return RELOAD_FAILED;
		}
		if (enable && !verify(endpoint)) {
			return VERIFY_FAILED;
		}
		return null;
	}

	/** swapIn 的結果：MOVED 已搬移覆蓋，CHANGED 比對不符、未搬移，TEMP_FAILED 寫暫存檔失敗，MOVE_FAILED 搬移失敗 */
	private enum Swap {
		MOVED, CHANGED, TEMP_FAILED, MOVE_FAILED
	}

	/**
	 * 寫好主檔實體檔同目錄的暫存檔並以 syncer 寫到儲存裝置，呼叫 hook 後以 unchanged 比對主檔，相符才立刻搬移覆蓋實體檔；
	 * 寫暫存檔或搬移失敗時記 warn。hook 丟出的例外照樣往外丟。不論結果如何都刪掉暫存檔
	 */
	private Swap swapIn(Path main, byte[] content, Runnable hook, BooleanSupplier unchanged) {
		Path tmp = null;
		try {
			Path file;
			try {
				file = realFile(main);
				tmp = tempFile(file);
				writeTemp(file, tmp, content, syncer);
			} catch (IOException | RuntimeException e) {
				logger.warn("qps monitor could not write the temp file for {}: {}", main, e.getClass().getSimpleName());
				return Swap.TEMP_FAILED;
			}
			hook.run();
			if (!unchanged.getAsBoolean()) {
				return Swap.CHANGED;
			}
			try {
				moveOver(tmp, file);
				return Swap.MOVED;
			} catch (IOException | RuntimeException e) {
				logger.warn("qps monitor could not move the temp file over {}: {}", main, e.getClass().getSimpleName());
				return Swap.MOVE_FAILED;
			}
		} finally {
			deleteTemp(tmp);
		}
	}

	/** 刪掉暫存檔；tmp 為 null 或已不存在時不做事，刪除失敗只記 warn */
	private static void deleteTemp(Path tmp) {
		if (tmp == null) {
			return;
		}
		try {
			Files.deleteIfExists(tmp);
		} catch (IOException | RuntimeException e) {
			logger.warn("qps monitor could not remove {}: {}", tmp, e.getClass().getSimpleName());
		}
	}

	/** 寫入前的最後比對：主檔仍是備份時的位元組，且與目前產生結果相同（只正規化換行） */
	private static boolean unchangedSinceBackup(Path main, Backup backup, ConfExt current) {
		try {
			byte[] bytes = Files.readAllBytes(main);
			return backup.sha256().equals(sha256(bytes))
					&& normalize(new String(bytes, StandardCharsets.UTF_8)).equals(normalize(current.getConf()));
		} catch (IOException | RuntimeException e) {
			return false;
		}
	}

	/**
	 * 本交易改寫過主檔後呼叫；只還原主檔，不動 conf.d。先清掉中斷旗標並記在 interruptedDuringTransaction。
	 * 主檔是本交易寫入的內容時以 swapIn 寫回備份：寫好暫存檔後再比對主檔仍是本交易寫入的內容，相符才搬移覆蓋；
	 * 已與備份相同時不寫。兩者皆非、或搬移前比對不符（期間被替換過）時不覆蓋、不 -t 也不 reload，回 SKIPPED；
	 * 主檔是備份內容時接著 -t 與 reload。
	 */
	private Restore restore(Target target, Path main, Backup backup, String writtenSha256, String token) {
		if (Thread.interrupted()) {
			interruptedDuringTransaction = true;
		}
		try {
			byte[] saved = Files.readAllBytes(backup.file());
			if (!backup.sha256().equals(sha256(saved))) {
				logger.error("qps monitor backup {} no longer matches its checksum", backup.file());
				return Restore.WRITE_BACK_FAILED;
			}
			String disk = currentSha256(main);
			if (!backup.sha256().equals(disk)) {
				if (!writtenSha256.equals(disk)) {
					return Restore.SKIPPED;
				}
				Swap swap = swapIn(main, saved, beforeRestore, () -> writtenSha256.equals(currentSha256(main)));
				if (swap == Swap.CHANGED) {
					return Restore.SKIPPED;
				}
				if (swap != Swap.MOVED) {
					logger.error("qps monitor could not write the backup back to {}: {}", main, swap);
					return Restore.WRITE_BACK_FAILED;
				}
				if (!backup.sha256().equals(currentSha256(main))) {
					logger.error("qps monitor restored {} does not match the backup checksum", main);
					return Restore.WRITE_BACK_FAILED;
				}
			}
		} catch (IOException | RuntimeException e) {
			logger.error("qps monitor could not write the backup back to {}: {}", main, e.getClass().getSimpleName());
			return Restore.WRITE_BACK_FAILED;
		}
		if (!nginxOk(target, token, "-t", "-c", target.nginxPath())
				|| !nginxOk(target, token, "-s", "reload", "-c", target.nginxPath())) {
			return Restore.RELOAD_FAILED;
		}
		return Restore.DONE;
	}

	/** 讀不到時回 null */
	private static String currentSha256(Path file) {
		try {
			return sha256(Files.readAllBytes(file));
		} catch (IOException e) {
			return null;
		}
	}

	/**
	 * 在 verifyWindowMs 內每 verifyIntervalMs 輪詢一次：200、token 相符且能解析才算成功。
	 * 等待時被中斷就回 false，並記在 interruptedDuringTransaction
	 */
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
				interruptedDuringTransaction = true;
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
		String path = settingService.get("nginxPath");
		String exe = settingService.get("nginxExe");
		String dir = settingService.get("nginxDir");
		if (StrUtil.isEmpty(path) || StrUtil.isEmpty(exe)) {
			return null;
		}
		path = checkedPath(Kind.CONF, "nginxPath", path);
		exe = checkedPath(Kind.EXE, "nginxExe", exe);
		dir = checkedPath(Kind.DIR, "nginxDir", StrUtil.nullToEmpty(dir));
		if (path == null || exe == null || dir == null) {
			return null;
		}
		try {
			if (!Files.isRegularFile(Path.of(path))) {
				return null;
			}
		} catch (RuntimeException e) {
			return null;
		}
		return new Target(path, exe, dir.isEmpty() ? null : dir);
	}

	private String checkedPath(Kind kind, String key, String raw) {
		String checked = NginxPathGuard.check(kind, raw).orElse(null);
		if (checked == null) {
			logger.warn("{} is not a safe nginx path, skip qps apply", key);
			return null;
		}
		return ToolUtils.handlePath(checked);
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

	/** 執行 nginx 指令；exit code 不是 0 時把遮掉 token 並截斷的輸出記成 warn */
	private boolean nginxOk(Target target, String token, String... args) {
		CommandRunner.Result result = nginx(target, args);
		if (ok(result)) {
			return true;
		}
		if (result != null) {
			logger.warn("qps monitor command nginx {} exited with {}: {}", String.join(" ", args), result.exitCode(),
					maskOutput(result.output(), token));
		}
		return false;
	}

	/** 把輸出裡的 token 換成 ***，再截斷到 MAX_LOGGED_OUTPUT 字元；null 回空字串 */
	static String maskOutput(String output, String token) {
		if (output == null) {
			return "";
		}
		String masked = StrUtil.isEmpty(token) ? output : output.replace(token, MASK);
		return masked.length() <= MAX_LOGGED_OUTPUT ? masked : masked.substring(0, MAX_LOGGED_OUTPUT) + "...(truncated)";
	}

	/**
	 * 含監控區塊的產生結果（with）與不含的（without）是否只差 QpsMonitorConf.render 產生的那一段；
	 * 規則見 compareBuilds
	 */
	static boolean onlyMonitorBlockDiffers(ConfExt with, ConfExt without, QpsMonitorConf.Endpoint endpoint) {
		return compareBuilds(with, without, endpoint).kind() == MismatchKind.NONE;
	}

	/** 候選比對的不符種類：NONE 只差監控區塊，INCOMPLETE 產生結果或端點缺漏，FILES 分檔清單不同，MAIN 主檔在監控區塊以外有差異 */
	enum MismatchKind {
		NONE, INCOMPLETE, FILES, MAIN
	}

	/** 候選比對結果；detail 只含分檔名稱或行號，line 是 MAIN 時第一個差異的行號（從 1 起），其餘為 0 */
	record Mismatch(MismatchKind kind, String detail, int line) {
	}

	/**
	 * 比對 with 與 without：分檔的筆數、順序、名稱與內容要逐一相同；with 主檔（正規化換行）裡 QpsMonitorConf.render 的那一段
	 * 只出現一次，首行前與結尾 } 前是同一段 http 層縮排、自成數行，去掉這幾行後與 without 主檔完全相同。
	 * 區塊有無 CrowdSec 略過設定的兩種寫法都接受。主檔不符時，找得到區塊就比對去掉區塊後的內容，
	 * 找不到就比對整份主檔，回傳第一個不同的行號。
	 */
	static Mismatch compareBuilds(ConfExt with, ConfExt without, QpsMonitorConf.Endpoint endpoint) {
		if (with == null || without == null || with.getConf() == null || without.getConf() == null || endpoint == null) {
			return new Mismatch(MismatchKind.INCOMPLETE, "a build or the endpoint is missing", 0);
		}
		String files = fileDifference(with.getFileList(), without.getFileList());
		if (files != null) {
			return new Mismatch(MismatchKind.FILES, files, 0);
		}
		String withConf = normalize(with.getConf());
		String withoutConf = normalize(without.getConf());
		Mismatch outside = null;
		for (boolean crowdSec : new boolean[] { false, true }) {
			String rendered = QpsMonitorConf.render(endpoint.port(), endpoint.token(), crowdSec);
			String body = rendered.substring(0, rendered.length() - 1);
			int at = withConf.indexOf(body);
			if (at < 0 || withConf.indexOf(body, at + 1) >= 0) {
				continue;
			}
			int lineStart = withConf.lastIndexOf('\n', at) + 1;
			String indent = withConf.substring(lineStart, at);
			if (indent.chars().anyMatch(ch -> ch != ' ' && ch != '\t')) {
				continue;
			}
			String closing = indent + "}\n";
			int end = at + body.length();
			if (!withConf.startsWith(closing, end)) {
				continue;
			}
			String stripped = withConf.substring(0, lineStart) + withConf.substring(end + closing.length());
			if (stripped.equals(withoutConf)) {
				return new Mismatch(MismatchKind.NONE, "", 0);
			}
			if (outside == null) {
				int line = firstDifferentLine(stripped, withoutConf);
				outside = new Mismatch(MismatchKind.MAIN, "outside the monitor block, first difference at line " + line, line);
			}
		}
		if (outside != null) {
			return outside;
		}
		int line = firstDifferentLine(withConf, withoutConf);
		return new Mismatch(MismatchKind.MAIN, "monitor block not found as a single http-level block, first difference at line " + line,
				line);
	}

	/**
	 * 兩份分檔清單相同（筆數、順序、名稱與內容）時回 null；不同時回只含檔名的說明：
	 * 只在 with 或只在 without 的檔名、同名但內容不同的檔名，三者皆無時表示順序或重複項不同。null 清單視為空清單
	 */
	private static String fileDifference(List<ConfFile> with, List<ConfFile> without) {
		List<ConfFile> left = with == null ? List.of() : with;
		List<ConfFile> right = without == null ? List.of() : without;
		if (sameFiles(left, right)) {
			return null;
		}
		Map<String, String> leftFiles = byName(left);
		Map<String, String> rightFiles = byName(right);
		List<String> onlyWith = new ArrayList<>();
		List<String> changed = new ArrayList<>();
		for (Map.Entry<String, String> entry : leftFiles.entrySet()) {
			if (!rightFiles.containsKey(entry.getKey())) {
				onlyWith.add(entry.getKey());
			} else if (!Objects.equals(entry.getValue(), rightFiles.get(entry.getKey()))) {
				changed.add(entry.getKey());
			}
		}
		List<String> onlyWithout = new ArrayList<>();
		for (String name : rightFiles.keySet()) {
			if (!leftFiles.containsKey(name)) {
				onlyWithout.add(name);
			}
		}
		List<String> parts = new ArrayList<>();
		if (!onlyWith.isEmpty()) {
			parts.add("only with block: " + onlyWith);
		}
		if (!onlyWithout.isEmpty()) {
			parts.add("only without block: " + onlyWithout);
		}
		if (!changed.isEmpty()) {
			parts.add("content differs: " + changed);
		}
		return parts.isEmpty() ? "file order or duplicate names differ" : String.join("; ", parts);
	}

	/** 兩份分檔清單的筆數、順序、名稱與內容都相同 */
	private static boolean sameFiles(List<ConfFile> left, List<ConfFile> right) {
		if (left.size() != right.size()) {
			return false;
		}
		for (int i = 0; i < left.size(); i++) {
			ConfFile x = left.get(i);
			ConfFile y = right.get(i);
			if (x == null || y == null || !Objects.equals(x.getName(), y.getName()) || !Objects.equals(x.getConf(), y.getConf())) {
				return false;
			}
		}
		return true;
	}

	/** 檔名對內容；同名只取第一筆，null 項目與 null 檔名記成 "(unnamed)" */
	private static Map<String, String> byName(List<ConfFile> files) {
		Map<String, String> map = new LinkedHashMap<>();
		for (ConfFile file : files) {
			String name = file == null || file.getName() == null ? "(unnamed)" : file.getName();
			map.putIfAbsent(name, file == null ? null : file.getConf());
		}
		return map;
	}

	/** 第一個不同的行號（從 1 起）；兩者相同時回 0 */
	static int firstDifferentLine(String a, String b) {
		String[] left = a.split("\n", -1);
		String[] right = b.split("\n", -1);
		int common = Math.min(left.length, right.length);
		for (int i = 0; i < common; i++) {
			if (!left[i].equals(right[i])) {
				return i + 1;
			}
		}
		return left.length == right.length ? 0 : common + 1;
	}

	/**
	 * 候選比對不符的 key 與上一次記下的不同時回 true 並記下，相同時回 false；
	 * key 為 null 時清掉記錄並回 false。只在持有 ConfWriteLock 時呼叫
	 */
	boolean shouldWarnMismatch(String key) {
		if (key == null) {
			lastMismatch = null;
			return false;
		}
		if (key.equals(lastMismatch)) {
			return false;
		}
		lastMismatch = key;
		return true;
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

	static void writeAtomically(Path target, byte[] bytes) throws IOException {
		writeAtomically(target, bytes, channel -> channel.force(true));
	}

	/**
	 * 先寫同目錄暫存檔並以 syncer 寫到儲存裝置（失敗時只記 debug、繼續）、套上目標檔的 POSIX 權限，再搬移覆蓋；
	 * 檔案系統不支援原子搬移時改用一般搬移。目標是符號連結時寫到連結指向的實體檔，連結本身保留。擁有者不複製。
	 * 不論結果如何都刪掉暫存檔。
	 */
	static void writeAtomically(Path target, byte[] bytes, Syncer syncer) throws IOException {
		Path file = realFile(target);
		Path tmp = tempFile(file);
		try {
			writeTemp(file, tmp, bytes, syncer);
			moveOver(tmp, file);
		} finally {
			Files.deleteIfExists(tmp);
		}
	}

	/** 目標是符號連結時回連結指向的實體檔，否則回目標本身 */
	private static Path realFile(Path target) throws IOException {
		return Files.isSymbolicLink(target) ? target.toRealPath() : target;
	}

	/** 實體檔同目錄的暫存檔路徑 */
	private static Path tempFile(Path file) {
		return file.resolveSibling(file.getFileName() + TMP_SUFFIX);
	}

	/** 寫入暫存檔並以 syncer 寫到儲存裝置（失敗時只記 debug、繼續），再套上實體檔的 POSIX 權限 */
	private static void writeTemp(Path file, Path tmp, byte[] bytes, Syncer syncer) throws IOException {
		try (FileChannel channel = FileChannel.open(tmp, StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING,
				StandardOpenOption.WRITE)) {
			ByteBuffer buffer = ByteBuffer.wrap(bytes);
			while (buffer.hasRemaining()) {
				channel.write(buffer);
			}
			try {
				syncer.sync(channel);
			} catch (IOException | UnsupportedOperationException e) {
				logger.debug("qps monitor could not sync {}: {}", tmp, e.getClass().getSimpleName());
			}
		}
		copyPosixPermissions(file, tmp);
	}

	/** 把暫存檔搬移覆蓋實體檔；檔案系統不支援原子搬移時改用一般搬移 */
	private static void moveOver(Path tmp, Path file) throws IOException {
		try {
			Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
		} catch (AtomicMoveNotSupportedException e) {
			Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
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
