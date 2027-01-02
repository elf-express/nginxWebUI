package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.upgrade.UpgradeProgress.Phase;
import com.cym.upgrade.UpgradeProgress.Result;
import com.cym.upgrade.UpgradeRequest.Op;

class UpgradeJobTest {
	static final Clock CLOCK = Clock.fixed(Instant.parse("2027-01-02T00:00:00Z"), ZoneOffset.UTC);
	static final DockerCli NO_DOCKER = command -> {
		throw new AssertionError("unexpected command");
	};
	private static final String LATEST = "{\"tag_name\":\"5.10.23\",\"html_url\":\"https://github.com/elf-express/nginxWebUI/releases/tag/5.10.23\"}";

	/** 每個階段能接受的要求，和接受後的階段。 */
	private static final Map<Phase, Map<Op, Phase>> LEGAL = Map.of(
			Phase.idle, Map.of(Op.prepare, Phase.preparing, Op.status, Phase.idle),
			Phase.preparing, Map.of(Op.status, Phase.preparing),
			Phase.prepared, Map.of(Op.execute, Phase.executing, Op.confirm, Phase.done, Op.rollback, Phase.done, Op.status, Phase.prepared),
			Phase.executing, Map.of(Op.status, Phase.executing),
			Phase.executed, Map.of(Op.confirm, Phase.selfReplacing, Op.rollback, Phase.rollingBack, Op.status, Phase.executed),
			Phase.rollingBack, Map.of(Op.status, Phase.rollingBack),
			Phase.selfReplacing, Map.of(Op.status, Phase.selfReplacing),
			Phase.done, Map.of(Op.prepare, Phase.preparing, Op.status, Phase.done));
	private static final Set<Phase> IN_BACKGROUND = Set.of(Phase.preparing, Phase.executing, Phase.rollingBack, Phase.selfReplacing);

	@TempDir
	Path dir;
	private final List<DockerCli.Command> commands = new ArrayList<>();
	private final List<Runnable> tasks = new ArrayList<>();
	private final Host host = new Host(commands);
	private final Watch clock = new Watch();
	private final Health health = new Health();
	/** 升版服務自己 jar 的版號。 */
	private String own = "5.10.22";

	static List<Arguments> everyPhaseAndOp() {
		List<Arguments> cases = new ArrayList<>();
		for (Phase phase : Phase.values()) {
			for (Op op : Op.values()) {
				cases.add(Arguments.of(phase, op));
			}
		}
		assertEquals(40, cases.size());
		return cases;
	}

	@ParameterizedTest
	@MethodSource("everyPhaseAndOp")
	void acceptsOnlyLegalOps(Phase phase, Op op) throws Exception {
		save(phase, "5.10.22");
		byte[] before = Files.readAllBytes(dir.resolve(UpgradeProgress.FILE));
		Phase next = LEGAL.get(phase).get(op);

		UpgradeProgress answer = job().handle(request(op, op == Op.prepare ? "job-2" : op == Op.status && phase == Phase.idle ? null : "job-1"));

		if (next == null) {
			assertRefused("phase", phase, answer, before);
			return;
		}
		assertNull(answer.refused);
		assertEquals(next, answer.phase);
		assertEquals(next, UpgradeProgress.read(dir).phase);
		assertEquals(op != Op.status && IN_BACKGROUND.contains(next) ? 1 : 0, tasks.size());
		if (op == Op.status) {
			assertArrayEquals(before, Files.readAllBytes(dir.resolve(UpgradeProgress.FILE)));
		}
		if (op != Op.prepare) {
			assertEquals(List.of(), commands);
		}
	}

	@ParameterizedTest
	@MethodSource("everyPhaseAndOp")
	void refusesAnotherJobId(Phase phase, Op op) throws Exception {
		save(phase, "5.10.22");
		byte[] before = Files.readAllBytes(dir.resolve(UpgradeProgress.FILE));
		// prepare 要新的編號，其他要求要目前的編號
		UpgradeProgress answer = job().handle(request(op, op == Op.prepare && phase != Phase.idle ? "job-1" : "other"));
		if (phase == Phase.idle && op == Op.prepare) {
			assertNull(answer.refused);
			return;
		}
		assertRefused(LEGAL.get(phase).containsKey(op) ? "jobId" : "phase", phase, answer, before);
	}

	@Test
	void refusesAnotherVersionWhileAJobIsOpen() throws Exception {
		save(Phase.prepared, "5.10.22");
		byte[] before = Files.readAllBytes(dir.resolve(UpgradeProgress.FILE));
		assertRefused("version", Phase.prepared, job().handle(new UpgradeRequest(Op.execute, "job-1", "5.10.24", false)), before);
		assertNull(job().handle(new UpgradeRequest(Op.execute, "job-1", "5.10.23", false)).refused);
	}

	@Test
	void prepareStartsAFreshRecord() throws Exception {
		UpgradeProgress old = save(Phase.done, "5.10.21");
		old.result = Result.failed;
		old.reason = "rollback";
		old.failedStep = "restore";
		old.backupPath = "/backup/job-1";
		old.warnings.add("upgraderOld");
		old.write(dir);

		job().handle(request(Op.prepare, "job-2"));

		UpgradeProgress now = UpgradeProgress.read(dir);
		assertEquals("job-2", now.jobId);
		assertEquals("5.10.22", now.from);
		assertEquals("5.10.23", now.to);
		assertEquals(CLOCK.millis(), now.updatedAt);
		assertNull(now.result);
		assertNull(now.reason);
		assertNull(now.failedStep);
		assertNull(now.backupPath);
		assertEquals(List.of(), now.warnings);
	}

	@Test
	void endingAPreparedJobNeverTouchesContainers() throws Exception {
		save(Phase.prepared, "5.10.22");
		assertEquals(Result.stopped, job().handle(request(Op.rollback, "job-1")).result);
		save(Phase.prepared, "5.10.22");
		assertEquals(Result.stopped, job().handle(request(Op.confirm, "job-1")).result);
		save(Phase.prepared, "5.10.23");
		assertEquals(Result.success, job().handle(request(Op.confirm, "job-1")).result);
		assertEquals(List.of(), commands);
		assertEquals(List.of(), tasks);
	}

	@Test
	void requestsBuiltWithoutAJobIdAreRefused() throws Exception {
		save(Phase.prepared, "5.10.22");
		byte[] before = Files.readAllBytes(dir.resolve(UpgradeProgress.FILE));
		for (Op op : List.of(Op.prepare, Op.execute, Op.confirm, Op.rollback)) {
			assertRefused("request", Phase.prepared, job().handle(request(op, null)), before);
		}
	}

	@Test
	void confirmWithoutRecordedVersionsIsNotASuccess() throws Exception {
		UpgradeProgress progress = save(Phase.prepared, null);
		assertEquals(Result.stopped, job().handle(request(Op.confirm, "job-1")).result);
		progress.to = null;
		progress.write(dir);
		assertEquals(Result.stopped, job().handle(request(Op.confirm, "job-1")).result);
	}

	@Test
	void statusChecksHealthOnlyWhenAsked() throws Exception {
		UpgradeJob job = job();
		assertNull(job.handle(new UpgradeRequest(Op.status, null, null, false)).healthy);
		assertEquals(0, health.checks);
		assertEquals(Boolean.TRUE, job.handle(new UpgradeRequest(Op.status, null, null, true)).healthy);
		assertEquals(1, health.checks);
	}

	@Test
	void aFailedWriteLeavesTheJobUnchanged() throws Exception {
		save(Phase.prepared, "5.10.22");
		UpgradeJob job = job();
		Files.delete(dir.resolve(UpgradeProgress.FILE));
		Files.createDirectories(dir.resolve(UpgradeProgress.FILE).resolve("child"));
		assertThrows(IOException.class, () -> job.handle(request(Op.execute, "job-1")));
		assertEquals(Phase.prepared, job.handle(request(Op.status, null)).phase);
		assertEquals(List.of(), tasks);
	}

