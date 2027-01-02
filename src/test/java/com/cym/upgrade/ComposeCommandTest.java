package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import com.cym.upgrade.ComposeCommand.ContainerLabels;

import cn.hutool.json.JSONObject;

class ComposeCommandTest {
	private final List<String> commands = new ArrayList<>();

	@Test
	void findsTheVersionByProjectAndServiceLabels() {
		ComposeCommand compose = compose(Map.of(
				"docker inspect", "my-project\n",
				"docker ps", "abc123\n",
				"docker exec", "#Generated\ngroupId=com.cym\nartifactId=nginxWebUI\nversion=5.10.22\n"));
		assertEquals("5.10.22", compose.runningVersion());
		assertEquals("docker inspect --format {{index .Config.Labels \"com.docker.compose.project\"}} self", commands.get(0));
		assertEquals("docker ps -q --no-trunc --filter label=com.docker.compose.project=my-project --filter label=com.docker.compose.service=nginxwebui"
				+ " --filter label=com.docker.compose.oneoff=False", commands.get(1));
		assertEquals("docker exec abc123 unzip -p /home/nginxWebUI.jar META-INF/maven/com.cym/nginxWebUI/pom.properties", commands.get(2));
	}

	@Test
	void unknownVersionIsNullAndStopsAtTheFirstFailure() {
		assertNull(compose(Map.of()).runningVersion());
		assertEquals(1, commands.size());
		assertNull(compose(Map.of("docker inspect", "\n")).runningVersion());
		assertNull(compose(Map.of("docker inspect", "p\n", "docker ps", "")).runningVersion());
		assertNull(compose(Map.of("docker inspect", "p\n", "docker ps", "abc\n")).runningVersion());
		assertNull(compose(Map.of("docker inspect", "p\n", "docker ps", "abc\n", "docker exec", "a=b\n")).runningVersion());
	}

	@Test
	void repositoryKeepsTheRegistryPort() throws Exception {
		for (String image : List.of("host:5000/team/x", "host:5000/team/x:1.2.3", "host:5000/team/x@sha256:0123", "host:5000/team/x:1.2.3@sha256:0123")) {
			assertEquals("host:5000/team/x", ComposeCommand.repository(image), image);
		}
		assertEquals("nginx", ComposeCommand.repository("nginx:latest"));
		// 用映像 ID 起的容器沒有名稱可以換版號
		assertThrows(IOException.class, () -> ComposeCommand.repository("sha256:0123"));
	}

	@Test
	void readsTheComposeLabels() throws Exception {
		assertEquals(new ContainerLabels("nwui", "/srv/a b", List.of("/srv/a b/one.yml", "/srv/a,b/two.yml"), List.of()),
				ContainerLabels.of(labels("/srv/a b/one.yml,/srv/a,b/two.yml", null)));
		assertEquals(List.of("/srv/prod.env", "/srv/local.env"), ContainerLabels.of(labels("/srv/one.yml", "/srv/prod.env,/srv/local.env")).envFiles());
		for (String files : new String[] { null, "", "relative.yml", "-" }) {
			assertThrows(IOException.class, () -> ContainerLabels.of(labels(files, null)), files);
		}
	}

	@Test
	void runsComposeInAThrowawayContainerWithTheSameFiles() throws Exception {
		ComposeCommand compose = compose(Map.of("docker inspect", "sha256:self\n", "docker run", "ok"));
		compose.run(new ContainerLabels("nwui", "/srv/a b", List.of("/srv/a b/one.yml", "/srv/a b/sub/two.yml", "/srv/x,y/three.yml"), List.of("/etc/nwui/prod.env")),
				"5.10.23", Duration.ofMinutes(1), "config", "--images", "crowdsec");
		assertEquals("docker run --rm --name nwui-upgrade-ID --pull never --network none -v /var/run/docker.sock:/var/run/docker.sock"
				+ " --mount type=bind,source=/etc/nwui,target=/etc/nwui,readonly"
				+ " --mount type=bind,source=/srv/a b,target=/srv/a b,readonly"
				+ " --mount type=bind,\"source=/srv/x,y\",\"target=/srv/x,y\",readonly"
				+ " --workdir /srv/a b --entrypoint env sha256:self -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root"
				+ " NGINX_WEBUI_VERSION=5.10.23 docker compose --project-name nwui --project-directory /srv/a b --env-file /etc/nwui/prod.env"
				+ " --file /srv/a b/one.yml --file /srv/a b/sub/two.yml --file /srv/x,y/three.yml config --images crowdsec",
				lastCommand());
	}

