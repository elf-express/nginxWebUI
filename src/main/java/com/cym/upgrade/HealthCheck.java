package com.cym.upgrade;

import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.util.Collection;
import java.util.function.Supplier;

import com.cym.upgrade.UpgradeProgress.Phase;

/** 這台是否正常（Spec 第 17 項）：容器的 healthcheck、nginxwebui 的版號、nginx 設定檢查與 nginx 有沒有在執行。 */
public class HealthCheck {
	static final Duration LIMIT = Duration.ofSeconds(180);
	private static final Duration INTERVAL = Duration.ofSeconds(3);

	/** 測試換成不真的等的。 */
	interface Pause {
		void sleep(Duration time) throws InterruptedException;
	}

	private final ComposeCommand compose;
	private final BackupStore backups;
	private final Clock clock;
	private final Pause pause;

	HealthCheck(ComposeCommand compose, BackupStore backups, Clock clock, Pause pause) {
		this.compose = compose;
		this.backups = backups;
		this.clock = clock;
		this.pause = pause;
	}

	/** 更換或退回後等到正常為止，最多 180 秒。新版網頁起來後才會重啟 nginx，所以每一項都要重試。 */
	boolean run(BackupStore.Context context, String version) {
		return await(() -> problem(context.services().keySet(), version, context.nginx()));
	}

	/** 主機剛重開機時 postgres 可能比升版服務晚好，還原前先等它能連線，最多也是 180 秒。 */
	boolean databaseReady() {
		return await(compose::databaseProblem);
	}

	private boolean await(Supplier<String> check) {
		long deadline = clock.millis() + LIMIT.toMillis();
		while (true) {
			String problem = check.get();
			if (problem == null) {
				return true;
			}
			long left = deadline - clock.millis();
			if (left <= 0) {
				UpgraderMain.log("not healthy after " + LIMIT.toSeconds() + " seconds: " + problem);
				return false;
			}
			try {
				pause.sleep(left < INTERVAL.toMillis() ? Duration.ofMillis(left) : INTERVAL);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
				return false;
			}
		}
	}

	/** 只查一次，給 status 用。作業進行中照備份裡的服務與這個階段該有的版號，其他時候看現在執行中的服務。 */
	boolean now(UpgradeProgress job) {
		String problem;
		try {
			problem = switch (job.phase) {
				case prepared, rollingBack -> problem(backups.context(job.jobId), false);
				case executing, executed, selfReplacing -> problem(backups.context(job.jobId), true);
				case idle, preparing, done -> problem(compose.running().keySet(), null, backups.nginx(!stoppedBefore(job)));
			};
		} catch (IOException | RuntimeException e) {
			problem = String.valueOf(e.getMessage());
		}
		if (problem != null) {
			UpgraderMain.log("not healthy: " + problem);
		}
		return problem == null;
	}

	/** 剛結束的這次升版之前 nginx 就停著，現在停著也算正常。 */
	private boolean stoppedBefore(UpgradeProgress job) {
		if (job.phase != Phase.done || job.jobId == null) {
			return false;
		}
		try {
			return !backups.context(job.jobId).nginx().running();
		} catch (IOException e) {
			// 沒做成備份，或已經被清掉
			return false;
		}
	}

	private String problem(BackupStore.Context context, boolean replaced) {
		return problem(context.services().keySet(), replaced ? context.to() : context.from(), context.nginx());
	}

	/** 第一個不正常的地方，都正常回 null。version 是 null 就不比版號。 */
	private String problem(Collection<String> services, String version, BackupStore.Nginx nginx) {
		try {
			String web = null;
			for (String service : services) {
				if (service.equals(ComposeCommand.SELF)) {
					continue;
				}
				String container = compose.container(service);
				if (container == null) {
					return service + " is not running";
				}
				String state = compose.state(container);
				// 沒有 healthcheck 的容器只能看有沒有在執行
				if (!state.equals("running healthy") && !state.equals("running") && !state.equals("running none")) {
					return service + " is " + state;
				}
				if (service.equals(ComposeCommand.WEB)) {
					web = container;
				}
			}
			if (web == null) {
				return ComposeCommand.WEB + " is not one of the services";
			}
			if (version != null && !version.equals(compose.runningVersion())) {
				return ComposeCommand.WEB + " is not version " + version;
			}
			if (!nginx.running()) {
				return null;
			}
			// 先檢查設定：設定有錯時 nginx 也起不來，日誌要看得出是哪一種
			if (!compose.nginxAccepts(web, nginx)) {
				return "nginx -t failed";
			}
			return compose.nginxRunning(web) ? null : "nginx is not running";
		} catch (IOException | RuntimeException e) {
			return String.valueOf(e.getMessage());
		}
	}
}