	static List<Arguments> prepareFailures() {
		DockerCli.Result failed = new DockerCli.Result(1, "", "boom");
		return List.of(
				failure("space", "space", host -> host.freeSpace = (2L << 30) + 2000),
				failure("pull", "pull", host -> host.overrides.put("docker pull --quiet " + Host.GUARD_IMAGE, failed)),
				failure("compose file is older", "compose", host -> host.revision = "2"),
				failure("no revision label", "compose", host -> host.revision = ""),
				failure("fixed image", "compose", host -> host.images.put("nginxwebui", Host.WEB_IMAGE + ":5.10.22")),
				failure("fixed image of an optional service", "compose", host -> host.images.put("keepalived", Host.WEB_IMAGE + ":5.10.22")),
				failure("compose file does not load", "compose", host -> host.overrides.put("config --images", failed)),
				failure("pg_dump fails", "backup", host -> host.overrides.put("pg_dump", failed)),
				failure("pg_dump writes nothing", "backup", host -> host.overrides.put("pg_dump", new DockerCli.Result(0, "", ""))),
				failure("unreadable dump", "backup", host -> host.overrides.put("pg_restore -l", failed)),
				failure("tar fails", "backup", host -> host.overrides.put("tar -C", failed)),
				failure("no postgres", "backup", host -> host.images.remove("postgres")));
	}

	private static Arguments failure(String name, String code, Consumer<Host> cause) {
		return Arguments.of(name, code, cause);
	}

	@ParameterizedTest(name = "{0}")
	@MethodSource("prepareFailures")
	void prepareStopsOnEachFailure(String name, String code, Consumer<Host> cause) throws Exception {
		cause.accept(host);

		UpgradeProgress now = prepared();

		assertEquals(Phase.done, now.phase);
		assertEquals(Result.stopped, now.result);
		assertEquals(code, now.reason);
		assertEquals(code, now.failedStep);
		assertNull(now.backupPath);
		assertNoContainerChanged();
		assertEquals(0, Files.list(backup()).count());
	}

	@Test
	void prepareChecksRevisionBeforeBackup() throws Exception {
		assertEquals(Phase.prepared, prepared().phase);
		assertTrue(position("compose-revision") < position("pg_dump"));
		assertTrue(position("config --images nginxwebui") < position("pg_dump"));
		assertTrue(position("docker pull") < position("compose-revision"));

		commands.clear();
		host.revision = "2";
		save(Phase.done, "5.10.22");
		assertEquals("compose", prepared().reason);
		assertTrue(host.lines().stream().noneMatch(line -> line.contains("pg_dump") || line.startsWith("tar ")));
	}

	@Test
	void prepareStopsAtPreparedWithEverythingTheNextStepsNeed() throws Exception {
		UpgradeProgress now = prepared();

		assertEquals(Phase.prepared, now.phase);
		assertNull(now.result);
		assertEquals(backup().resolve("job-2").toString(), now.backupPath);
		assertNoContainerChanged();
		List<String> lines = host.lines();
		assertEquals(List.of("docker pull --quiet " + Host.WEB_IMAGE + ":5.10.23", "docker pull --quiet " + Host.GUARD_IMAGE + ":5.10.23"),
				lines.stream().filter(line -> line.startsWith("docker pull")).toList());
		assertEquals(List.of("docker tag sha256:web " + Host.WEB_IMAGE + ":5.10.22", "docker tag sha256:guard " + Host.GUARD_IMAGE + ":5.10.22"),
				lines.stream().filter(line -> line.startsWith("docker tag")).toList());
		assertEquals(4, lines.stream().filter(line -> line.contains("config --images")).count());

		BackupStore.Context context = backups().context("job-2");
		assertEquals("5.10.22", context.from());
		assertEquals("5.10.23", context.to());
		assertEquals(Set.of("nginxwebui", "keepalived", "crowdsec", "upgrader"), context.services().keySet());
		assertEquals(Host.WEB_IMAGE + ":5.10.22", context.services().get("keepalived").image());
		assertEquals(Host.GUARD_IMAGE + ":5.10.22", context.services().get("crowdsec").image());
		assertEquals(List.of("/srv/my app/docker-compose.yml", "/srv/my app/docker-compose.secrets.yml", "/etc/nwui/extra.yml"),
				context.services().get("nginxwebui").labels().configFiles());
		assertEquals(new BackupStore.Nginx(true, "nginx", "/home/nginxWebUI/nginx.conf", null), context.nginx());
	}

	@Test
	void prepareOnlyHandlesServicesThatAreRunning() throws Exception {
		host.images.remove("keepalived");
		host.images.remove("crowdsec");
		assertEquals(Phase.prepared, prepared().phase);
		assertTrue(host.lines().stream().noneMatch(line -> line.contains(Host.GUARD_IMAGE)));
		assertEquals(Set.of("nginxwebui", "upgrader"), backups().context("job-2").services().keySet());
	}

	@Test
	void anOlderUpgraderDoesNotReplaceTheImageToReturnTo() throws Exception {
		host.overrides.put("upgrader-id", new DockerCli.Result(0, host.answer("docker inspect upgrader-id").replace("sha256:web", "sha256:older"), ""));
		assertEquals(Phase.prepared, prepared().phase);
		assertEquals(1, host.lines().stream().filter(line -> line.startsWith("docker tag") && line.endsWith(Host.WEB_IMAGE + ":5.10.22")).count());
		assertTrue(host.lines().contains("docker tag sha256:web " + Host.WEB_IMAGE + ":5.10.22"));
	}

	@Test
	void nginxThatWasStoppedIsRecorded() throws Exception {
		host.overrides.put("nginxwebui-id ps ", new DockerCli.Result(0, "COMMAND\njava -jar nginxWebUI.jar\n", ""));
		host.overrides.put("nginxPath", new DockerCli.Result(0, "nginxDir=/opt/nginx\n", ""));
		assertEquals(Phase.prepared, prepared().phase);
		assertEquals(new BackupStore.Nginx(false, "nginx", "/home/nginxWebUI/nginx.conf", "/opt/nginx"), backups().context("job-2").nginx());
	}

	@Test
	void nginxThatWillNotBeRestartedIsNotRequired() throws Exception {
		host.overrides.put(" check-nginx nginx /home/nginxWebUI/nginx.conf ", new DockerCli.Result(0, "unusable\n", ""));
		assertEquals(Phase.prepared, prepared().phase);
		assertEquals(new BackupStore.Nginx(false, "nginx", "/home/nginxWebUI/nginx.conf", null), backups().context("job-2").nginx());
	}

	@Test
	void preparedExpiresAfterThirtyMinutes() throws Exception {
		assertEquals(Phase.prepared, prepared().phase);
		commands.clear();
		// 重啟後仍從備妥的時間算
		UpgradeJob job = job();
		clock.advance(Duration.ofMinutes(30).minusMillis(1));
		job.expire();
		assertEquals(Phase.prepared, UpgradeProgress.read(dir).phase);

		clock.advance(Duration.ofMillis(1));
		job.expire();

		UpgradeProgress now = UpgradeProgress.read(dir);
		assertEquals(Phase.done, now.phase);
		assertEquals(Result.stopped, now.result);
		assertEquals("timeout", now.reason);
		assertNull(now.failedStep);
		assertEquals("phase", job.handle(request(Op.execute, "job-2")).refused);
		assertEquals(List.of(), commands);
		assertEquals(List.of(), tasks);
	}

	@Test
	void aLateRequestIsRefusedBeforeTheTimerRuns() throws Exception {
		save(Phase.prepared, "5.10.22");
		UpgradeJob job = job();
		clock.advance(Duration.ofMinutes(30));
		assertEquals("phase", job.handle(request(Op.execute, "job-1")).refused);
		assertEquals("timeout", UpgradeProgress.read(dir).reason);
		assertEquals(List.of(), tasks);
	}

	@Test
	void onlyPreparedExpires() throws Exception {
		for (Phase phase : List.of(Phase.idle, Phase.preparing, Phase.executing, Phase.rollingBack, Phase.selfReplacing, Phase.done)) {
			save(phase, "5.10.22");
			clock.advance(Duration.ofDays(1));
			job().expire();
			assertEquals(phase, UpgradeProgress.read(dir).phase);
			assertNull(UpgradeProgress.read(dir).reason);
		}
	}

	/** 送出準備並跑完背景工作。 */
	private UpgradeProgress prepared() throws IOException {
		assertNull(job().handle(request(Op.prepare, "job-2")).refused);
		tasks.remove(0).run();
		return UpgradeProgress.read(dir);
	}

	private int position(String text) {
		List<String> lines = host.lines();
		for (int i = 0; i < lines.size(); i++) {
			if (lines.get(i).contains(text)) {
				return i;
			}
		}
		return fail("no command with " + text);
	}

