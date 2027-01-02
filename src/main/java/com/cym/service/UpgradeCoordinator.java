package com.cym.service;

import java.io.IOException;
import java.net.ConnectException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.LongSupplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Init;
import org.noear.solon.annotation.Inject;
import org.noear.solon.scheduling.annotation.Scheduled;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.VersionConfig;
import com.cym.model.Admin;
import com.cym.model.Version;
import com.cym.upgrade.UpgradeClient;
import com.cym.upgrade.UpgradeProgress;
import com.cym.upgrade.UpgradeProgress.Phase;
import com.cym.upgrade.UpgradeProgress.Result;

import cn.hutool.core.date.DateUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** 線上升版（E-1014）：呼叫升版服務，並把作業記在 web.json，容器換掉之後仍接得回來。 */
@Component
public class UpgradeCoordinator {
	private static final Logger logger = LoggerFactory.getLogger(UpgradeCoordinator.class);

	static final String FILE = "web.json";
	/** 升版服務的 socket，和 UpgradeClient 用的是同一個 */
	private static final String SOCKET = "upgrader.sock";
	/** 送出準備之後，升版服務最久多久內還可能接受：要先問 docker 兩次（各最多 1 分鐘）與 GitHub */
	private static final long ACCEPT_LIMIT_MS = Duration.ofMinutes(5).toMillis();

	/** 部署標記，由 Compose 檔寫入；升版服務暫時連不到時仍是 true */
	@Inject("${project.upgraderInstalled:false}")
	boolean installed;
	@Inject("${project.upgradeDir:/upgrade}")
	String upgradeDir;
	@Inject
	HaService haService;
	@Inject
	VersionConfig versionConfig;
	@Inject
	OperateLogService operateLogService;
	@Inject
	UpgradeLock upgradeLock;

	private UpgradeClient client;
	/** 目前時間（毫秒）；測試會換掉 */
	private LongSupplier clock = System::currentTimeMillis;
	private final AtomicBoolean ticking = new AtomicBoolean();
	/** 上一輪推進失敗的原因，成功時是 null；只在取得 ticking 時存取 */
	private String problem;
	/** 操作記錄已經寫進資料庫的作業；web.json 一直存不了時，不能每一輪都再寫一筆 */
	private String loggedJobId;
	/** 已記過 web.json 壞掉；tick 每 2 秒讀一次，不能每次都記 */
	private volatile boolean brokenLogged;

	/** web.json 的內容，寫入都要拿著這個物件的鎖。step 是最後送出的要求；logged 是操作記錄寫過了沒有 */
	record Job(String jobId, String admin, String from, String to, long startedAt, String step, boolean logged) {
		String toJson() {
			return new JSONObject().set("jobId", jobId).set("admin", admin).set("from", from).set("to", to).set("startedAt", startedAt)
					.set("step", step).set("logged", logged).toString();
		}

		static Job parse(String json) {
			JSONObject object = JSONUtil.parseObj(json);
			if (object.getStr("jobId") == null) {
				throw new IllegalArgumentException("no jobId");
			}
			return new Job(object.getStr("jobId"), object.getStr("admin"), object.getStr("from"), object.getStr("to"),
					object.getLong("startedAt", 0L), object.getStr("step"), object.getBool("logged", false));
		}

		Job withStep(String step) {
			return new Job(jobId, admin, from, to, startedAt, step, logged);
		}

		Job asLogged() {
			return new Job(jobId, admin, from, to, startedAt, step, true);
		}
	}

	/** 沒有開始升版；messageKey 是給使用者的訊息 */
	public static class Refused extends Exception {
		public final String messageKey;

		Refused(String messageKey) {
			super(messageKey, null, false, false);
			this.messageKey = messageKey;
		}
	}

	@Init
	void init() {
		client = new UpgradeClient(Path.of(upgradeDir));
		// 重啟後在開始收請求前就要鎖好；讀不到就當成進行中，之後由 tick 更新
		upgradeLock.setRunning(installed);
		try {
			updateLock();
		} catch (IOException | RuntimeException e) {
			logger.warn("the upgrade progress cannot be read, configuration changes are refused: {}", e.toString());
		}
	}

	/** 依進度更新寫入鎖，讀不到時維持原狀。和 {@link #reserve} 用同一個鎖，才不會拿存檔前讀到的結果蓋掉它。 */
	private synchronized void updateLock() throws IOException {
		upgradeLock.setRunning(installed && running());
	}

