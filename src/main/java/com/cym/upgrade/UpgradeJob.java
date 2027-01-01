package com.cym.upgrade;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.Supplier;

import com.cym.upgrade.UpgradeProgress.Phase;
import com.cym.upgrade.UpgradeProgress.Result;
import com.cym.upgrade.UpgradeRequest.Op;
import com.cym.utils.ReleaseVersion;

/**
 * 升版作業的狀態。要求先把新階段寫進檔並回應，再由單一背景執行緒做事；兩邊改狀態都要經過 {@link #update}。
 */
public class UpgradeJob {
	private static final Map<Phase, Set<Op>> LEGAL = Map.of(
			Phase.idle, Set.of(Op.prepare, Op.status),
			Phase.preparing, Set.of(Op.status),
			Phase.prepared, Set.of(Op.execute, Op.confirm, Op.rollback, Op.status),
			Phase.executing, Set.of(Op.status),
			Phase.executed, Set.of(Op.confirm, Op.rollback, Op.status),
			Phase.rollingBack, Set.of(Op.status),
			Phase.selfReplacing, Set.of(Op.status),
			Phase.done, Set.of(Op.prepare, Op.status));

	/** 等對方下一個要求的期限（Spec 第 22 項）。 */
	private static final Duration WAIT_LIMIT = Duration.ofMinutes(30);
	private static final int KEPT_BACKUPS = 3;

	private final Path dir;
	private final ComposeCommand compose;
	private final BackupStore backups;
	private final Supplier<String> currentVersion;
	private final Supplier<String> latestRelease;
	private final BooleanSupplier health;
	private final Clock clock;
	private final Executor worker;
	private UpgradeProgress progress;

	/**
	 * @param dir            放進度檔的資料夾
	 * @param compose        這台的 Compose 專案
	 * @param backups        升版前備份
	 * @param currentVersion 執行中的 nginxwebui 版號，查不到回 null
	 * @param latestRelease  GitHub 最新正式版的回應內容，查不到回 null
	 * @param health         這台是否正常（Spec 第 17 項）
	 * @param worker         單一背景執行緒
	 */
	public UpgradeJob(Path dir, ComposeCommand compose, BackupStore backups, Supplier<String> currentVersion, Supplier<String> latestRelease,
			BooleanSupplier health, Clock clock, Executor worker) throws IOException {
		this.dir = dir;
		this.compose = compose;
		this.backups = backups;
		this.currentVersion = currentVersion;
		this.latestRelease = latestRelease;
		this.health = health;
		this.clock = clock;
		this.worker = worker;
		this.progress = UpgradeProgress.read(dir);
	}

	public UpgradeProgress handle(UpgradeRequest request) throws IOException {
		expire();
		if (request.op() == Op.prepare) {
			return prepare(request);
		}
		UpgradeProgress answer = accept(request, null);
		if (request.health() && answer.refused == null) {
			answer.healthy = health.getAsBoolean();
		}
		return answer;
	}

	/** 拒絕的回應：目前進度加上代碼，什麼都不改。 */
	public synchronized UpgradeProgress refuse(String code) {
		UpgradeProgress answer = progress.copy();
		answer.refused = code;
		return answer;
	}

	/** 已備妥太久沒收到下一個要求就中止，沒有動過任何容器。由服務定時呼叫；時間從 updatedAt 算，重啟後照樣算。 */
	synchronized void expire() throws IOException {
		if (progress.phase == Phase.prepared && clock.millis() - progress.updatedAt >= WAIT_LIMIT.toMillis()) {
			update(next -> {
				next.phase = Phase.done;
				next.result = Result.stopped;
				next.reason = "timeout";
			});
		}
	}

	/** 改進度並寫檔；寫檔失敗時記憶體裡的進度也不變。 */
	synchronized UpgradeProgress update(Consumer<UpgradeProgress> change) throws IOException {
		UpgradeProgress next = progress.copy();
		change.accept(next);
		next.updatedAt = clock.millis();
		next.write(dir);
		progress = next;
		return next.copy();
	}

	/** 查版號要連 docker 與 GitHub，不能佔著鎖；查完再檢查一次階段。 */
	private UpgradeProgress prepare(UpgradeRequest request) throws IOException {
		String refused = check(request);
		if (refused == null && (request.version() == null || !UpgradeRequest.VERSION.matcher(request.version()).matches())) {
			refused = "version";
		}
		if (refused != null) {
			return refuse(refused);
		}
		String from = currentVersion.get();
		if (!ReleaseVersion.isNewer(request.version(), from)) {
			return refuse("version");
		}
		ReleaseVersion.Release release = ReleaseVersion.parse(latestRelease.get());
		if (release == null) {
			return refuse("release");
		}
		String tag = release.tagName();
		if (!request.version().equals(tag.startsWith("v") ? tag.substring(1) : tag)) {
			return refuse("version");
		}
		return accept(request, from);
	}