	/** 只准讀取、拉映像、標映像，和在一次性容器裡跑 compose config。 */
	private void assertNoContainerChanged() {
		for (String line : host.lines()) {
			assertTrue(List.of("docker ps ", "docker inspect ", "docker exec ", "docker pull ", "docker tag ", "docker image inspect ", "tar ").stream()
					.anyMatch(line::startsWith) || line.matches("docker run --rm .* docker compose .* config --images [a-z]+"), line);
		}
	}

	@Test
	void oldBackupsAreRemovedOnlyAfterTheNewOneIsRecorded() throws Exception {
		BackupStore backups = backups();
		for (String jobId : List.of("a", "b", "c")) {
			backups.create(jobId, new BackupStore.Context("5.10.21", "5.10.22", Map.of(), new BackupStore.Nginx(true, "nginx", "/x.conf", null)));
			clock.advance(Duration.ofMinutes(1));
		}
		assertNull(job().handle(request(Op.prepare, "job-2")).refused);
		Files.delete(dir.resolve(UpgradeProgress.FILE));
		Files.createDirectories(dir.resolve(UpgradeProgress.FILE).resolve("child"));
		tasks.remove(0).run();
		try (var left = Files.list(backup())) {
			assertEquals(List.of("a", "b", "c", "job-2"), left.map(folder -> folder.getFileName().toString()).sorted().toList());
		}
	}

	@Test
	void aBackupThatCannotBeRemovedDoesNotStopTheJob() throws Exception {
		BackupStore backups = backups();
		for (String jobId : List.of("a", "b", "c")) {
			backups.create(jobId, new BackupStore.Context("5.10.21", "5.10.22", Map.of(), new BackupStore.Nginx(true, "nginx", "/x.conf", null)));
			clock.advance(Duration.ofMinutes(1));
		}
		BackupStoreTest.setMode(backup().resolve("a"), "r-x------");
		assertEquals(Phase.prepared, prepared().phase);
		try (var left = Files.list(backup())) {
			left.forEach(folder -> BackupStoreTest.setMode(folder, "rwx------"));
		}
	}

	@Test
	void executeReplacesEveryOtherServiceAndChecksHealth() throws Exception {
		assertEquals(Phase.prepared, prepared().phase);
		commands.clear();
		assertEquals(Phase.executing, job().handle(request(Op.execute, "job-2")).phase);
		assertEquals(List.of(), commands);
		tasks.remove(0).run();

		UpgradeProgress now = UpgradeProgress.read(dir);
		assertEquals(Phase.executed, now.phase);
		assertNull(now.result);
		assertNull(now.failedStep);
		assertEquals(List.of(), tasks);
		List<String> runs = runs();
		assertEquals(1, runs.size());
		assertTrue(runs.get(0).contains(" NGINX_WEBUI_VERSION=5.10.23 "), runs.get(0));
		assertTrue(runs.get(0).endsWith(" up -d --no-deps --pull never nginxwebui keepalived crowdsec"), runs.get(0));
		assertEquals(List.of("5.10.23"), health.waits);
	}

	static List<Arguments> executeFailures() {
		return List.of(
				Arguments.of("replace", "start", (Consumer<UpgradeJobTest>) test -> test.host.overrides.put(" up -d ", new DockerCli.Result(1, "", "boom"))),
				Arguments.of("health", "health", (Consumer<UpgradeJobTest>) test -> test.health.healthy = false));
	}

	@ParameterizedTest(name = "{0}")
	@MethodSource("executeFailures")
	void aFailedReplacementStartsTheRollback(String step, String reason, Consumer<UpgradeJobTest> cause) throws Exception {
		prepared();
		cause.accept(this);
		job().handle(request(Op.execute, "job-2"));
		tasks.remove(0).run();

		UpgradeProgress now = UpgradeProgress.read(dir);
		assertEquals(Phase.rollingBack, now.phase);
		assertEquals(step, now.failedStep);
		assertEquals(reason, now.reason);
		assertNull(now.result);
		assertEquals(backup().resolve("job-2").toString(), now.backupPath);
		assertEquals(1, tasks.size());
	}

	@Test
	void confirmWritesEnvThenReplacesItselfLast() throws Exception {
		executed();
		assertEquals(Phase.selfReplacing, job().handle(request(Op.confirm, "job-2")).phase);
		assertEquals(List.of(), commands);
		// 正常情況下自己在等的時候就被換掉，所以等之前不能先寫完成
		host.before.put("docker wait ", () -> assertEquals(Phase.selfReplacing, readPhase()));
		own = "5.10.23";
		tasks.remove(0).run();

		List<String> runs = runs();
		assertEquals(2, runs.size());
		assertTrue(runs.get(0).endsWith(" set-env /srv/my app/prod.env 5.10.23"), runs.get(0));
		assertTrue(runs.get(1).startsWith("docker run --detach "), runs.get(1));
		assertTrue(runs.get(1).contains(" sh 5.10.23 5.10.22 docker compose "), runs.get(1));
		assertTrue(runs.get(1).endsWith(" upgrader"), runs.get(1));
		assertTrue(position(" set-env ") < position("docker run --detach") && position("docker run --detach") < position("docker wait "));
		assertFinished(List.of());
	}

	@Test
	void theNewUpgraderFinishesTheJobWhenItStarts() throws Exception {
		confirmed();
		own = "5.10.23";
		job().resume();
		assertEquals(List.of(), commands);
		tasks.remove(0).run();
		assertFinished(List.of());
		// 上次可能在寫 .env 之前就中斷，所以一律補寫；不再換自己一次
		assertEquals(1, runs().size());
		assertTrue(runs().get(0).endsWith(" set-env /srv/my app/prod.env 5.10.23"), runs().get(0));
	}

	@Test
	void anUpgraderThatWasPutBackAfterwardsIsAWarning() throws Exception {
		UpgradeProgress finished = save(Phase.done, "5.10.22");
		finished.result = Result.success;
		finished.write(dir);
		own = "5.10.22";
		job().resume();
		assertFinished(List.of("upgraderOld"));
		job().resume();
		assertFinished(List.of("upgraderOld"));

		// 已是新版、之後又手動升過、版號讀不到，都不是舊的；其他結果不管
		for (String version : new String[] { "5.10.23", "5.10.30", null }) {
			finished.write(dir);
			own = version;
			job().resume();
			assertFinished(List.of());
		}
		own = "5.10.22";
		for (Result result : List.of(Result.stopped, Result.rolledBack, Result.failed)) {
			finished.result = result;
			finished.write(dir);
			job().resume();
			assertEquals(List.of(), UpgradeProgress.read(dir).warnings, result.name());
		}
		assertEquals(List.of(), tasks);
	}

	@Test
	void selfReplaceFailureIsAWarning() throws Exception {
		DockerCli.Result failed = new DockerCli.Result(1, "", "boom");
		// 起不了一次性容器；換完發現自己還活著而且是舊版
		for (String command : List.of("docker run --detach", "nothing fails")) {
			executed();
			host.overrides.put(command, failed);
			job().handle(request(Op.confirm, "job-2"));
			tasks.remove(0).run();
			assertFinished(List.of("upgraderOld"));
			reset();
		}
		// .env 沒寫好就不換自己，就算自己剛好已是新版也要提醒
		executed();
		own = "5.10.23";
		host.overrides.put(" set-env ", failed);
		job().handle(request(Op.confirm, "job-2"));
		tasks.remove(0).run();
		assertFinished(List.of("upgraderOld"));
		assertTrue(host.lines().stream().noneMatch(line -> line.contains("--detach")));
		// 退回舊版後由舊版自己寫；版號讀不到也不能說換好了
		for (String version : new String[] { "5.10.22", null }) {
			reset();
			confirmed();
			own = version;
			job().resume();
			tasks.remove(0).run();
			assertFinished(List.of("upgraderOld"));
		}
		// 重啟後 .env 還是寫不進去
		reset();
		confirmed();
		own = "5.10.23";
		host.overrides.put(" set-env ", failed);
		job().resume();
		tasks.remove(0).run();
		assertFinished(List.of("upgraderOld"));
	}

	@Test
	void resumeLeavesTheOtherPhasesAlone() throws Exception {
		for (Phase phase : List.of(Phase.idle, Phase.prepared, Phase.executed, Phase.done)) {
			save(phase, "5.10.22");
			byte[] before = Files.readAllBytes(dir.resolve(UpgradeProgress.FILE));
			job().resume();
			assertArrayEquals(before, Files.readAllBytes(dir.resolve(UpgradeProgress.FILE)), phase.name());
		}
		assertEquals(List.of(), tasks);
	}