	/** 驗密碼之前的檢查，可以開始時回 null，否則回訊息的鍵 */
	public String check(String version) {
		if (!installed) {
			return "upgradeStr.notInstalled";
		}
		if (haService.load() != null) {
			return "upgradeStr.haNotReady";
		}
		String busy = busy();
		if (busy != null) {
			return busy;
		}
		try {
			if (working(client.call("status", null, null, false))) {
				return "upgradeStr.running";
			}
		} catch (IOException e) {
			logger.warn("the upgrader does not answer: {}", e.toString());
			return "upgradeStr.unreachable";
		}
		Version latest = versionConfig.getNewVersion();
		if (latest == null) {
			return "upgradeStr.noNewVersion";
		}
		return latest.getVersion().equals(version) ? null : "upgradeStr.versionMismatch";
	}

	/**
	 * 送出準備，回作業編號。先存 web.json 再送：反過來的話，送出後當掉就沒有人知道升版服務已經在做。
	 * 明確被拒絕時還原成上一個作業；送出後沒有收到回應時不知道有沒有被接受，仍算已經開始，之後由 {@link #progress} 判斷。
	 * 準備最久要等 60 秒，所以在鎖外送；web.json 已經存好，這段時間別人開始不了第二個。
	 */
	public String start(Admin admin, String version) throws Refused {
		String jobId = UUID.randomUUID().toString();
		String previous = reserve(jobId, admin, version);
		String refused;
		try {
			refused = client.call("prepare", jobId, version, false).refused;
		} catch (ConnectException e) {
			// 連都沒連上，要求沒有送出去
			restore(jobId, previous);
			throw new Refused("upgradeStr.unreachable");
		} catch (IOException e) {
			logger.warn("no answer to prepare of job {}: {}", jobId, e.toString());
			return jobId;
		}
		if (refused == null) {
			return jobId;
		}
		logger.warn("the upgrader refused to prepare {}: {}", version, refused);
		restore(jobId, previous);
		throw new Refused(switch (refused) {
			case "phase" -> "upgradeStr.running";
			case "version" -> "upgradeStr.versionMismatch";
			case "release" -> "upgradeStr.release";
			default -> "upgradeStr.startFailed";
		});
	}

	/** 確定沒有別的作業後把這一個存進 web.json，回原本的內容 */
	private synchronized String reserve(String jobId, Admin admin, String version) throws Refused {
		String busy = busy();
		if (busy != null) {
			throw new Refused(busy);
		}
		// 要在送出前看：socket 檔不在時丟的 SocketException 和送出後斷線是同一個型別，之後就分不開有沒有送出去
		if (!Files.exists(Path.of(upgradeDir, SOCKET))) {
			logger.warn("the upgrader socket is missing");
			throw new Refused("upgradeStr.unreachable");
		}
		logLast();
		try {
			String previous = read();
			save(new Job(jobId, admin.getName(), versionConfig.currentVersion, version, clock.getAsLong(), "prepare", false));
			upgradeLock.setRunning(true);
			return previous;
		} catch (IOException e) {
			logger.error("the upgrade job cannot be saved", e);
			throw new Refused("upgradeStr.startFailed");
		}
	}

	/** web.json 被新作業蓋掉之前，補寫上一個作業的操作記錄；寫不進去不擋升版 */
	private void logLast() {
		try {
			Job last = load();
			if (last != null) {
				log(last, progress(last));
			}
		} catch (IOException | RuntimeException e) {
			logger.warn("the last upgrade job is not in the operate log", e);
		}
	}

	/** 排程器不等上一輪結束，而一個要求最久等 60 秒，所以自己擋重疊。 */
	@Scheduled(cron = "0/2 * * * * ?")
	public void tick() {
		if (!ticking.compareAndSet(false, true)) {
			return;
		}
		try {
			try {
				advance();
			} finally {
				// 推進失敗或提早結束時也要更新
				updateLock();
			}
			problem = null;
		} catch (IOException | RuntimeException e) {
			// 下一輪再試；同一個原因只記一次
			if (!e.toString().equals(problem)) {
				problem = e.toString();
				logger.warn("the upgrade job cannot go on yet: {}", problem);
			}
		} finally {
			ticking.set(false);
		}
	}