	private synchronized UpgradeProgress accept(UpgradeRequest request, String from) throws IOException {
		String refused = check(request);
		if (refused != null) {
			return refuse(refused);
		}
		boolean replaced = progress.phase == Phase.executed;
		return switch (request.op()) {
			case status -> progress.copy();
			case prepare -> start(next -> {
				next.jobId = request.jobId();
				next.from = from;
				next.to = request.version();
				next.result = null;
				next.failedStep = null;
				next.reason = null;
				next.warnings.clear();
				next.backupPath = null;
				next.phase = Phase.preparing;
			});
			case execute -> start(next -> next.phase = Phase.executing);
			case confirm -> replaced ? start(next -> next.phase = Phase.selfReplacing)
					: finish(progress.to != null && Objects.equals(progress.to, progress.from) ? Result.success : Result.stopped);
			case rollback -> replaced ? start(next -> next.phase = Phase.rollingBack) : finish(Result.stopped);
		};
	}

	/** 不合法時回拒絕代碼，合法回 null。 */
	private synchronized String check(UpgradeRequest request) {
		String jobId = request.jobId();
		if (jobId == null && request.op() != Op.status) {
			return "request";
		}
		if (!LEGAL.get(progress.phase).contains(request.op())) {
			return "phase";
		}
		if (request.op() == Op.prepare) {
			return Objects.equals(jobId, progress.jobId) ? "jobId" : null;
		}
		if (jobId != null && !Objects.equals(jobId, progress.jobId)) {
			return "jobId";
		}
		return request.version() == null || Objects.equals(request.version(), progress.to) ? null : "version";
	}

	private UpgradeProgress finish(Result result) throws IOException {
		return update(next -> {
			next.phase = Phase.done;
			next.result = result;
		});
	}

	/** 進入要背景做事的階段。 */
	private UpgradeProgress start(Consumer<UpgradeProgress> change) throws IOException {
		UpgradeProgress started = update(change);
		worker.execute(() -> work(started));
		return started;
	}

	/** 在背景執行緒做該階段的步驟；E-1013 Task 3、4 接上其他階段。 */
	private void work(UpgradeProgress job) {
		UpgraderMain.log("phase " + job.phase);
		try {
			if (job.phase == Phase.preparing) {
				prepare(job.jobId, job.from, job.to);
			}
		} catch (IOException | RuntimeException e) {
			UpgraderMain.log("phase " + job.phase + " could not be finished: " + e);
		}
	}

	/** 空間 → 映像 → Compose 檔 → 備份，停在已備妥；任何一步失敗就中止，不更換容器。 */
	private void prepare(String jobId, String from, String to) throws IOException {
		String step = "compose";
		String backup;
		try {
			Map<String, ComposeCommand.Running> running = compose.running();
			step = "backup";
			long needed = backups.requiredSpace();
			step = "space";
			if (backups.freeSpace() < needed) {
				throw new IOException(needed + " bytes needed, " + backups.freeSpace() + " available");
			}
			step = "compose";
			Map<String, String> repositories = new LinkedHashMap<>();
			for (Map.Entry<String, ComposeCommand.Running> service : running.entrySet()) {
				repositories.put(service.getKey(), ComposeCommand.repository(service.getValue().image()));
			}
			step = "pull";
			for (String repository : new LinkedHashSet<>(repositories.values())) {
				compose.pull(repository + ":" + to);
			}
			step = "compose";
			compose.requireRevision(repositories.get(ComposeCommand.WEB) + ":" + to);
			step = "pull";
			tagOldImages(running, repositories, from);
			step = "compose";
			for (Map.Entry<String, String> service : repositories.entrySet()) {
				compose.requireImage(running.get(service.getKey()).labels(), service.getKey(), to, service.getValue() + ":" + to);
			}
			step = "backup";
			Map<String, BackupStore.Service> services = new LinkedHashMap<>();
			running.forEach((name, now) -> services.put(name, new BackupStore.Service(repositories.get(name) + ":" + from, now.labels())));
			BackupStore.Nginx nginx = backups.nginx(compose.nginxRunning(running.get(ComposeCommand.WEB).id()));
			backup = backups.create(jobId, new BackupStore.Context(from, to, services, nginx)).toString();
		} catch (IOException | RuntimeException e) {
			UpgraderMain.log("prepare stopped at " + step + ": " + e.getMessage());
			String failed = step;
			update(next -> {
				next.phase = Phase.done;
				next.result = Result.stopped;
				next.failedStep = failed;
				next.reason = failed;
			});
			return;
		}
		try {
			backups.prune(KEPT_BACKUPS);
		} catch (IOException | RuntimeException e) {
			UpgraderMain.log("old backups were not removed: " + e);
		}
		update(next -> {
			next.phase = Phase.prepared;
			next.backupPath = backup;
		});
	}

	/** 退回不靠網路：把正在執行的映像標成舊版號。同名映像只標一次，不讓較舊的升版服務蓋掉 nginxwebui 的。 */
	private void tagOldImages(Map<String, ComposeCommand.Running> running, Map<String, String> repositories, String from) throws IOException {
		Map<String, String> tagged = new LinkedHashMap<>();
		for (Map.Entry<String, ComposeCommand.Running> service : running.entrySet()) {
			String repository = repositories.get(service.getKey());
			String image = service.getValue().imageId();
			String first = tagged.putIfAbsent(repository, image);
			if (first == null) {
				compose.tag(image, repository + ":" + from);
			} else if (!first.equals(image)) {
				UpgraderMain.log(service.getKey() + " runs another build of " + repository + ", it would return to " + from);
			}
		}
	}
}
