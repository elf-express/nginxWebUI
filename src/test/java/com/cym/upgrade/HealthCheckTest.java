package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import com.cym.upgrade.UpgradeProgress.Phase;
import com.cym.upgrade.UpgradeProgress.Result;

class HealthCheckTest {
	private static final DockerCli.Result FAILED = new DockerCli.Result(1, "", "boom");
	private static final DockerCli.Result NO_NGINX = new DockerCli.Result(0, "COMMAND\njava -jar nginxWebUI.jar\n", "");

	@TempDir
	Path dir;
	private final List<DockerCli.Command> commands = new ArrayList<>();
	private final UpgradeJobTest.Host host = new UpgradeJobTest.Host(commands);
	private final UpgradeJobTest.Watch clock = new UpgradeJobTest.Watch();
	private final long start = clock.millis();
	private Consumer<Duration> whileWaiting = time -> {
	};

	@Test
	void passesAtOnceWhenEverythingIsFine() throws Exception {
		host.version = "5.10.23";
		assertTrue(check().run(context(true), "5.10.23"));
		assertEquals(0, waited());
		assertTrue(host.lines().contains("docker exec nginxwebui-id nginx -t -c /home/nginxWebUI/nginx.conf"));
		// postgres 不在這次更換的服務裡，升版服務自己最後才換
		assertTrue(host.lines().stream().noneMatch(line -> line.contains("upgrader-id") || line.contains("postgres-id")), host.lines().toString());
	}

	static List<Arguments> problems() {
		return List.of(
				problem("nginx -t fails", host -> host.overrides.put(" nginx -t -c ", FAILED)),
				problem("nginx is not running", host -> host.overrides.put("nginxwebui-id ps ", NO_NGINX)),
				problem("a container is not healthy", host -> host.states.put("keepalived", "running unhealthy")),
				problem("a container is still starting", host -> host.states.put("nginxwebui", "running starting")),
				problem("a container keeps restarting", host -> host.states.put("crowdsec", "restarting ")),
				problem("a container is gone", host -> host.images.remove("crowdsec")),
				problem("the old version still runs", host -> host.version = "5.10.22"),
				problem("docker does not answer", host -> host.overrides.put(".State", FAILED)));
	}

	private static Arguments problem(String name, Consumer<UpgradeJobTest.Host> cause) {
		return Arguments.of(name, cause);
	}

	@ParameterizedTest(name = "{0}")
	@MethodSource("problems")
	void isNotHealthyAfter180SecondsWhen(String name, Consumer<UpgradeJobTest.Host> cause) throws Exception {
		host.version = "5.10.23";
		cause.accept(host);
		assertFalse(check().run(context(true), "5.10.23"));
		assertEquals(180, waited());
	}

	@Test
	void keepsTryingUntilTheLimit() throws Exception {
		// 新版網頁起來後才重啟 nginx，第一次查到沒有 nginx 不算失敗
		host.version = "5.10.23";
		host.overrides.put("nginxwebui-id ps ", NO_NGINX);
		whileWaiting = time -> {
			if (waited() >= 180) {
				host.overrides.clear();
			}
		};
		assertTrue(check().run(context(true), "5.10.23"));
		assertEquals(180, waited());
	}

	@Test
	void ignoresNginxThatWasStoppedBeforeTheUpgrade() throws Exception {
		host.version = "5.10.23";
		host.overrides.put("nginxwebui-id ps ", NO_NGINX);
		host.overrides.put(" nginx -t -c ", FAILED);
		assertTrue(check().run(context(false), "5.10.23"));
		assertTrue(host.lines().stream().noneMatch(line -> line.contains(" -t ") || line.contains(" ps -o ")));
	}

	@Test
	void aContainerWithoutAHealthcheckOnlyHasToRun() throws Exception {
		host.version = "5.10.23";
		host.states.put("crowdsec", "running ");
		assertTrue(check().run(context(true), "5.10.23"));
	}

	@Test
	void testsNginxTheWayNginxWebUiStartsIt() throws Exception {
		host.version = "5.10.23";
		BackupStore.Nginx nginx = new BackupStore.Nginx(true, "/usr/sbin/nginx", "/etc/nwui/nginx.conf", "/opt/nginx");
		assertTrue(check().run(new BackupStore.Context("5.10.22", "5.10.23", context(true).services(), nginx), "5.10.23"));
		assertTrue(host.lines().contains("docker exec nginxwebui-id /usr/sbin/nginx -t -c /etc/nwui/nginx.conf -p /opt/nginx"));
	}

	@Test
	void aConfigurationErrorIsReportedEvenWhenNginxIsDown() throws Exception {
		host.version = "5.10.23";
		host.overrides.put("nginxwebui-id ps ", NO_NGINX);
		host.overrides.put(" nginx -t -c ", FAILED);
		assertFalse(check().run(context(true), "5.10.23"));
		assertTrue(host.lines().stream().anyMatch(line -> line.contains(" nginx -t -c ")));
	}