	/** 下一步只看進度檔，所以重啟後照樣接得上。這裡跑得到就代表 nginxWebUI 已經起來，更換完可以直接確認。 */
	private void advance() throws IOException {
		Job job = load();
		if (job == null || job.logged()) {
			return;
		}
		UpgradeProgress progress = progress(job);
		if (!job.jobId().equals(progress.jobId)) {
			return;
		}
		switch (progress.phase) {
			case prepared -> send(job, "execute");
			case executed -> send(job, "confirm");
			case done -> log(job, progress);
			default -> {
			}
		}
	}

	/** 沒送到時階段不會變，下一輪會再送；已經送到的，升版服務用 phase 拒絕，不算錯。 */
	private void send(Job job, String op) throws IOException {
		synchronized (this) {
			Job saved = current(job.jobId());
			if (saved == null) {
				return;
			}
			if (!op.equals(saved.step())) {
				save(saved.withStep(op));
			}
		}
		String refused = client.call(op, job.jobId(), null, false).refused;
		if (refused != null && !refused.equals("phase")) {
			throw new IOException("the upgrader refused to " + op + ": " + refused);
		}
	}

	/** 作業結束後才寫：退回會把資料庫還原成升版前的樣子。先寫資料庫再存檔，中間當掉寧可重複也不漏。 */
	private synchronized void log(Job job, UpgradeProgress progress) throws IOException {
		// 等鎖的期間 start 可能已經補寫過，不能看傳進來的那一份
		Job saved = current(job.jobId());
		if (saved == null || saved.logged()) {
			return;
		}
		if (!saved.jobId().equals(loggedJobId)) {
			long endedAt = progress.updatedAt > 0 ? progress.updatedAt : clock.getAsLong();
			operateLogService.addLog("[Upgrade] from " + saved.from() + ", started " + time(saved.startedAt()),
					"[Upgrade] to " + saved.to() + ", ended " + time(endedAt) + ", result " + progress.result
							+ (progress.reason == null ? "" : ", reason " + progress.reason),
					saved.admin());
			loggedJobId = saved.jobId();
		}
		save(saved.asLogged());
	}

	private static String time(long millis) {
		return DateUtil.formatDateTime(new Date(millis));
	}

	/** 重讀 web.json，已經不是這個作業時回 null */
	private Job current(String jobId) throws IOException {
		Job job = load();
		return job != null && job.jobId().equals(jobId) ? job : null;
	}

	/** 有作業進行中、或不知道有沒有時回訊息的鍵，確定沒有才回 null */
	private String busy() {
		try {
			return running() ? "upgradeStr.running" : null;
		} catch (IOException e) {
			logger.warn("the upgrade progress cannot be read: {}", e.toString());
			return "upgradeStr.statusFailed";
		}
	}

	/** 有沒有作業進行中；進度檔讀不到時丟例外，不當成沒有 */
	public boolean running() throws IOException {
		return working(progress());
	}

	/** 狀態端點的內容，不含跟帳號有關的欄位；只讀檔案，升版服務連不到時照樣查得到 */
	public Map<String, Object> view() throws IOException {
		UpgradeProgress progress = progress();
		Map<String, Object> view = new LinkedHashMap<>();
		view.put("jobId", progress.jobId);
		view.put("state", state(progress));
		view.put("from", progress.from);
		view.put("to", progress.to);
		view.put("steps", steps(progress));
		view.put("reason", progress.reason);
		view.put("warnings", progress.warnings);
		view.put("backupPath", progress.backupPath);
		view.put("nodes", null);
		view.put("syncPaused", false);
		view.put("installed", installed);
		return view;
	}

	/** 目前或上一個作業的進度 */
	private UpgradeProgress progress() throws IOException {
		return progress(load());
	}

	/** 升版服務還不認得 web.json 的作業時，先當成準備中；過了它可能接受的時間才算沒有開始。 */
	private UpgradeProgress progress(Job job) throws IOException {
		UpgradeProgress progress = UpgradeProgress.read(Path.of(upgradeDir));
		if (progress.phase == Phase.done && progress.result == null) {
			// 不知道是怎麼結束的，和檔案壞掉一樣處理
			throw new IOException("the finished upgrade has no result");
		}
		if (job == null || job.jobId().equals(progress.jobId)) {
			return progress;
		}
		boolean expired = clock.getAsLong() - job.startedAt() >= ACCEPT_LIMIT_MS;
		if (expired && working(progress)) {
			return progress;
		}
		UpgradeProgress unknown = new UpgradeProgress();
		unknown.jobId = job.jobId();
		unknown.from = job.from();
		unknown.to = job.to();
		unknown.phase = Phase.preparing;
		if (expired) {
			unknown.phase = Phase.done;
			unknown.result = Result.stopped;
			unknown.reason = "interrupted";
		}
		return unknown;
	}

