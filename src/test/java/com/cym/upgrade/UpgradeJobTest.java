package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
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
import org.junit.jupiter.params.provider.MethodSource;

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
		save(Phase.selfReplacing, "5.10.22");
		own = "5.10.23";
		job().resume();
		assertFinished(List.of());
		assertEquals(List.of(), commands);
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
			save(Phase.selfReplacing, "5.10.22");
			own = version;
			job().resume();
			assertFinished(List.of("upgraderOld"));
		}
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
}
