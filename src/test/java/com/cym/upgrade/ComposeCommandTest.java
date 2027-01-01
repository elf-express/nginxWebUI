package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.time.Duration;
import java.util.ArrayList;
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
		assertEquals("docker run --rm --pull never --network none -v /var/run/docker.sock:/var/run/docker.sock"
				+ " --mount type=bind,source=/etc/nwui,target=/etc/nwui,readonly"
				+ " --mount type=bind,source=/srv/a b,target=/srv/a b,readonly"
				+ " --mount type=bind,\"source=/srv/x,y\",\"target=/srv/x,y\",readonly"
				+ " --workdir /srv/a b --entrypoint env sha256:self -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root"
				+ " NGINX_WEBUI_VERSION=5.10.23 docker compose --project-name nwui --project-directory /srv/a b --env-file /etc/nwui/prod.env"
				+ " --file /srv/a b/one.yml --file /srv/a b/sub/two.yml --file /srv/x,y/three.yml config --images crowdsec",
				commands.get(commands.size() - 1));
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