	private static boolean working(UpgradeProgress progress) {
		return progress.phase != Phase.idle && progress.phase != Phase.done;
	}

	private static String state(UpgradeProgress progress) {
		return working(progress) ? "running" : progress.phase == Phase.idle ? "idle" : progress.result.name();
	}

	/** 升版服務只記階段與失敗的步驟，畫面要的每一步由它們推出來。 */
	private static List<Map<String, Object>> steps(UpgradeProgress progress) {
		List<Map<String, Object>> steps = new ArrayList<>();
		if (progress.phase == Phase.idle) {
			return steps;
		}
		// 退回失敗會蓋掉原本失敗的步驟，只知道升級沒有成功
		boolean rollbackFailed = "rollback".equals(progress.failedStep);
		boolean upgradeFailed = rollbackFailed || "replace".equals(progress.failedStep);
		boolean verifyFailed = "health".equals(progress.failedStep);
		boolean rolledBack = progress.result == Result.rolledBack;
		boolean replaced = progress.phase == Phase.executed || progress.phase == Phase.selfReplacing || progress.phase == Phase.rollingBack
				|| progress.result == Result.success || rolledBack;

		// 備份位置在備妥時才有
		String backup = progress.backupPath != null ? "done" : working(progress) ? "running" : "failed";
		steps.add(step("backup", backup, progress.reason));
		String upgrade = upgradeFailed ? "failed" : replaced || verifyFailed ? "done" : progress.phase == Phase.executing ? "running" : "waiting";
		steps.add(step("upgradeSelf", upgrade, rollbackFailed ? null : progress.reason));
		steps.add(step("verifySelf", verifyFailed ? "failed" : replaced && !upgradeFailed ? "done" : "waiting", progress.reason));
		if (progress.phase == Phase.rollingBack || rolledBack || rollbackFailed) {
			steps.add(step("rollbackSelf", rollbackFailed ? "failed" : rolledBack ? "restored" : "running", progress.reason));
		}
		return steps;
	}

	/** 原因只放在失敗的那一步；單機沒有 node */
	private static Map<String, Object> step(String key, String state, String reason) {
		Map<String, Object> step = new LinkedHashMap<>();
		step.put("key", key);
		step.put("node", null);
		step.put("state", state);
		step.put("message", state.equals("failed") ? reason : null);
		return step;
	}

	private Path file() {
		return Path.of(upgradeDir, FILE);
	}

	/** web.json 的原文，沒有檔案回 null */
	private String read() throws IOException {
		try {
			return Files.readString(file());
		} catch (NoSuchFileException e) {
			return null;
		}
	}

	/** 內容壞掉時當成沒有：有沒有在升版還有進度檔可以看，不能因此永遠不能再升版 */
	private Job load() throws IOException {
		String json = read();
		try {
			Job job = json == null ? null : Job.parse(json);
			brokenLogged = false;
			return job;
		} catch (RuntimeException e) {
			if (!brokenLogged) {
				brokenLogged = true;
				logger.warn("{} is broken and ignored", FILE);
			}
			return null;
		}
	}

	private void save(Job job) throws IOException {
		haService.writeAtomic(file(), job.toJson());
	}

	private synchronized void restore(String jobId, String previous) {
		try {
			if (current(jobId) == null) {
				return;
			}
			if (previous == null) {
				Files.deleteIfExists(file());
			} else {
				haService.writeAtomic(file(), previous);
			}
		} catch (IOException e) {
			// 留下的作業過了 ACCEPT_LIMIT_MS 會變成沒有開始
			logger.error("the refused upgrade job cannot be removed", e);
			return;
		}
		try {
			updateLock();
		} catch (IOException e) {
			// 作業已經還原，只是還不知道能不能解鎖，由下一次 tick 更新
			logger.warn("the upgrade lock cannot be updated yet: {}", e.toString());
		}
	}
}
