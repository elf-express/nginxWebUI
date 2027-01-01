package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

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
	private final AtomicInteger healthChecks = new AtomicInteger();
	private final DockerCli docker = command -> {
		commands.add(command);
		return new DockerCli.Result(0, command.args().contains("exec") ? "version=5.10.22\n" : "nwui\n", "");
	};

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
		assertEquals(0, healthChecks.get());
		assertEquals(Boolean.TRUE, job.handle(new UpgradeRequest(Op.status, null, null, true)).healthy);
		assertEquals(1, healthChecks.get());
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

	@Test
	@Timeout(20)
	void aSlowReleaseCheckBlocksNobodyAndOnlyOnePrepareWins() throws Exception {
		CountDownLatch asked = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		AtomicInteger calls = new AtomicInteger();
		UpgradeJob job = new UpgradeJob(dir, docker, () -> "5.10.22", () -> {
			if (calls.getAndIncrement() == 0) {
				asked.countDown();
				await(release);
			}
			return LATEST;
		}, () -> true, CLOCK, tasks::add);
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
		}
		progress.write(dir);
		return progress;
	}

	private UpgradeJob job() throws IOException {
		return new UpgradeJob(dir, docker, new ComposeCommand(docker, "self")::runningVersion, () -> LATEST, () -> {
			healthChecks.incrementAndGet();
			return true;
		}, CLOCK, tasks::add);
	}
}