	@Test
	void anErrorWithoutAMessageIsNotHealthy() throws Exception {
		host.before.put("docker ps ", () -> {
			throw new IllegalStateException();
		});
		assertFalse(check().now(new UpgradeProgress()));
		assertFalse(check().now(job(Phase.done, Result.success)));
	}

	@Test
	void waitsForTheDatabase() throws Exception {
		assertTrue(check().databaseReady());
		assertEquals(0, waited());
		host.overrides.put("pg_isready", FAILED);
		whileWaiting = time -> {
			if (waited() >= 30) {
				host.overrides.clear();
			}
		};
		assertTrue(check().databaseReady());
		assertEquals(30, waited());
		host.images.remove("postgres");
		assertFalse(check().databaseReady());
		assertEquals(210, waited());
	}

	@Test
	void anInterruptedWaitIsNotHealthy() throws Exception {
		host.states.put("nginxwebui", "running starting");
		whileWaiting = time -> Thread.currentThread().interrupt();
		HealthCheck check = new HealthCheck(host.compose(1), backups(), clock, time -> Thread.sleep(time.toMillis()));
		Thread.currentThread().interrupt();
		assertFalse(check.run(context(true), "5.10.23"));
		assertTrue(Thread.interrupted());
	}

	@Test
	void statusChecksOnceForTheVersionOfThatPhase() throws Exception {
		backups().create("job-1", context(true));
		for (Phase phase : List.of(Phase.prepared, Phase.rollingBack)) {
			host.version = "5.10.22";
			assertTrue(check().now(job(phase, null)), phase.name());
			host.version = "5.10.23";
			assertFalse(check().now(job(phase, null)), phase.name());
		}
		for (Phase phase : List.of(Phase.executing, Phase.executed, Phase.selfReplacing)) {
			host.version = "5.10.23";
			assertTrue(check().now(job(phase, null)), phase.name());
			host.version = "5.10.22";
			assertFalse(check().now(job(phase, null)), phase.name());
		}
		assertEquals(0, waited());
	}

	@Test
	void withoutAnOpenJobStatusLooksAtWhatIsRunningNow() throws Exception {
		backups().create("job-1", context(true));
		// 上次升版後使用者停用了 CrowdSec，又手動換了版本
		host.images.remove("crowdsec");
		host.version = "5.10.30";
		assertTrue(check().now(new UpgradeProgress()));
		assertTrue(check().now(job(Phase.done, Result.success)));
		assertTrue(check().now(job(Phase.preparing, null)));

		host.overrides.put("nginxwebui-id ps ", NO_NGINX);
		assertFalse(check().now(new UpgradeProgress()));
		assertFalse(check().now(job(Phase.done, Result.success)));
		host.overrides.clear();
		host.images.remove("nginxwebui");
		assertFalse(check().now(new UpgradeProgress()));
		assertEquals(0, waited());
	}

	@Test
	void nginxThatWasStoppedBeforeTheUpgradeMayStayStoppedAfterIt() throws Exception {
		backups().create("job-1", context(false));
		host.overrides.put("nginxwebui-id ps ", NO_NGINX);
		assertTrue(check().now(job(Phase.done, Result.success)));
	}

	private long waited() {
		return (clock.millis() - start) / 1000;
	}

	private HealthCheck check() throws IOException {
		return new HealthCheck(host.compose(1), backups(), clock, time -> {
			clock.advance(time);
			whileWaiting.accept(time);
		});
	}

	private BackupStore backups() throws IOException {
		Files.writeString(Files.createDirectories(dir.resolve("home")).resolve("nginx.conf"), "events {}");
		return new BackupStore(Files.createDirectories(dir.resolve("backup")), dir.resolve("home"), host, host.compose(1), () -> host.freeSpace, clock);
	}

	private static UpgradeProgress job(Phase phase, Result result) {
		UpgradeProgress job = new UpgradeProgress();
		job.phase = phase;
		job.jobId = "job-1";
		job.result = result;
		return job;
	}

	private static BackupStore.Context context(boolean nginxRunning) {
		Map<String, BackupStore.Service> services = new LinkedHashMap<>();
		for (String service : List.of("nginxwebui", "keepalived", "crowdsec", "upgrader")) {
			services.put(service, new BackupStore.Service("registry:5000/nwui/web:5.10.22",
					new ComposeCommand.ContainerLabels("nwui", "/srv/my app", List.of("/srv/my app/docker-compose.yml"), List.of())));
		}
		return new BackupStore.Context("5.10.22", "5.10.23", services,
				new BackupStore.Nginx(nginxRunning, "nginx", "/home/nginxWebUI/nginx.conf", null));
	}
}