	@Test
	void keepsFilesAndRunningServices() throws Exception {
		List<DockerCli.Command> sent = new ArrayList<>();
		UpgradeJobTest.Host host = new UpgradeJobTest.Host(sent);
		// keepalived 與 crowdsec 都在執行
		host.compose(1).replace(labels(host.compose(1).running()), "5.10.23");
		String up = last(host.lines());
		assertTrue(up.contains(" NGINX_WEBUI_VERSION=5.10.23 docker compose --project-name nwui --project-directory /srv/my app"
				+ " --env-file /srv/my app/prod.env --file /srv/my app/docker-compose.yml --file /srv/my app/docker-compose.secrets.yml"
				+ " --file /etc/nwui/extra.yml up "), up);
		assertTrue(up.endsWith(" up -d --no-deps --pull never nginxwebui keepalived crowdsec"), up);
		assertEquals(1, host.lines().stream().filter(line -> line.startsWith("docker run ")).count());

		// 已停止的服務不列入
		host.images.remove("keepalived");
		host.compose(1).replace(labels(host.compose(1).running()), "5.10.23");
		assertTrue(last(host.lines()).endsWith(" up -d --no-deps --pull never nginxwebui crowdsec"), last(host.lines()));
	}

	@Test
	void servicesStartedFromOtherFilesKeepTheirOwn() throws Exception {
		ContainerLabels both = new ContainerLabels("nwui", "/srv", List.of("/srv/one.yml", "/srv/two.yml"), List.of());
		ContainerLabels one = new ContainerLabels("nwui", "/srv", List.of("/srv/one.yml"), List.of());
		Map<String, ContainerLabels> services = new LinkedHashMap<>();
		services.put("nginxwebui", both);
		services.put("keepalived", one);
		services.put("crowdsec", both);
		services.put("upgrader", one);
		compose(Map.of("docker inspect", "sha256:self\n", "docker run", "")).replace(services, "5.10.23");
		List<String> ups = commands.stream().filter(line -> line.startsWith("docker run ")).toList();
		assertEquals(2, ups.size());
		assertTrue(ups.get(0).endsWith(" --file /srv/one.yml --file /srv/two.yml up -d --no-deps --pull never nginxwebui crowdsec"), ups.get(0));
		assertTrue(ups.get(1).endsWith("--project-directory /srv --file /srv/one.yml up -d --no-deps --pull never keepalived"), ups.get(1));
	}

	@Test
	void neverReplacesOrStopsPostgresAndTheUpgrader() throws Exception {
		UpgradeJobTest.Host host = new UpgradeJobTest.Host(new ArrayList<>());
		Map<String, ContainerLabels> services = labels(host.compose(1).running());
		services.put("postgres", services.get("nginxwebui"));
		host.compose(1).replace(services, "5.10.23");
		assertTrue(last(host.lines()).endsWith(" never nginxwebui keepalived crowdsec"), last(host.lines()));
		host.compose(1).stop(services.keySet());
		assertEquals("docker stop -t 60 nginxwebui-id keepalived-id crowdsec-id", last(host.lines()));
		// 已停止的也要找得到，中斷重做時才能再停一次
		assertEquals(3, host.lines().stream().filter(line -> line.startsWith("docker ps -a -q ")).count());
	}

	@Test
	void stoppingManyContainersGetsMoreTime() throws Exception {
		for (int count : List.of(1, 3, 12)) {
			List<DockerCli.Command> sent = new ArrayList<>();
			UpgradeJobTest.Host host = new UpgradeJobTest.Host(sent);
			host.overrides.put("docker ps -a", new DockerCli.Result(0, "id\n".repeat(count), ""));
			host.compose(1).stop(List.of("nginxwebui"));
			DockerCli.Command stop = sent.get(sent.size() - 1);
			assertEquals(4 + count, stop.args().size());
			// 每個都等滿 60 秒也還有餘裕
			assertEquals(Duration.ofSeconds(60L * (count + 2)), stop.timeout());
		}
	}

