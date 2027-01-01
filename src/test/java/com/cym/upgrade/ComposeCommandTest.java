package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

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

	private ComposeCommand compose(Map<String, String> answers) {
		commands.clear();
		return new ComposeCommand(command -> {
			commands.add(String.join(" ", command.args()));
			String out = answers.get(String.join(" ", command.args().subList(0, 2)));
			return new DockerCli.Result(out == null ? 1 : 0, out == null ? "" : out, "");
		}, "self");
	}
}
