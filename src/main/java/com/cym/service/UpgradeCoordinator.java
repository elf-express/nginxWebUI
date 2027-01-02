package com.cym.service;

import java.io.IOException;
import java.net.ConnectException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.LongSupplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Init;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.VersionConfig;
import com.cym.model.Admin;
import com.cym.model.Version;
import com.cym.upgrade.UpgradeClient;
import com.cym.upgrade.UpgradeProgress;
import com.cym.upgrade.UpgradeProgress.Phase;
import com.cym.upgrade.UpgradeProgress.Result;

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

	private UpgradeClient client;
	/** 目前時間（毫秒）；測試會換掉 */
	private LongSupplier clock = System::currentTimeMillis;

	/** web.json 的內容。step 是最後送出的要求；logged 是操作記錄寫過了沒有 */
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
	 */
	public synchronized String start(Admin admin, String version) throws Refused {
		String busy = busy();
		if (busy != null) {
			throw new Refused(busy);
		}
		// 要在送出前看：socket 檔不在時丟的 SocketException 和送出後斷線是同一個型別，之後就分不開有沒有送出去
		if (!Files.exists(Path.of(upgradeDir, SOCKET))) {
			logger.warn("the upgrader socket is missing");
			throw new Refused("upgradeStr.unreachable");
		}
		String jobId = UUID.randomUUID().toString();
		String previous;
		try {
			previous = read();
			save(new Job(jobId, admin.getName(), versionConfig.currentVersion, version, clock.getAsLong(), "prepare", false));
		} catch (IOException e) {
			logger.error("the upgrade job cannot be saved", e);
			throw new Refused("upgradeStr.startFailed");
		}
		String refused;
		try {
			refused = client.call("prepare", jobId, version, false).refused;
		} catch (ConnectException e) {
			// 連都沒連上，要求沒有送出去
			restore(previous);
			throw new Refused("upgradeStr.unreachable");
		} catch (IOException e) {
			logger.warn("no answer to prepare of job {}: {}", jobId, e.toString());
			return jobId;
		}
		if (refused == null) {
			return jobId;
		}
		logger.warn("the upgrader refused to prepare {}: {}", version, refused);
		restore(previous);
		throw new Refused(switch (refused) {
			case "phase" -> "upgradeStr.running";
			case "version" -> "upgradeStr.versionMismatch";
			case "release" -> "upgradeStr.release";
			default -> "upgradeStr.startFailed";
		});
	}

	/** 有作業進行中、或不知道有沒有時回訊息的鍵，確定沒有才回 null */
	private String busy() {
		try {
			return running() ? "upgradeStr.running" : null;
		} catch (IOException e) {
			logger.warn("the upgrade progress cannot be read: {}", e.toString());
			return "upgradeStr.unreachable";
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

	/** 目前或上一個作業的進度。升版服務還不認得 web.json 的作業時，先當成準備中；過了它可能接受的時間才算沒有開始。 */
	private UpgradeProgress progress() throws IOException {
		Job job = load();
		UpgradeProgress progress = UpgradeProgress.read(Path.of(upgradeDir));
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
			return json == null ? null : Job.parse(json);
		} catch (RuntimeException e) {
			logger.warn("{} is broken and ignored", FILE);
			return null;
		}
	}

	private void save(Job job) throws IOException {
		haService.writeAtomic(file(), job.toJson());
	}

	private void restore(String previous) {
		try {
			if (previous == null) {
				Files.deleteIfExists(file());
			} else {
				haService.writeAtomic(file(), previous);
			}
		} catch (IOException e) {
			// 留下的作業過了 ACCEPT_LIMIT_MS 會變成沒有開始
			logger.error("the refused upgrade job cannot be removed", e);
		}
	}
}