	@Test
	void executedExpiresAfterThirtyMinutes() throws Exception {
		executed();
		UpgradeJob job = job();
		clock.advance(Duration.ofMinutes(30).minusMillis(1));
		job.expire();
		assertEquals(Phase.executed, readPhase());
		assertEquals(List.of(), tasks);

		clock.advance(Duration.ofMillis(1));
		job.expire();
		assertEquals(Phase.selfReplacing, readPhase());
		assertEquals("phase", job.handle(request(Op.confirm, "job-2")).refused);
		assertEquals(1, tasks.size());
		own = "5.10.23";
		tasks.remove(0).run();
		assertFinished(List.of("confirmTimeout"));
		assertEquals(2, runs().size());
		assertEquals("phase", job.handle(request(Op.confirm, "job-2")).refused);
		assertEquals("phase", job.handle(request(Op.rollback, "job-2")).refused);
		assertEquals(List.of(), tasks);
	}

	@Test
	void aLateRollbackOfAnExecutedJobIsRefused() throws Exception {
		executed();
		UpgradeJob job = job();
		clock.advance(Duration.ofMinutes(30));
		assertEquals("phase", job.handle(request(Op.rollback, "job-2")).refused);
		assertEquals(List.of("confirmTimeout"), UpgradeProgress.read(dir).warnings);
		assertEquals(1, tasks.size());
	}

	@Test
	void rollbackRestoresThenStartsOldImages() throws Exception {
		World world = new World(dir);
		world.executed();
		world.useTheNewVersion();
		int before = world.events.size();
		assertEquals(Phase.rollingBack, world.send(Op.rollback).phase);
		assertEquals(before, world.events.size());
		world.work();

		List<String> events = world.events.subList(before, world.events.size());
		List<Integer> order = new ArrayList<>();
		for (String step : List.of("docker stop -t 60 nginxwebui-id keepalived-id crowdsec-id", "tar --numeric-owner", "sync -f", "pg_restore --exit-on-error", BackupStore.SWAP,
				BackupStore.OWN + "move-",
				"up -d --no-deps --pull never nginxwebui keepalived crowdsec", "health 5.10.22", "set-env /srv/my app/prod.env 5.10.22", BackupStore.DROP_FAILED)) {
			order.add(java.util.stream.IntStream.range(0, events.size()).filter(i -> events.get(i).contains(step)).findFirst().orElse(-1));
		}
		assertEquals(order.stream().sorted().distinct().toList(), order);
		assertTrue(order.get(0) >= 0, order.toString());
		world.assertRolledBack(null, null);
		// 不連網路
		assertTrue(events.stream().noneMatch(line -> line.startsWith("docker pull")));
	}

	@Test
	void aFailedUpgradeRollsBackByItself() throws Exception {
		for (String step : List.of("replace", "health")) {
			World world = new World(Files.createDirectory(dir.resolve(step)));
			world.prepared();
			world.useTheNewVersion();
			world.newVersionWorks = false;
			world.failUp = step.equals("replace");
			world.send(Op.execute);
			world.work();
			assertEquals(Phase.rollingBack, world.progress().phase);
			world.work();
			world.assertRolledBack(step, step.equals("replace") ? "start" : "health");
		}
	}

	static List<Arguments> rollbackFailures() {
		return List.of(
				Arguments.of("damaged dump", (Breakage) world -> Files.writeString(world.backup().resolve("database.dump"), "damaged")),
				Arguments.of("damaged settings", (Breakage) world -> Files.writeString(world.backup().resolve("settings.tar"), "damaged")),
				Arguments.of("containers do not stop", (Breakage) world -> world.host.overrides.put("docker stop", World.FAILED)),
				Arguments.of("database does not answer", (Breakage) world -> world.databaseReady = false),
				Arguments.of("database cannot be swapped", (Breakage) world -> world.failSwap = true),
				Arguments.of("old version does not start", (Breakage) world -> world.failUp = true),
				Arguments.of("old version is not healthy", (Breakage) world -> world.oldVersionWorks = false),
				Arguments.of("env file is not written", (Breakage) world -> world.host.overrides.put(" set-env ", World.FAILED)));
	}

	interface Breakage {
		void apply(World world) throws IOException;
	}

	@ParameterizedTest(name = "{0}")
	@MethodSource("rollbackFailures")
	void rollbackFailureKeepsTheSceneAndBackupPath(String name, Breakage breakage) throws Exception {
		World world = new World(dir);
		world.executed();
		world.useTheNewVersion();
		breakage.apply(world);
		world.send(Op.rollback);
		world.work();

		UpgradeProgress now = world.progress();
		assertEquals(Phase.done, now.phase);
		assertEquals(Result.failed, now.result);
		assertEquals("rollback", now.failedStep);
		assertEquals("rollback", now.reason);
		assertEquals(world.backup().toString(), now.backupPath);
		assertEquals(List.of(), world.tasks);
		world.assertNothingLost();
		if (!name.startsWith("old version") && !name.startsWith("env file")) {
			assertEquals("NEW", world.databases.get(World.LIVE));
			assertFalse(world.databases.containsValue(""));
			assertEquals(world.newSettings, world.settings());
			// 資料庫與設定沒有都還原之前，不可起舊版
			assertTrue(world.events.stream().noneMatch(line -> line.contains("NGINX_WEBUI_VERSION=5.10.22 ") && line.contains(" up -d ")));
		}
	}

	@Test
	void withoutAReadableBackupNothingIsTouched() throws Exception {
		for (Phase phase : List.of(Phase.executing, Phase.rollingBack)) {
			World world = new World(Files.createDirectory(dir.resolve(phase.name())));
			world.prepared();
			if (phase == Phase.rollingBack) {
				world.send(Op.execute);
				world.work();
			}
			world.send(phase == Phase.executing ? Op.execute : Op.rollback);
			Files.writeString(world.backup().resolve("context.json"), "{");
			int before = world.events.size();
			world.work();
			assertEquals(List.of(), world.events.subList(before, world.events.size()));
			assertEquals(Result.failed, world.progress().result);
			assertEquals(phase == Phase.executing ? "replace/backup" : "rollback/rollback", world.progress().failedStep + "/" + world.progress().reason);
			assertEquals(world.backup().toString(), world.progress().backupPath);
			assertEquals(List.of(), world.tasks);
		}
	}

	@Test
	void rollbackOnPreparedOnlyUnlocks() throws Exception {
		World world = new World(dir);
		world.prepared();
		int before = world.events.size();
		UpgradeProgress answer = world.send(Op.rollback);
		assertEquals(Phase.done, answer.phase);
		assertEquals(Result.stopped, answer.result);
		assertNull(answer.failedStep);
		assertNull(answer.reason);
		assertEquals(before, world.events.size());
		assertEquals(List.of(), world.tasks);
		assertEquals(Set.of(World.LIVE), world.databases.keySet());
		// 解除鎖定後可以再開始
		world.job = "job-2";
		world.prepared();
	}

	@Test
	void everythingIsRefusedWhileRollingBack() throws Exception {
		World world = new World(dir);
		world.executed();
		world.send(Op.rollback);
		for (Op op : List.of(Op.prepare, Op.execute, Op.confirm, Op.rollback)) {
			assertEquals("phase", world.send(op).refused, op.name());
		}
		assertEquals(1, world.tasks.size());
	}

	static List<Arguments> interruptedPhases() {
		return List.of(
				Arguments.of("preparing", "done/stopped/null/interrupted"),
				Arguments.of("executing, replaced", "executed/null/null/null"),
				Arguments.of("executing, not healthy", "done/rolledBack/health/interrupted"),
				Arguments.of("executing, half replaced", "done/rolledBack/health/interrupted"),
				Arguments.of("executing, nothing replaced", "done/rolledBack/health/interrupted"),
				Arguments.of("rollingBack", "done/rolledBack/null/null"),
				Arguments.of("selfReplacing", "done/success/null/null"));
	}

