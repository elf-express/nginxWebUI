package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.function.Supplier;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.upgrade.UpgradeProgress.Phase;
import com.cym.upgrade.UpgradeRequest.Op;
import com.cym.utils.GithubReleaseFetcher;
import com.sun.net.httpserver.HttpServer;

class UpgradeRequestTest {
	private static final String CURRENT = "5.10.22";
	private static final String LATEST = "{\"tag_name\":\"v5.10.23\",\"html_url\":\"https://github.com/elf-express/nginxWebUI/releases/tag/v5.10.23\"}";

	@TempDir
	Path dir;

	@Test
	void parsesTheFiveOps() throws Exception {
		for (Op op : Op.values()) {
			assertEquals(new UpgradeRequest(op, "job-1", "5.10.23", false),
					UpgradeRequest.parse("{\"v\":1,\"op\":\"" + op + "\",\"jobId\":\"job-1\",\"version\":\"5.10.23\"}"));
		}
		assertEquals(new UpgradeRequest(Op.status, null, null, false), UpgradeRequest.parse("{\"v\":1,\"op\":\"status\"}"));
		assertEquals(new UpgradeRequest(Op.status, null, null, true), UpgradeRequest.parse(" { \"op\" : \"status\" , \"v\" : 1 , \"health\" : true } "));
	}

	@ParameterizedTest
	@ValueSource(strings = {
			"{\"v\":1,\"op\":\"prepare\",\"jobId\":\"a\",\"version\":\"5.10.23\",\"image\":\"evil/nginx\"}",
			"{\"v\":1,\"op\":\"prepare\",\"jobId\":\"a\",\"version\":\"5.10.23\",\"url\":\"http://evil/\"}",
			"{\"v\":1,\"op\":\"status\",\"image\":{\"name\":\"evil/nginx\"}}",
			"{\"v\":1,\"op\":\"prepare\",\"jobId\":\"a\",\"version\":\"5.10.23\",\"health\":true}" })
	void refusesUnknownFields(String line) {
		assertRefused(line);
	}

	@ParameterizedTest
	@ValueSource(strings = { "", "{", "{}", "[]", "null", "status", "{\"v\":1,\"op\":\"status\"", "{\"v\":1,\"op\":\"status\",}", "{\"v\":1,\"op\":\"status\"}{}",
			"{\"v\":1,\"op\":\"status\"} x", "{\"v\":1 \"op\":\"status\"}", "{'v':1,'op':'status'}", "{v:1,op:status}", "{\"op\":\"status\"}",
			"{\"v\":2,\"op\":\"status\"}", "{\"v\":\"1\",\"op\":\"status\"}", "{\"v\":1}", "{\"v\":1,\"op\":\"stop\"}", "{\"v\":1,\"op\":1}",
			"{\"v\":1,\"op\":\"status\",\"op\":\"execute\"}", "{\"v\":1,\"op\":\"status\",\"health\":\"true\"}", "{\"v\":1,\"op\":\"status\",\"health\":false}",
			"{\"v\":1,\"op\":\"execute\"}", "{\"v\":1,\"op\":\"execute\",\"jobId\":\"\"}", "{\"v\":1,\"op\":\"execute\",\"jobId\":\"../a\"}",
			"{\"v\":1,\"op\":\"execute\",\"jobId\":null}", "{\"v\":1,\"op\":\"execute\",\"jobId\":7}", "{\"v\":1,\"op\":\"execute\",\"jobId\":\"a\\u0062\"}",
			"{\"v\":1,\"op\":\"prepare\",\"jobId\":\"a\",\"version\":5}" })
	@NullSource
	void refusesOversizedOrBrokenJson(String line) {
		assertRefused(line);
	}

	@Test
	void refusesOversizedOrBrokenJson() throws Exception {
		String line = "{\"v\":1,\"op\":\"status\"}";
		String biggest = line + " ".repeat(UpgradeRequest.MAX_BYTES - line.length());
		assertEquals(Op.status, UpgradeRequest.parse(biggest).op());
		assertRefused(biggest + " ");
		assertRefused("{\"v\":1,\"op\":\"execute\",\"jobId\":\"" + "a".repeat(65) + "\"}");
	}

	@ParameterizedTest
	@ValueSource(strings = { "5.10", "v5.10.23", "5.10.23-rc1", "", "5.10.23.1", " 5.10.23", "5.10.22", "5.10.21", "4.99.99", "5.10.24", "5.10.023", "latest" })
	@NullSource
	void refusesBadVersions(String version) throws Exception {
		assertRefused("version", version, () -> CURRENT, () -> LATEST);
	}

	@Test
	void refusesWhenTheRunningVersionIsUnknown() throws Exception {
		assertRefused("version", "5.10.23", () -> null, () -> LATEST);
	}

	@Test
	void refusesBadVersionsWhenGithubCannotAnswer() throws Exception {
		assertRefused("release", "5.10.23", () -> CURRENT, () -> null);
		assertRefused("release", "5.10.23", () -> CURRENT, () -> "{\"message\":\"rate limit\"}");
		HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		String url = "http://127.0.0.1:" + server.getAddress().getPort();
		server.createContext("/", exchange -> {
			exchange.sendResponseHeaders(403, 0);
			exchange.getResponseBody().write(LATEST.getBytes());
			exchange.close();
		});
		server.start();
		try {
			assertRefused("release", "5.10.23", () -> CURRENT, () -> GithubReleaseFetcher.fetch(url));
		} finally {
			server.stop(0);
		}
		assertRefused("release", "5.10.23", () -> CURRENT, () -> GithubReleaseFetcher.fetch(url));
	}

	@Test
	void acceptsTheLatestReleaseOnly() throws Exception {
		UpgradeProgress answer = prepare("5.10.23", () -> CURRENT, () -> LATEST);
		assertNull(answer.refused);
		assertEquals(Phase.preparing, answer.phase);
		assertEquals(CURRENT, answer.from);
		assertEquals("5.10.23", answer.to);
	}

	private UpgradeProgress prepare(String version, Supplier<String> current, Supplier<String> latest) throws Exception {
		UpgradeJob job = new UpgradeJob(dir, new ComposeCommand(UpgradeJobTest.NO_DOCKER, "self", 1), null, new UpgradeJobTest.Health(), current,
				() -> null, latest, UpgradeJobTest.CLOCK, task -> {
				});
		return job.handle(new UpgradeRequest(Op.prepare, "job-1", version, false));
	}

	private void assertRefused(String code, String version, Supplier<String> current, Supplier<String> latest) throws Exception {
		UpgradeProgress answer = prepare(version, current, latest);
		assertEquals(code, answer.refused);
		assertEquals(Phase.idle, answer.phase);
		assertFalse(Files.exists(dir.resolve(UpgradeProgress.FILE)));
	}

	private static void assertRefused(String line) {
		UpgradeRequest.Refused refused = assertThrows(UpgradeRequest.Refused.class, () -> UpgradeRequest.parse(line), line);
		assertEquals("request", refused.code);
	}
}