	@Test
	void stoppingFailsWhenDockerDoesNotStopThem() {
		UpgradeJobTest.Host host = new UpgradeJobTest.Host(new ArrayList<>());
		host.overrides.put("docker stop", new DockerCli.Result(1, "", "boom"));
		assertThrows(IOException.class, () -> host.compose(1).stop(List.of("nginxwebui")));
		host.overrides.put("docker ps -a", new DockerCli.Result(0, "", ""));
		assertDoesNotThrow(() -> host.compose(1).stop(List.of("nginxwebui")));
	}

	@Test
	void waitsForThrowawayContainersOfAnEarlierRun() throws Exception {
		List<String> sent = new ArrayList<>();
		ComposeCommand compose = new ComposeCommand(command -> {
			String line = String.join(" ", command.args());
			sent.add(line);
			String out = line.startsWith("docker inspect") ? "nwui\n" : line.startsWith("docker ps") ? "one\ntwo\n" : "0\n";
			return new DockerCli.Result(line.equals("docker wait two") ? DockerCli.TIMED_OUT : 0, out, "");
		}, "self", 1);
		compose.finishThrowaways();
		assertEquals(List.of("docker ps -q --no-trunc --filter name=^nwui-upgrade-[0-9a-f]{32}$", "docker wait one", "docker wait two",
				"docker rm --force --volumes two"), sent.subList(1, sent.size()));
	}

	@Test
	void removesTheContainerThatCouldNotReplaceTheUpgraderInTime() throws Exception {
		ContainerLabels labels = new ContainerLabels("nwui", "/srv", List.of("/srv/one.yml"), List.of());
		for (String slow : List.of("run", "wait")) {
			List<List<String>> sent = new ArrayList<>();
			ComposeCommand compose = new ComposeCommand(command -> {
				sent.add(command.args());
				return new DockerCli.Result(command.args().get(1).equals(slow) ? DockerCli.TIMED_OUT : 0, "sha256:self\n", "");
			}, "self", 1);
			if (slow.equals("run")) {
				assertThrows(IOException.class, () -> compose.replaceSelf(labels, "5.10.23", "5.10.22"));
			} else {
				compose.replaceSelf(labels, "5.10.23", "5.10.22");
			}
			List<String> run = sent.stream().filter(args -> args.get(1).equals("run")).findFirst().orElseThrow();
			assertEquals(List.of("docker", "rm", "--force", "--volumes", run.get(run.indexOf("--name") + 1)), last(sent), slow);
		}
	}

	@Test
	void aFailedUpIsAnError() {
		ContainerLabels labels = new ContainerLabels("nwui", "/srv", List.of("/srv/one.yml"), List.of());
		assertThrows(IOException.class, () -> compose(Map.of("docker inspect", "sha256:self\n")).up(labels, List.of("nginxwebui"), "5.10.23"));
	}

	@Test
	void removesAThrowawayContainerThatTookTooLong() throws Exception {
		ContainerLabels labels = new ContainerLabels("nwui", "/srv", List.of("/srv/one.yml"), List.of());
		List<DockerCli.Command> sent = new ArrayList<>();
		ComposeCommand compose = new ComposeCommand(command -> {
			sent.add(command);
			return new DockerCli.Result(command.args().get(1).equals("run") ? DockerCli.TIMED_OUT : 0, "sha256:self\n", "");
		}, "self", 1);
		assertEquals(DockerCli.TIMED_OUT, compose.run(labels, "5.10.23", Duration.ofMinutes(1), "config").exit());
		List<String> run = sent.get(sent.size() - 2).args();
		String name = run.get(run.indexOf("--name") + 1);
		assertEquals(List.of("docker", "rm", "--force", "--volumes", name), sent.get(sent.size() - 1).args());
		compose.run(labels, "5.10.23", Duration.ofMinutes(1), "config");
		assertNotEquals(name, last(sent).args().get(4));
	}