	@ParameterizedTest(name = "{0}")
	@MethodSource("interruptedPhases")
	void restartResumesByPhase(String name, String expected) throws Exception {
		World world = new World(dir);
		if (name.equals("preparing")) {
			world.send(Op.prepare);
		} else if (name.startsWith("executing")) {
			world.prepared();
			world.send(Op.execute);
			if (!name.endsWith("nothing replaced")) {
				world.replace(name.endsWith("half replaced") ? List.of("nginxwebui") : List.of("nginxwebui", "keepalived", "crowdsec"));
				world.useTheNewVersion();
			}
			world.newVersionWorks = !name.endsWith("not healthy");
		} else {
			world.executed();
			world.useTheNewVersion();
			world.send(name.equals("rollingBack") ? Op.rollback : Op.confirm);
			world.own = name.equals("selfReplacing") ? "5.10.23" : world.own;
		}
		world.tasks.clear();
		world.clock.advance(Duration.ofMinutes(20));
		int before = world.events.size();

		world.job().resume();
		// 不擋住 socket：要花時間的都在背景
		assertEquals(before, world.events.size());
		while (!world.tasks.isEmpty()) {
			world.work();
		}

		UpgradeProgress now = world.progress();
		assertEquals(expected, now.phase + "/" + now.result + "/" + now.failedStep + "/" + now.reason);
		assertEquals(List.of(), now.warnings);
		if (now.result == Result.rolledBack) {
			assertEquals("5.10.22", world.env);
			assertEquals(Map.of(World.LIVE, "OLD"), world.databases);
			assertEquals(world.oldSettings, world.settings());
		}
		if (now.phase == Phase.executed) {
			assertEquals("NEW", world.databases.get(World.LIVE));
			// 等確認的 30 分鐘從接續完成時重新算
			assertEquals(world.clock.millis(), now.updatedAt);
		}
	}

	/** 在退回的每一步之前、一半、之後中斷，重啟後再在同樣遠的地方中斷一次，最後都要完整退回，途中不能弄丟任何一份。 */
	@ParameterizedTest
	@EnumSource(World.Crashes.class)
	void rollbackCanBeInterruptedAnywhere(World.Crashes when) throws Exception {
		World calm = new World(Files.createDirectory(dir.resolve("calm")));
		calm.executed();
		calm.useTheNewVersion();
		calm.send(Op.rollback);
		int first = calm.steps;
		calm.work();
		int steps = calm.steps - first;
		assertTrue(steps > 25, steps + " steps");
		for (int step = 1; step <= steps; step++) {
			String at = when + " step " + step;
			World world = new World(Files.createDirectory(dir.resolve("step-" + step)));
			world.executed();
			world.useTheNewVersion();
			world.send(Op.rollback);
			world.crash(when, step);
			assertThrows(World.Crash.class, world::work, at);
			world.assertNothingLost();
			world.tasks.clear();

			world.crash(when, step);
			world.job().resume();
			try {
				world.work();
			} catch (World.Crash again) {
				world.assertNothingLost();
				world.tasks.clear();
				world.crash(when, -1);
				world.job().resume();
				world.work();
			}
			try {
				world.assertRolledBack(null, null);
			} catch (AssertionError e) {
				throw new AssertionError(at + ": " + e.getMessage(), e);
			}
		}
	}

	@Test
	void aRedoneRollbackKeepsWhatTheOldVersionWroteSince() throws Exception {
		World world = new World(dir);
		world.executed();
		world.useTheNewVersion();
		world.send(Op.rollback);
		// 換下來的都刪掉之後、寫完成之前中斷
		world.crashOn = " set-env ";
		assertThrows(World.Crash.class, world::work);
		world.crashOn = null;
		world.usedAgain = true;
		world.databases.put(World.LIVE, "OLD and more");
		Files.writeString(world.home.resolve("nginx.conf"), "changed by the old version");
		world.backups().removeReplaced("job-1");
		world.tasks.clear();
		world.job().resume();
		world.work();
		assertEquals(Result.rolledBack, world.progress().result);
		assertEquals(Map.of(World.LIVE, "OLD and more"), world.databases);
		assertEquals("changed by the old version", Files.readString(world.home.resolve("nginx.conf")));
	}

	@ParameterizedTest
	@ValueSource(strings = { "database", "settings", "database and settings" })
	void leftoversThatCannotBeRemovedDoNotChangeTheResult(String left) throws Exception {
		World world = new World(dir);
		world.executed();
		world.useTheNewVersion();
		boolean database = left.contains("database");
		boolean settings = left.contains("settings");
		if (database) {
			world.host.overrides.put(BackupStore.DROP_FAILED, World.FAILED);
		}
		world.keepOldSettings = settings;
		world.send(Op.rollback);
		PrintStream err = System.err;
		ByteArrayOutputStream log = new ByteArrayOutputStream();
		System.setErr(new PrintStream(log, true, StandardCharsets.UTF_8));
		try {
			world.work();
		} finally {
			System.setErr(err);
		}
		assertEquals(Result.rolledBack, world.progress().result);
		assertEquals("OLD", world.databases.get(World.LIVE));
		assertEquals(world.oldSettings, world.withoutOwnFolders());
		// 一個刪不掉不影響另一個，日誌只寫真的留下來的
		assertEquals(database ? 2 : 1, world.databases.size());
		assertEquals(settings, !world.oldSettings.equals(world.settings()));
		String text = log.toString(StandardCharsets.UTF_8);
		assertEquals(database, text.contains("the replaced database was not removed"), text);
		assertEquals(settings, text.contains("the replaced settings were not removed"), text);
	}

	/** 上次同編號的退回失敗留下的東西，不可當成這次已經還原，也不可刪掉。 */
	@Test
	void aReusedJobIdDoesNotMistakeTheLeftoversOfAnEarlierRollback() throws Exception {
		World world = new World(dir);
		world.executed();
		world.useTheNewVersion();
		world.oldVersionWorks = false;
		world.send(Op.rollback);
		world.work();
		assertEquals(Result.failed, world.progress().result);
		world.databases.replaceAll((name, content) -> name.equals(World.LIVE) ? content : "left by the first rollback");
		Map<String, String> databases = new TreeMap<>(world.databases);
		assertEquals(2, databases.size());
		Map<String, String> folders = world.settings();
		folders.keySet().removeIf(name -> !name.startsWith(BackupStore.OWN));
		assertFalse(folders.isEmpty());
		// 之後的備份把它擠掉
		world.backups().delete(world.backup());
		world.host.images.replaceAll((service, image) -> image.replace(":5.10.22", ":latest"));

		world.oldVersionWorks = true;
		world.clock.advance(Duration.ofMinutes(1));
		world.job = "job-2";
		world.prepared();
		world.send(Op.rollback);
		world.clock.advance(Duration.ofMinutes(1));
		world.job = "job-1";
		world.executed();
		world.useTheNewVersion();
		world.send(Op.rollback);
		world.work();

		assertEquals(Result.rolledBack, world.progress().result);
		assertEquals("OLD", world.databases.get(World.LIVE));
		assertEquals(world.oldSettings, world.withoutOwnFolders());
		assertEquals(databases, world.databases);
		Map<String, String> left = world.settings();
		left.keySet().removeIf(name -> !name.startsWith(BackupStore.OWN));
		assertEquals(folders, left);
	}

	/** 資料庫換不了、正在收拾時又中斷：重啟後不可把只剩一半的設定當成完整的。 */
	@ParameterizedTest
	@EnumSource(World.Crashes.class)
	void aFailedSwapCanBeInterruptedAnywhere(World.Crashes when) throws Exception {
		World calm = new World(Files.createDirectory(dir.resolve("calm")));
		calm.executed();
		calm.useTheNewVersion();
		calm.failSwap = true;
		calm.send(Op.rollback);
		int first = calm.steps;
		calm.work();
		assertEquals(Result.failed, calm.progress().result);
		int steps = calm.steps - first;
		for (int step = 1; step <= steps; step++) {
			World world = new World(Files.createDirectory(dir.resolve("step-" + step)));
			world.executed();
			world.useTheNewVersion();
			world.failSwap = true;
			world.send(Op.rollback);
			world.crash(when, step);
			assertThrows(World.Crash.class, world::work, when + " step " + step);
			world.assertNothingLost();
			world.tasks.clear();
			world.failSwap = false;
			world.job().resume();
			world.work();
			world.assertRolledBack(null, null);
		}
	}

	/** 設定換到一半中斷，重啟後資料庫又沒有回應：兩份設定都要留著。 */
	@Test
	void aFailureHalfwayThroughTheSettingsKeepsBothCopies() throws Exception {
		int halfway = 0;
		for (int step = 1; step <= 40; step++) {
			World world = new World(Files.createDirectory(dir.resolve("step-" + step)));
			world.executed();
			world.useTheNewVersion();
			world.send(Op.rollback);
			world.crash(World.Crashes.AFTER, step);
			try {
				world.work();
				break;
			} catch (World.Crash e) {
				world.tasks.clear();
			}
			Map<String, String> before = world.settings();
			if (Files.exists(world.backup().resolve(BackupStore.RESTORED))
					|| before.keySet().stream().noneMatch(name -> name.startsWith(BackupStore.OWN + "move-") || name.startsWith(BackupStore.OWN + "old-"))) {
				continue;
			}
			halfway++;
			world.host.overrides.put(BackupStore.DATABASES, World.FAILED);
			world.job().resume();
			world.work();
			assertEquals(Result.failed, world.progress().result);
			assertEquals(before, world.settings());
		}
		assertTrue(halfway > 5, halfway + " steps");
	}

