package com.cym.upgrade;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.Executor;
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
	private static final String OLD_UPGRADER = "upgraderOld";

	private final Path dir;
	private final ComposeCommand compose;
	private final BackupStore backups;
	private final HealthCheck health;
	private final Supplier<String> currentVersion;
	private final Supplier<String> ownVersion;
	private final Supplier<String> latestRelease;
	private final Clock clock;
	private final Executor worker;
	private UpgradeProgress progress;

	/**
	 * @param dir            放進度檔的資料夾
	 * @param compose        這台的 Compose 專案
	 * @param backups        升版前備份
	 * @param health         這台是否正常（Spec 第 17 項）
	 * @param currentVersion 執行中的 nginxwebui 版號，查不到回 null
	 * @param ownVersion     升版服務自己的版號，查不到回 null
	 * @param latestRelease  GitHub 最新正式版的回應內容，查不到回 null
	 * @param worker         單一背景執行緒
	 */
	public UpgradeJob(Path dir, ComposeCommand compose, BackupStore backups, HealthCheck health, Supplier<String> currentVersion,
			Supplier<String> ownVersion, Supplier<String> latestRelease, Clock clock, Executor worker) throws IOException {
		this.dir = dir;
		this.compose = compose;
		this.backups = backups;
		this.health = health;
		this.currentVersion = currentVersion;
		this.ownVersion = ownVersion;
		this.latestRelease = latestRelease;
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
			answer.healthy = health.now(answer);
		}
		return answer;
	}

	/** 拒絕的回應：目前進度加上代碼，什麼都不改。 */
	public synchronized UpgradeProgress refuse(String code) {
		UpgradeProgress answer = progress.copy();
		answer.refused = code;
		return answer;
	}

	/**
	 * 太久沒收到下一個要求：已備妥的中止，沒有動過任何容器；已更換的保留新版，和收到確認一樣收尾。
	 * 由服務定時呼叫；時間從 updatedAt 算，重啟後照樣算。
	 */
	synchronized void expire() throws IOException {
		if (clock.millis() - progress.updatedAt < WAIT_LIMIT.toMillis()) {
			return;
		}
		if (progress.phase == Phase.prepared) {
			update(next -> {
				next.phase = Phase.done;
				next.result = Result.stopped;
				next.reason = "timeout";
			});
		} else if (progress.phase == Phase.executed) {
			start(next -> {
				next.phase = Phase.selfReplacing;
				next.warnings.add("confirmTimeout");
			});
		}
	}

	/** 服務開始聽之後呼叫一次，接續上次沒做完的（Spec 第 22 項）；要花時間的放背景。 */
	synchronized void resume() throws IOException {
		switch (progress.phase) {
			case preparing -> update(next -> {
				next.phase = Phase.done;
				next.result = Result.stopped;
				next.reason = "interrupted";
			});
			case executing, rollingBack, selfReplacing -> {
				UpgradeProgress job = progress.copy();
				worker.execute(() -> work(job, true));
			}
			case done -> {
				// 新版的升版服務寫了完成之後才被換回舊版
				if (progress.result == Result.success && !progress.warnings.contains(OLD_UPGRADER) && ReleaseVersion.isNewer(progress.to, ownVersion.get())) {
					update(next -> next.warnings.add(OLD_UPGRADER));
				}
			}
			default -> {
			}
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
		worker.execute(() -> work(started, false));
		return started;
	}

	/** 在背景執行緒做該階段的步驟；resumed 是升版服務重啟後接著做。 */
	private void work(UpgradeProgress job, boolean resumed) {
		UpgraderMain.log("phase " + job.phase + (resumed ? ", resumed" : ""));
		try {
			switch (job.phase) {
				case preparing -> prepare(job.jobId, job.from, job.to);
				case executing -> execute(job.jobId, resumed);
				case rollingBack -> rollBack(job.jobId);
				case selfReplacing -> replaceSelf(job.jobId, resumed);
				default -> {
				}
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
			BackupStore.Nginx nginx = nginx(running.get(ComposeCommand.WEB).id());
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
		update(next -> {
			next.phase = Phase.prepared;
			next.backupPath = backup;
		});
		// 新的備份記進進度檔後才刪舊的
		try {
			backups.prune(KEPT_BACKUPS);
		} catch (IOException | RuntimeException e) {
			UpgraderMain.log("old backups were not removed: " + e);
		}
	}

	/** 路徑設定過不了 nginxWebUI 的檢查時，換容器後它不會啟動 nginx，所以不能要求 nginx 在執行。 */
	private BackupStore.Nginx nginx(String web) throws IOException {
		BackupStore.Nginx nginx = backups.nginx(compose.nginxRunning(web));
		if (nginx.running() && !compose.nginxRestarts(web, nginx)) {
			UpgraderMain.log("nginxWebUI will not restart nginx with the current path settings, nginx is not checked");
			return new BackupStore.Nginx(false, nginx.exe(), nginx.conf(), nginx.dir());
		}
		return nginx;
	}

	/** 換掉升版前在執行的服務（自己除外），正常後等確認；任何一步失敗就退回。重啟後接著做時不再更換，只看換好了沒有。 */
	private void execute(String jobId, boolean resumed) throws IOException {
		BackupStore.Context context;
		try {
			context = backups.context(jobId);
		} catch (IOException e) {
			UpgraderMain.log("the backup cannot be read, no container is touched: " + e.getMessage());
			fail(jobId, "replace", "backup");
			return;
		}
		String step = resumed ? "health" : "replace";
		String reason = resumed ? "interrupted" : "start";
		try {
			if (resumed) {
				compose.finishThrowaways();
			} else {
				compose.replace(labels(context), context.to());
				step = "health";
				reason = "health";
			}
			if (!health.run(context, context.to())) {
				throw new IOException("the new version is not healthy");
			}
			if (resumed) {
				requireReplaced(context);
			}
		} catch (IOException | RuntimeException e) {
			UpgraderMain.log("execute failed at " + step + ": " + e.getMessage());
			String failed = step;
			String code = reason;
			start(next -> {
				next.phase = Phase.rollingBack;
				next.failedStep = failed;
				next.reason = code;
			});
			return;
		}
		update(next -> next.phase = Phase.executed);
	}

	/** 更換到一半就中斷時，可能只有一部分服務是新版。 */
	private void requireReplaced(BackupStore.Context context) throws IOException {
		Map<String, ComposeCommand.Running> running = compose.running();
		for (Map.Entry<String, BackupStore.Service> service : context.services().entrySet()) {
			String image = ComposeCommand.repository(service.getValue().image()) + ":" + context.to();
			if (!service.getKey().equals(ComposeCommand.SELF)
					&& (!running.containsKey(service.getKey()) || !image.equals(running.get(service.getKey()).image()))) {
				throw new IOException(service.getKey() + " was not replaced");
			}
		}
	}

	/**
	 * 回到升版前：停容器 → 還原資料庫與設定 → 起舊映像 → 確認正常 → 寫 .env → 刪掉換下來的。
	 * 每一步都可以重做；失敗就停在那裡，現場與備份都留著。.env 沒寫好也算失敗，否則下次啟動又是壞掉的新版。
	 */
	private void rollBack(String jobId) throws IOException {
		try {
			BackupStore.Context context = backups.context(jobId);
			compose.finishThrowaways();
			if (!backups.restored(jobId)) {
				compose.stop(context.services().keySet());
				if (!health.databaseReady()) {
					throw new IOException("the database is not ready");
				}
				backups.restore(jobId);
			}
			compose.replace(labels(context), context.from());
			if (!health.run(context, context.from())) {
				throw new IOException("the old version is not healthy");
			}
			writeEnv(context, context.from());
		} catch (IOException | RuntimeException e) {
			UpgraderMain.log("the rollback failed: " + e.getMessage());
			fail(jobId, "rollback", "rollback");
			return;
		}
		try {
			backups.removeReplaced(jobId);
		} catch (IOException | RuntimeException e) {
			UpgraderMain.log("the replaced database and settings were not removed: " + e);
		}
		finish(Result.rolledBack);
	}

	private void fail(String jobId, String step, String reason) throws IOException {
		String backup = backups.folder(jobId).toString();
		update(next -> {
			next.phase = Phase.done;
			next.result = Result.failed;
			next.failedStep = step;
			next.reason = reason;
			next.backupPath = backup;
		});
	}

	/** 先寫 .env 再換自己。這時新版已在執行，失敗都只是警告（Spec 第 16 項）。重啟後接著做時只補寫 .env。 */
	private void replaceSelf(String jobId, boolean resumed) throws IOException {
		boolean failed = false;
		try {
			BackupStore.Context context = backups.context(jobId);
			writeEnv(context, context.to());
			if (!resumed) {
				compose.replaceSelf(context.services().get(ComposeCommand.SELF).labels(), context.to(), context.from());
			}
		} catch (IOException | RuntimeException e) {
			UpgraderMain.log("the upgrader was not replaced: " + e.getMessage());
			failed = true;
		}
		finishSelfReplacing(failed);
	}

	private void finishSelfReplacing(boolean failed) throws IOException {
		String own = ownVersion.get();
		update(next -> {
			if (failed || own == null || !own.equals(next.to)) {
				next.warnings.add(OLD_UPGRADER);
			}
			next.phase = Phase.done;
			next.result = Result.success;
		});
	}

	/** 之後手動 docker compose up 也用這個版號；各服務用的 env 檔不同時每一組都寫。 */
	private void writeEnv(BackupStore.Context context, String version) throws IOException {
		Set<List<String>> written = new HashSet<>();
		for (ComposeCommand.ContainerLabels labels : labels(context).values()) {
			if (written.add(labels.envTargets())) {
				compose.setVersion(labels, version);
			}
		}
	}

	private static Map<String, ComposeCommand.ContainerLabels> labels(BackupStore.Context context) {
		Map<String, ComposeCommand.ContainerLabels> labels = new LinkedHashMap<>();
		context.services().forEach((name, service) -> labels.put(name, service.labels()));
		return labels;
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