	@Test
	void writesTheVersionInAThrowawayContainerWithoutTheDockerSocket() throws Exception {
		ComposeCommand compose = compose(Map.of("docker inspect", "sha256:self\n", "docker run", ""));
		compose.setVersion(new ContainerLabels("nwui", "/srv/a b", List.of("/srv/a b/one.yml"), List.of("/etc/nwui/1.env", "/etc/nwui/2.env")), "5.10.23");
		// 根目錄唯讀：連結指到沒有掛進來的地方時寫不進去，不會寫到容器自己的檔案
		assertEquals("docker run --rm --name nwui-upgrade-ID --pull never --network none --read-only"
				+ " --mount type=bind,source=/etc/nwui,target=/etc/nwui --mount type=bind,source=/srv/a b,target=/srv/a b"
				+ " --entrypoint java sha256:self -Xmx64m -cp /home/nginxWebUI.jar com.cym.upgrade.UpgraderMain set-env /etc/nwui/1.env /etc/nwui/2.env 5.10.23",
				lastCommand());
		compose.setVersion(new ContainerLabels("nwui", "/srv/a b", List.of("/srv/a b/one.yml"), List.of()), "5.10.23");
		assertTrue(lastCommand().endsWith(" set-env /srv/a b/.env 5.10.23"), lastCommand());
		assertThrows(IOException.class, () -> compose(Map.of("docker inspect", "sha256:self\n"))
				.setVersion(new ContainerLabels("nwui", "/srv", List.of("/srv/one.yml"), List.of()), "5.10.23"));
	}

	@Test
	void replacesTheUpgraderFromOutside() throws Exception {
		ComposeCommand compose = compose(Map.of("docker inspect", "sha256:self\n", "docker run", "", "docker wait", "0\n"));
		compose.replaceSelf(new ContainerLabels("nwui", "/srv", List.of("/srv/one.yml"), List.of()), "5.10.23", "5.10.22");
		String run = commands.get(commands.size() - 2).replaceAll("nwui-upgrade-[0-9a-f]+", "nwui-upgrade-ID");
		assertTrue(run.startsWith("docker run --detach --rm --name nwui-upgrade-ID --pull never --network none "), run);
		assertTrue(run.contains(" HOME=/root sh -c "), run);
		assertTrue(run.endsWith(" sh 5.10.23 5.10.22 docker compose --project-name nwui --project-directory /srv --file /srv/one.yml"
				+ " up -d --no-deps --pull never --wait --wait-timeout 180 upgrader"), run);
		assertEquals("docker wait nwui-upgrade-ID", lastCommand());
	}

	@Test
	void theImageMayHaveSpacesAroundIt() throws Exception {
		ContainerLabels labels = new ContainerLabels("nwui", "/srv", List.of("/srv/one.yml"), List.of());
		compose(Map.of("docker inspect", "sha256:self\n", "docker run", "other:5.10.23\n  web:5.10.23 \r\n"))
				.requireImage(labels, "nginxwebui", "5.10.23", "web:5.10.23");
		assertThrows(IOException.class, () -> compose(Map.of("docker inspect", "sha256:self\n", "docker run", "my/web:5.10.23\nweb:5.10.23-x\n"))
				.requireImage(labels, "nginxwebui", "5.10.23", "web:5.10.23"));
	}

	private static Map<String, ContainerLabels> labels(Map<String, ComposeCommand.Running> running) {
		Map<String, ContainerLabels> labels = new LinkedHashMap<>();
		running.forEach((service, now) -> labels.put(service, now.labels()));
		return labels;
	}

	private static <T> T last(List<T> all) {
		return all.get(all.size() - 1);
	}

	/** 一次性容器的名稱每次不同。 */
	private String lastCommand() {
		return last(commands).replaceAll("nwui-upgrade-[0-9a-f]+", "nwui-upgrade-ID");
	}

	private static JSONObject labels(String files, String env) {
		return new JSONObject().set("com.docker.compose.project", "nwui").set("com.docker.compose.project.working_dir", "/srv/a b")
				.set("com.docker.compose.project.config_files", files).set("com.docker.compose.project.environment_file", env);
	}

	private ComposeCommand compose(Map<String, String> answers) {
		commands.clear();
		return new ComposeCommand(command -> {
			commands.add(String.join(" ", command.args()));
			String out = answers.get(String.join(" ", command.args().subList(0, 2)));
			return new DockerCli.Result(out == null ? 1 : 0, out == null ? "" : out, "");
		}, "self", 1);
	}
}