	@Test
	void aSwapThatLosesItsAnswerIsNotRepeated() throws Exception {
		World world = new World(dir);
		world.executed();
		world.useTheNewVersion();
		world.loseSwapAnswer = true;
		world.send(Op.rollback);
		world.work();
		world.assertRolledBack(null, null);
		assertEquals(1, world.events.stream().filter(line -> line.contains(BackupStore.SWAP)).count());
	}

	@Test
	void restoredFilesKeepTheirModesAndLinks() throws Exception {
		World world = new World(dir);
		world.executed();
		world.useTheNewVersion();
		world.send(Op.rollback);
		world.work();
		world.assertRolledBack(null, null);
		assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(world.home.resolve("cert/site.key"))));
		assertEquals("rwxr-x---", PosixFilePermissions.toString(Files.getPosixFilePermissions(world.home.resolve("conf.d"))));
		assertEquals(Path.of("nginx.conf"), Files.readSymbolicLink(world.home.resolve("link.conf")));
	}

	private void assertFinished(List<String> warnings) throws IOException {
		UpgradeProgress now = UpgradeProgress.read(dir);
		assertEquals(Phase.done, now.phase);
		assertEquals(Result.success, now.result);
		assertEquals(warnings, now.warnings);
		assertNull(now.reason);
		assertNull(now.failedStep);
	}

	/** 停在 executed，之前的指令清掉。 */
	private void executed() throws IOException {
		assertEquals(Phase.prepared, prepared().phase);
		job().handle(request(Op.execute, "job-2"));
		tasks.remove(0).run();
		assertEquals(Phase.executed, readPhase());
		commands.clear();
	}

	/** 剛送出確認，背景還沒開始做就中斷。 */
	private void confirmed() throws IOException {
		executed();
		job().handle(request(Op.confirm, "job-2"));
		tasks.clear();
	}

	/** 可以用同一個編號再做一次。 */
	private void reset() throws IOException {
		host.overrides.clear();
		save(Phase.idle, null);
		try (var files = Files.walk(backup().resolve("job-2"))) {
			for (Path file : files.sorted(java.util.Comparator.reverseOrder()).toList()) {
				Files.delete(file);
			}
		}
		commands.clear();
	}

	private Phase readPhase() {
		try {
			return UpgradeProgress.read(dir).phase;
		} catch (IOException e) {
			throw new IllegalStateException(e);
		}
	}

	private List<String> runs() {
		return host.lines().stream().filter(line -> line.startsWith("docker run ")).toList();
	}

	@Test
	@Timeout(20)
	void aSlowReleaseCheckBlocksNobodyAndOnlyOnePrepareWins() throws Exception {
		CountDownLatch asked = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		AtomicInteger calls = new AtomicInteger();
		UpgradeJob job = new UpgradeJob(dir, host.compose(1), null, health, () -> "5.10.22", () -> own, () -> {
			if (calls.getAndIncrement() == 0) {
				asked.countDown();
				await(release);
			}
			return LATEST;
		}, CLOCK, tasks::add);
		CompletableFuture<UpgradeProgress> slow = CompletableFuture.supplyAsync(() -> {
			try {
				return job.handle(request(Op.prepare, "slow"));
			} catch (IOException e) {
				throw new IllegalStateException(e);
			}
		});
		assertTrue(asked.await(10, TimeUnit.SECONDS));
		assertEquals(Phase.idle, job.handle(request(Op.status, null)).phase);
		assertNull(job.handle(request(Op.prepare, "fast")).refused);
		release.countDown();
		UpgradeProgress loser = slow.get(10, TimeUnit.SECONDS);
		assertEquals("phase", loser.refused);
		assertEquals("fast", loser.jobId);
		assertEquals(1, tasks.size());
	}

	private static void await(CountDownLatch latch) {
		try {
			latch.await(10, TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			throw new IllegalStateException(e);
		}
	}

	private void assertRefused(String code, Phase phase, UpgradeProgress answer, byte[] before) throws IOException {
		assertEquals(code, answer.refused);
		assertEquals(phase, answer.phase);
		assertArrayEquals(before, Files.readAllBytes(dir.resolve(UpgradeProgress.FILE)));
		assertEquals(List.of(), commands);
		assertEquals(List.of(), tasks);
	}

	private static UpgradeRequest request(Op op, String jobId) {
		return new UpgradeRequest(op, jobId, op == Op.prepare ? "5.10.23" : null, false);
	}

	private UpgradeProgress save(Phase phase, String from) throws IOException {
		UpgradeProgress progress = new UpgradeProgress();
		progress.phase = phase;
		if (phase != Phase.idle) {
			progress.jobId = "job-1";
			progress.from = from;
			progress.to = "5.10.23";
			progress.updatedAt = CLOCK.millis();
		}
		progress.write(dir);
		return progress;
	}

	private UpgradeJob job() throws IOException {
		return new UpgradeJob(dir, host.compose(1), backups(), health, host.compose(1)::runningVersion, () -> own, () -> LATEST, clock, tasks::add);
	}

	private Path backup() {
		return dir.resolve("backup");
	}

	private BackupStore backups() throws IOException {
		Files.createDirectories(dir.resolve("home"));
		Files.writeString(dir.resolve("home/nginx.conf"), "events {}");
		return new BackupStore(Files.createDirectories(backup()), dir.resolve("home"), host, host.compose(1), () -> host.freeSpace, clock);
	}

	static final class Watch extends Clock {
		private Instant now = CLOCK.instant();

		void advance(Duration time) {
			now = now.plus(time);
		}

		@Override
		public Instant instant() {
			return now;
		}

		@Override
		public ZoneId getZone() {
			return ZoneOffset.UTC;
		}

		@Override
		public Clock withZone(ZoneId zone) {
			return this;
		}
	}

	/** 假的健康檢查。 */
	static final class Health extends HealthCheck {
		boolean healthy = true;
		int checks;
		/** 每次等待時要求的版號。 */
		final List<String> waits = new ArrayList<>();

		Health() {
			super(null, null, null, null);
		}

		@Override
		boolean run(BackupStore.Context context, String version) {
			waits.add(version);
			return healthy;
		}

		@Override
		boolean databaseReady() {
			return true;
		}

		@Override
		boolean now(UpgradeProgress job) {
			checks++;
			return healthy;
		}
	}

	/** 假的 Docker 主機：四個服務都在執行，其中 nginxwebui、keepalived、upgrader 共用一個映像。 */
	static final class Host implements DockerCli {
		static final String WEB_IMAGE = "registry:5000/nwui/web";
		static final String GUARD_IMAGE = "registry:5000/nwui/guard";
		final Map<String, String> images = new LinkedHashMap<>();
		final Map<String, Result> overrides = new LinkedHashMap<>();
		final Map<String, Runnable> before = new LinkedHashMap<>();
		/** 服務 → 狀態與 healthcheck 結果，沒列的是健康。 */
		final Map<String, String> states = new LinkedHashMap<>();
		/** nginxwebui 容器內 jar 的版號。 */
		String version = "5.10.22";
		private final List<Command> commands;
		String composeFiles = "/srv/my app/docker-compose.yml,/srv/my app/docker-compose.secrets.yml,/etc/nwui/extra.yml";
		String revision = "1";
		long freeSpace = 1L << 40;

		Host(List<Command> commands) {
			this.commands = commands;
			images.put("postgres", "postgres:18-alpine");
			images.put("nginxwebui", WEB_IMAGE + ":latest");
			images.put("keepalived", WEB_IMAGE + ":latest");
			images.put("crowdsec", GUARD_IMAGE + ":latest");
			images.put("upgrader", WEB_IMAGE + ":latest");
		}

		ComposeCommand compose(int installedRevision) {
			return new ComposeCommand(this, "self", installedRevision);
		}

		List<String> lines() {
			return commands.stream().map(command -> String.join(" ", command.args())).toList();
		}

		@Override
		public Result run(Command command) {
			commands.add(command);
			String line = String.join(" ", command.args());
			before.forEach((text, action) -> {
				if (line.contains(text)) {
					action.run();
				}
			});
			for (Map.Entry<String, Result> override : overrides.entrySet()) {
				if (line.contains(override.getKey())) {
					return override.getValue();
				}
			}
			String out = answer(line);
			assertNotNull(out, "unexpected command: " + line);
			if (command.stdout() == null) {
				return new Result(0, out, "");
			}
			try {
				Files.writeString(command.stdout(), out);
			} catch (IOException e) {
				throw new IllegalStateException(e);
			}
			return new Result(0, "", "");
		}

		private String answer(String line) {
			if (line.startsWith("docker ps ")) {
				return images.keySet().stream().filter(service -> line.contains("service=" + service + " ")).map(service -> service + "-id\n").findFirst()
						.orElse("");
			}
			if (line.startsWith("docker inspect ") && line.contains(".State")) {
				return states.getOrDefault(line.substring(line.lastIndexOf(' ') + 1, line.length() - 3), "running healthy") + "\n";
			}
			if (line.startsWith("docker inspect ") && line.endsWith("-id")) {
				String service = line.substring(line.lastIndexOf(' ') + 1, line.length() - 3);
				return "{\"id\":\"" + service + "-id\",\"imageId\":\"sha256:" + (service.equals("crowdsec") ? "guard" : "web") + "\",\"image\":\""
						+ images.get(service) + "\",\"labels\":{\"com.docker.compose.project\":\"nwui\","
						+ "\"com.docker.compose.project.working_dir\":\"/srv/my app\",\"com.docker.compose.project.config_files\":\"" + composeFiles
						+ "\",\"com.docker.compose.project.environment_file\":\"/srv/my app/prod.env\"}}\n";
			}
			if (line.startsWith("docker inspect ")) {
				return line.contains("project") ? "nwui\n" : "sha256:self\n";
			}
			if (line.startsWith("docker run ") && (line.contains(" up -d ") || line.contains(" set-env ")) || line.contains("-id nginx -t -c ")
					|| line.contains("-id /usr/sbin/nginx -t -c ")) {
				return "";
			}
			if (line.startsWith("docker wait ")) {
				return "0\n";
			}
			if (line.startsWith("docker stop ") || line.endsWith(" pg_isready -q")) {
				return "";
			}
			if (line.contains(" check-nginx ")) {
				return "usable\n";
			}
			if (line.startsWith("docker run ")) {
				String version = line.replaceAll(".*NGINX_WEBUI_VERSION=(\\S+).*", "$1");
				String image = images.get(line.substring(line.lastIndexOf(' ') + 1));
				return image.replace(":latest", ":" + version) + "\npostgres:18-alpine\n";
			}
			if (line.startsWith("docker image inspect ")) {
				return revision + "\n";
			}
			if (line.contains("unzip")) {
				return "version=" + version + "\n";
			}
			if (line.contains("nginxwebui-id ps ")) {
				return "COMMAND\nnginx: master process nginx -c /home/nginxWebUI/nginx.conf\n";
			}
			if (line.contains("pg_database_size")) {
				return "1000\n";
			}
			if (line.contains("nginxPath")) {
				return "nginxPath=/home/nginxWebUI/nginx.conf\nnginxExe=nginx\n";
			}
			if (line.contains("pg_dump")) {
				return "dump";
			}
			if (line.startsWith("tar ")) {
				return "tar";
			}
			return line.startsWith("docker pull ") || line.startsWith("docker tag ") || line.contains("pg_restore -l") ? "ok\n" : null;
		}
	}

	/** 會記錄狀態的假主機：資料庫、容器版本與設定檔都真的跟著指令改變，而且可以在任何一步中斷。解開設定用真的 tar。 */
	static final class World implements DockerCli {
		static final String LIVE = "live";
		static final Result FAILED = new Result(1, "", "boom");

		enum Crashes {
			BEFORE, HALFWAY, AFTER
		}

		/** 升版服務在這裡被停掉；不是 Exception，所以不會被當成失敗處理。 */
		static final class Crash extends Error {
			private static final long serialVersionUID = 1L;
		}

		final Path root;
		final Path home;
		final List<String> events = new ArrayList<>();
		final List<Runnable> tasks = new ArrayList<>();
		final Map<String, String> databases = new TreeMap<>(Map.of(LIVE, "OLD"));
		final Set<String> stopped = new TreeSet<>();
		final Host host = new Host(new ArrayList<>());
		final Watch clock = new Watch();
		final Map<String, String> oldSettings;
		Map<String, String> newSettings;
		String job = "job-1";
		String env = "latest";
		String own = "5.10.22";
		boolean newVersionWorks = true;
		boolean oldVersionWorks = true;
		boolean databaseReady = true;
		boolean failUp;
		boolean failSwap;
		boolean loseSwapAnswer;
		/** 移開的設定刪不掉。 */
		boolean keepOldSettings;
		/** 退回的舊版已經寫過新資料。 */
		boolean usedAgain;
		/** 遇到含這段文字的指令就中斷。 */
		String crashOn;
		int steps;
		private int crashAt = -1;
		private Crashes crash;

		World(Path root) throws IOException {
			this.root = root;
			home = Files.createDirectory(root.resolve("home"));
			Files.createDirectory(root.resolve("backup"));
			Files.createDirectory(root.resolve("upgrade"));
			write("nginx.conf", "old");
			write("conf.d/site.conf", "old");
			write("cert/site.key", "old");
			write("removed-by-the-new-version", "old");
			write("ha/state", "old");
			write("log/access.log", "old");
			write("crowdsec-waf/rule.yaml", "old");
			BackupStoreTest.setMode(home.resolve("cert/site.key"), "rw-------");
			BackupStoreTest.setMode(home.resolve("conf.d"), "rwxr-x---");
			Files.createSymbolicLink(home.resolve("link.conf"), Path.of("nginx.conf"));
			oldSettings = settings();
		}

		/** 換成新版後，它改了資料庫與設定，也多了、少了檔案。 */
		void useTheNewVersion() throws IOException {
			databases.put(LIVE, "NEW");
			write("nginx.conf", "new");
			write("conf.d/site.conf", "new");
			write("conf.d/added.conf", "new");
			write("added/by-the-new-version", "new");
			write("ha/state", "new");
			write("log/access.log", "new");
			Files.delete(home.resolve("removed-by-the-new-version"));
			newSettings = settings();
		}

		private void write(String name, String content) throws IOException {
			Files.createDirectories(home.resolve(name).getParent());
			Files.writeString(home.resolve(name), content);
		}

		/** 升版服務管的設定：檔名 → 內容。 */
		Map<String, String> settings() throws IOException {
			Map<String, String> found = new TreeMap<>();
			for (Path file : all(home)) {
				String name = home.relativize(file).toString();
				if (!name.matches("(ha|log|crowdsec-waf)(/.*)?")) {
					found.put(name, Files.isSymbolicLink(file) ? "link" : Files.readString(file));
				}
			}
			return found;
		}

		private static List<Path> all(Path folder) throws IOException {
			try (var files = Files.walk(folder)) {
				return files.filter(file -> !Files.isDirectory(file, java.nio.file.LinkOption.NOFOLLOW_LINKS)).toList();
			}
		}

		Path backup() {
			return root.resolve("backup").resolve(job);
		}

		UpgradeProgress progress() throws IOException {
			return UpgradeProgress.read(root.resolve("upgrade"));
		}

		/** 每次都是新的，和升版服務重啟一樣，只看得到磁碟上的東西。 */
		UpgradeJob job() throws IOException {
			ComposeCommand compose = new ComposeCommand(this, "self", 1);
			HealthCheck health = new HealthCheck(null, null, null, null) {
				@Override
				boolean run(BackupStore.Context context, String version) {
					after(step("health " + version));
					return stopped.isEmpty() && version.equals(host.version) && (version.equals("5.10.22") ? oldVersionWorks : newVersionWorks);
				}

				@Override
				boolean databaseReady() {
					return databaseReady;
				}
			};
			return new UpgradeJob(root.resolve("upgrade"), compose, backups(), health, compose::runningVersion, () -> own, () -> LATEST, clock, tasks::add);
		}

		BackupStore backups() {
			return new BackupStore(root.resolve("backup"), home, this, new ComposeCommand(this, "self", 1), () -> 1L << 40, clock) {
				@Override
				void move(Path from, Path to) throws IOException {
					Crashes now = step("move " + from + " " + to);
					super.move(from, to);
					after(now);
				}

				@Override
				void delete(Path folder) throws IOException {
					if (!Files.exists(folder)) {
						return;
					}
					Crashes now = step("delete " + folder);
					if (now == Crashes.HALFWAY && !all(folder).isEmpty()) {
						Files.delete(all(folder).get(0));
						throw new Crash();
					}
					if (keepOldSettings && folder.getFileName().toString().startsWith(BackupStore.OWN + "old-")) {
						throw new IOException("cannot delete");
					}
					super.delete(folder);
					after(now);
				}
			};
		}

		UpgradeProgress send(Op op) throws IOException {
			return job().handle(request(op, job));
		}

		void work() {
			tasks.remove(0).run();
		}

		void prepared() throws IOException {
			assertNull(send(Op.prepare).refused);
			work();
			assertEquals(Phase.prepared, progress().phase);
		}

		void executed() throws IOException {
			prepared();
			send(Op.execute);
			work();
			assertEquals(Phase.executed, progress().phase);
		}

		/** 從現在起的第幾步中斷。 */
		void crash(Crashes when, int step) {
			crash = when;
			crashAt = step < 0 ? -1 : steps + step;
		}

		private Crashes step(String event) {
			steps++;
			if (steps == crashAt && crash == Crashes.BEFORE) {
				throw new Crash();
			}
			events.add(event);
			return steps == crashAt ? crash : null;
		}

		private static void after(Crashes now) {
			if (now != null) {
				throw new Crash();
			}
		}

		void replace(List<String> services) {
			replace(services, "5.10.23");
		}

		private void replace(List<String> services, String version) {
			for (String service : services) {
				host.images.put(service, host.images.get(service).replaceAll(":[^:/]+$", ":" + version));
				stopped.remove(service);
			}
			if (services.contains("nginxwebui")) {
				host.version = version;
			}
		}

		@Override
		public Result run(Command command) {
			String line = String.join(" ", command.args());
			Crashes now = step(line);
			if (crashOn != null && line.contains(crashOn)) {
				throw new Crash();
			}
			Result result = effect(command, line, now == Crashes.HALFWAY);
			after(now);
			return result;
		}

		private Result effect(Command command, String line, boolean half) {
			try {
				if (host.overrides.keySet().stream().anyMatch(line::contains)) {
					return host.run(command);
				}
				List<String> args = command.args();
				if (args.contains(BackupStore.MAINTAIN)) {
					return sql(args.get(7), args.get(8), args.get(9), half);
				}
				if (line.contains(" pg_dump ")) {
					Files.writeString(command.stdout(), "dump of " + databases.get(LIVE));
					return new Result(0, "", "");
				}
				if (line.contains("pg_restore --exit-on-error")) {
					String target = args.get(args.size() - 1);
					String dump = Files.readString(command.stdin());
					if (!databases.containsKey(target) || !databases.get(target).isEmpty()) {
						return FAILED;
					}
					databases.put(target, half ? "half" : dump.startsWith("dump of ") ? dump.substring(8) : "half");
					return dump.startsWith("dump of ") ? new Result(0, "", "") : FAILED;
				}
				if (args.get(0).equals("tar")) {
					if (half && line.contains(" -xpf ")) {
						Files.writeString(Path.of(args.get(3)).resolve("nginx.conf"), "half");
						return FAILED;
					}
					return DockerCli.system().run(command);
				}
				if (args.get(0).equals("sync")) {
					return new Result(0, "", "");
				}
				if (line.startsWith("docker ps -q ") && stopped.stream().anyMatch(service -> line.contains("service=" + service + " "))) {
					return new Result(0, "", "");
				}
				if (line.startsWith("docker stop ")) {
					List<String> ids = args.subList(4, args.size());
					ids.subList(0, half ? 1 : ids.size()).forEach(id -> stopped.add(id.substring(0, id.length() - 3)));
					return new Result(0, "", "");
				}
				if (line.contains(" up -d --no-deps --pull never ") && !line.contains("--wait")) {
					String version = line.replaceAll(".*NGINX_WEBUI_VERSION=(\\S+).*", "$1");
					// 舊版只能在還原好的資料上啟動
					if (version.equals("5.10.22") && !usedAgain) {
						assertEquals("OLD", databases.get(LIVE));
						assertEquals(oldSettings, withoutOwnFolders());
					}
					List<String> services = args.subList(args.indexOf("never") + 1, args.size());
					services = services.subList(services.indexOf("never") + 1, services.size());
					if (failUp) {
						failUp = version.equals("5.10.22");
						return FAILED;
					}
					replace(half ? services.subList(0, 1) : services, version);
					return new Result(0, "", "");
				}
				if (line.contains(" set-env ")) {
					env = args.get(args.size() - 1);
					return new Result(0, "", "");
				}
				return host.run(command);
			} catch (IOException e) {
				throw new IllegalStateException(e);
			}
		}

		/** 與 PostgreSQL 相同的限制：新名稱已存在、來源不存在都會失敗。 */
		private Result sql(String sql, String restored, String failed, boolean half) {
			switch (sql) {
				case BackupStore.DATABASES -> {
					return new Result(0, (databases.containsKey(LIVE) ? 1 : 0) + " " + (databases.containsKey(failed) ? 1 : 0) + "\n", "");
				}
				case BackupStore.CREATE_RESTORED -> {
					databases.remove(restored);
					if (!half) {
						databases.put(restored, "");
					}
				}
				case BackupStore.DROP_RESTORED -> databases.remove(restored);
				case BackupStore.DROP_FAILED -> databases.remove(failed);
				case BackupStore.SWAP -> {
					if (failSwap || databases.containsKey(failed) || !databases.containsKey(restored)) {
						return FAILED;
					}
					databases.put(failed, databases.remove(LIVE));
					databases.put(LIVE, databases.remove(restored));
					if (loseSwapAnswer) {
						return new Result(DockerCli.TIMED_OUT, "", "");
					}
				}
				default -> throw new AssertionError("unexpected sql: " + sql);
			}
			return new Result(0, "", "");
		}

		private Map<String, String> withoutOwnFolders() throws IOException {
			Map<String, String> found = settings();
			found.keySet().removeIf(name -> name.startsWith(BackupStore.OWN));
			return found;
		}

		/** 正式的資料庫一定是完整的，備份還在；舊版確認正常之前，換下來的新版資料也都還在。 */
		void assertNothingLost() throws IOException {
			assertTrue(Set.of("OLD", "NEW").contains(databases.getOrDefault(LIVE, "gone")), databases.toString());
			assertTrue(Files.size(backup().resolve("database.dump")) > 0 && Files.size(backup().resolve("settings.tar")) > 0);
			if (events.stream().noneMatch(line -> line.contains(BackupStore.DROP_FAILED))) {
				assertTrue(databases.containsValue("NEW"), databases.toString());
				List<String> contents = new ArrayList<>();
				for (Map.Entry<String, String> file : settings().entrySet()) {
					contents.add(file.getKey().replaceFirst("^" + java.util.regex.Pattern.quote(BackupStore.OWN) + "[^/]*/", "") + "=" + file.getValue());
				}
				for (Map.Entry<String, String> file : newSettings.entrySet()) {
					assertTrue(contents.contains(file.getKey() + "=" + file.getValue()), file + " is not in " + contents);
				}
			}
			assertEquals("new", Files.readString(home.resolve("ha/state")));
		}

		void assertRolledBack(String failedStep, String reason) throws IOException {
			UpgradeProgress now = progress();
			assertEquals(Phase.done, now.phase);
			assertEquals(UpgradeProgress.Result.rolledBack, now.result);
			assertEquals(failedStep, now.failedStep);
			assertEquals(reason, now.reason);
			assertEquals(backup().toString(), now.backupPath);
			assertEquals(List.of(), now.warnings);
			assertEquals(Map.of(LIVE, "OLD"), databases);
			assertEquals(oldSettings, settings());
			assertEquals("new", Files.readString(home.resolve("ha/state")));
			assertEquals("new", Files.readString(home.resolve("log/access.log")));
			assertEquals(Set.of("nginx.conf", "conf.d", "cert", "removed-by-the-new-version", "link.conf", "ha", "log", "crowdsec-waf"),
					Set.of(home.toFile().list()));
			assertEquals(Set.of(), stopped);
			assertEquals("5.10.22", host.version);
			assertEquals("5.10.22", env);
			assertEquals(List.of(), tasks);
		}
	}
}
