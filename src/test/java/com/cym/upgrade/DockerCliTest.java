package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;

import com.cym.upgrade.DockerCli.Command;
import com.cym.upgrade.DockerCli.Result;

class DockerCliTest {
	private final DockerCli cli = DockerCli.system();
	@TempDir
	Path dir;

	@Test
	void passesArgumentsWithoutAShell() {
		Result result = cli.run("printf", "%s|", "a b", "$HOME;id", "*");
		assertTrue(result.ok());
		assertEquals("a b|$HOME;id|*|", result.out());
	}

	@Test
	void streamsFilesAndPassesEnvironment() throws Exception {
		Path in = Files.writeString(dir.resolve("in"), "dump");
		Path out = dir.resolve("out");
		Result result = cli.run(Command.of("sh", "-c", "cat; printf %s \"$MORE\"").withEnv("MORE", "-x").withStdin(in).withStdout(out));
		assertTrue(result.ok());
		assertEquals("", result.out());
		assertEquals("dump-x", Files.readString(out));
	}

	@Test
	void failuresAreResultsAndHideSecrets() {
		Result result = cli.run(Command.of("sh", "-c", "echo \"bad $PW POSTGRES_PASSWORD=abc\" >&2; exit 3").withEnv("PW", "hunter2"));
		assertFalse(result.ok());
		assertEquals(3, result.exit());
		assertEquals("bad *** POSTGRES_PASSWORD=***", result.err().strip());
		assertEquals(127, cli.run("/no/such/program").exit());
		assertFalse(Command.of("docker", "run", "-e", "A=b").withEnv("PW", "hunter2").toString().contains("hunter2"));
	}

	@Test
	@Timeout(20)
	void killsTheWholeTreeOnTimeout() {
		Result result = cli.run(Command.of("sh", "-c", "sleep 60 & echo started; wait").withTimeout(Duration.ofMillis(500)));
		assertEquals(124, result.exit());
	}

	@Test
	@Timeout(60)
	void bigOutputNeitherBlocksNorFillsMemory() {
		Result result = cli.run("sh", "-c", "head -c 5000000 /dev/zero; head -c 5000000 /dev/zero >&2");
		assertTrue(result.ok());
		assertEquals(DockerCli.MAX_OUTPUT, result.out().length());
	}

	@Test
	void masksSecretsInFreeText() {
		assertEquals("postgresql://u:***@db/x", DockerCli.mask("postgresql://u:p4ss@db/x"));
		assertEquals("\"MCP_TOKEN\": *** and key=***", DockerCli.mask("\"MCP_TOKEN\": \"a b\" and key=zz"));
		assertEquals("no such image: nginxwebui:5.10.23", DockerCli.mask("no such image: nginxwebui:5.10.23"));
	}
}
