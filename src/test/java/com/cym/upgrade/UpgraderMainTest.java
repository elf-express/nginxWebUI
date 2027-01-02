package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.Channels;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;

import com.cym.upgrade.UpgradeProgress.Phase;

@Timeout(30)
class UpgraderMainTest {
	@TempDir
	Path dir;
	private UpgraderMain.Server server;
	private UpgradeClient client;

	@BeforeEach
	void start() throws IOException {
		// 上次沒收掉的檔案不能擋住啟動
		Files.writeString(dir.resolve(UpgradeClient.SOCKET), "stale");
		server = serve(Duration.ofSeconds(10));
		client = new UpgradeClient(dir);
	}

	@AfterEach
	void stop() throws IOException {
		server.close();
	}

	@Test
	void socketIsPrivate() throws Exception {
		assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(dir.resolve(UpgradeClient.SOCKET))));
		assertEquals(1, Files.list(dir).count());
	}

	@Test
	void clientAndServerAgree() throws Exception {
		UpgradeProgress answer = client.call("prepare", "job-1", "5.10.23", false);
		assertNull(answer.refused);
		assertEquals(Phase.preparing, answer.phase);
		assertEquals("5.10.22", answer.from);
		assertEquals("jobId", client.call("status", "other", null, false).refused);
		assertEquals("phase", client.call("execute", "job-1", null, false).refused);
		answer = client.call("status", null, null, true);
		assertEquals("job-1", answer.jobId);
		assertEquals(Boolean.TRUE, answer.healthy);
		assertNull(client.call("status", null, null, false).healthy);
	}

	@Test
	void badRequestsAreAnsweredAndTheServerSurvives() throws Exception {
		assertEquals("request", raw("nonsense\n").refused);
		assertEquals("request", raw("{\"v\":1,\"op\":\"status\"}\n{\"v\":1,\"op\":\"status\"}\n").refused);
		assertEquals("request", raw(" ".repeat(UpgradeRequest.MAX_BYTES) + "\n").refused);
		assertEquals("request", raw("x".repeat(100_000) + "\n").refused);
		assertEquals("request", client.call("status", null, "1\",\"image\":\"evil", false).refused);
		assertEquals("request", client.call("stop", null, null, false).refused);
		assertNull(client.call("status", null, null, false).refused);
	}

	@Test
	void theLimitCountsTheLineWithoutItsNewline() throws Exception {
		String line = "{\"v\":1,\"op\":\"status\"}";
		String biggest = line + " ".repeat(UpgradeRequest.MAX_BYTES - line.length());
		assertNull(raw(biggest + "\n").refused);
		assertEquals("request", raw(biggest + " \n").refused);
	}

	@Test
	void leftoversInTheSharedFolderDoNotBlockTheStart() throws Exception {
		server.close();
		Path victim = Files.writeString(dir.resolve("victim"), "secret");
		Files.createDirectories(dir.resolve(UpgradeClient.SOCKET + ".tmp").resolve("child"));
		Files.createSymbolicLink(dir.resolve(UpgradeClient.SOCKET), victim);
		server = serve(Duration.ofSeconds(10));
		assertEquals(Phase.idle, client.call("status", null, null, false).phase);
		assertEquals("secret", Files.readString(victim));
	}

	@Test
	void aBrokenProgressWriteDropsOnlyThatConnection() throws Exception {
		Files.createDirectories(dir.resolve(UpgradeProgress.FILE).resolve("child"));
		assertThrows(IOException.class, () -> client.call("prepare", "job-1", "5.10.23", false));
		assertEquals(Phase.idle, client.call("status", null, null, false).phase);
	}

	@Test
	void stuckConnectionsDoNotBlockOthers() throws Exception {
		List<SocketChannel> stuck = new ArrayList<>();
		try {
			for (int i = 0; i < 5; i++) {
				SocketChannel channel = connect();
				channel.write(ByteBuffer.wrap("{\"v\":1".getBytes(StandardCharsets.UTF_8)));
				stuck.add(channel);
			}
			assertEquals(Phase.idle, client.call("status", null, null, false).phase);
		} finally {
			for (SocketChannel channel : stuck) {
				channel.close();
			}
		}
	}

	@Test
	void silentConnectionsAreClosedAndNothingRuns() throws Exception {
		server.close();
		server = serve(Duration.ofMillis(300));
		try (SocketChannel channel = connect()) {
			channel.write(ByteBuffer.wrap("{\"v\":1,\"op\":\"status\"}".getBytes(StandardCharsets.UTF_8)));
			assertEquals(-1, channel.read(ByteBuffer.allocate(16)));
		}
		assertEquals(Phase.idle, client.call("status", null, null, false).phase);
	}

	@Test
	void clientGivesUpWhenNobodyAnswers() throws Exception {
		server.close();
		assertThrows(IOException.class, () -> client.call("status", null, null, false));
		try (var silent = java.nio.channels.ServerSocketChannel.open(StandardProtocolFamily.UNIX)) {
			silent.bind(UnixDomainSocketAddress.of(dir.resolve(UpgradeClient.SOCKET)));
			UpgradeClient impatient = new UpgradeClient(dir, Duration.ofMillis(300));
			assertThrows(IOException.class, () -> impatient.call("status", null, null, false));
		}
	}

	@Test
	void healthCommandFollowsTheSocket() throws Exception {
		assertEquals(0, UpgraderMain.run(new String[] { "health" }, dir));
		assertEquals(2, UpgraderMain.run(new String[] { "nope" }, dir));
		server.close();
		assertEquals(1, UpgraderMain.run(new String[] { "health" }, dir));
	}

	@Test
	void checkNginxFollowsTheRulesOfNginxWebUi() throws Exception {
		Path conf = Files.writeString(dir.resolve("nginx.conf"), "events {}");
		java.io.PrintStream out = System.out;
		java.io.ByteArrayOutputStream printed = new java.io.ByteArrayOutputStream();
		try {
			System.setOut(new java.io.PrintStream(printed, true));
			for (String[] paths : new String[][] { { "nginx", conf.toString(), "" }, { "nginx", conf.toString(), dir.toString() },
					{ "nginx ", conf.toString(), "" }, { "nginx", conf + " ", "" }, { "nginx", dir.resolve("none.conf").toString(), "" },
					{ "nginx", conf.toString(), dir.resolve("none").toString() } }) {
				assertEquals(0, UpgraderMain.run(new String[] { "check-nginx", paths[0], paths[1], paths[2] }, dir));
			}
		} finally {
			System.setOut(out);
			com.cym.utils.NginxPathGuard.resetDefaults();
		}
		assertEquals(java.util.List.of("usable", "usable", "unusable", "unusable", "unusable", "unusable"), printed.toString().lines().toList());
	}

	@Test
	void setEnvCommandWritesTheVersion() throws Exception {
		Path first = Files.writeString(dir.resolve("1.env"), "NGINX_WEBUI_VERSION=latest\n");
		Path second = Files.writeString(dir.resolve("2.env"), "A=1\n");
		assertEquals(0, UpgraderMain.run(new String[] { "set-env", first.toString(), second.toString(), "5.10.23" }, dir));
		assertEquals("NGINX_WEBUI_VERSION=5.10.23\n", Files.readString(first));
		assertEquals("A=1\n", Files.readString(second));
		assertEquals(1, UpgraderMain.run(new String[] { "set-env", first.toString(), "latest" }, dir));
		assertEquals(2, UpgraderMain.run(new String[] { "set-env", "5.10.23" }, dir));
		assertEquals("NGINX_WEBUI_VERSION=5.10.23\n", Files.readString(first));
	}

	private UpgraderMain.Server serve(Duration readTimeout) throws IOException {
		UpgradeJob job = new UpgradeJob(dir, new ComposeCommand(UpgradeJobTest.NO_DOCKER, "self", 1), null, new UpgradeJobTest.Health(),
				() -> "5.10.22", () -> "5.10.22", () -> "{\"tag_name\":\"v5.10.23\",\"html_url\":\"https://github.com/elf-express/nginxWebUI/releases/tag/v5.10.23\"}",
				UpgradeJobTest.CLOCK, task -> {
				});
		UpgraderMain.Server started = new UpgraderMain.Server(dir, job, readTimeout);
		Thread thread = new Thread(started::serve);
		thread.setDaemon(true);
		thread.start();
		return started;
	}

	private SocketChannel connect() throws IOException {
		return SocketChannel.open(UnixDomainSocketAddress.of(dir.resolve(UpgradeClient.SOCKET)));
	}

	private UpgradeProgress raw(String text) throws IOException {
		try (SocketChannel channel = connect()) {
			ByteBuffer buffer = ByteBuffer.wrap(text.getBytes(StandardCharsets.UTF_8));
			while (buffer.hasRemaining()) {
				channel.write(buffer);
			}
			return UpgradeProgress.parse(new String(Channels.newInputStream(channel).readAllBytes(), StandardCharsets.UTF_8));
		}
	}
}
