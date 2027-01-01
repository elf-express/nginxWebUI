package com.cym.upgrade;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Clock;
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

	private final Path dir;
	private final DockerCli docker;
	private final Supplier<String> currentVersion;
	private final Supplier<String> latestRelease;
	private final BooleanSupplier health;
	private final Clock clock;
	private final Executor worker;
	private UpgradeProgress progress;

	/**
	 * @param dir            放進度檔的資料夾
	 * @param currentVersion 執行中的 nginxwebui 版號，查不到回 null
	 * @param latestRelease  GitHub 最新正式版的回應內容，查不到回 null
	 * @param health         這台是否正常（Spec 第 17 項）
	 * @param worker         單一背景執行緒
	 */
	public UpgradeJob(Path dir, DockerCli docker, Supplier<String> currentVersion, Supplier<String> latestRelease, BooleanSupplier health, Clock clock,
			Executor worker) throws IOException {
		this.dir = dir;
		this.docker = docker;
		this.currentVersion = currentVersion;
		this.latestRelease = latestRelease;
		this.health = health;
		this.clock = clock;
		this.worker = worker;
		this.progress = UpgradeProgress.read(dir);
	}

	public UpgradeProgress handle(UpgradeRequest request) throws IOException {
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
		worker.execute(() -> work(started.phase));
		return started;
	}

	/** 在背景執行緒做該階段的步驟；E-1013 Task 2–4 接上各階段。 */
	private void work(Phase phase) {
		UpgraderMain.log("phase " + phase);
	}
}
