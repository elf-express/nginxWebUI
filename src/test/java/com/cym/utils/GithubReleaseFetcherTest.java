package com.cym.utils;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.sun.net.httpserver.HttpServer;

class GithubReleaseFetcherTest {
	private HttpServer server;
	private String url;

	@BeforeEach
	void setUp() throws IOException {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		url = "http://127.0.0.1:" + server.getAddress().getPort();
		server.start();
	}

	@AfterEach
	void stop() {
		server.stop(0);
	}

	@Test
	void returnsBodyOn200WithHeaders() {
		String body = "{\"test\":\"版本\"}";
		AtomicReference<List<String>> request = new AtomicReference<>();
		server.createContext("/", exchange -> {
			try (exchange) {
				var headers = exchange.getRequestHeaders();
				request.set(List.of(exchange.getRequestMethod(), headers.getFirst("User-Agent"), headers.getFirst("Accept")));
				exchange.sendResponseHeaders(200, 0);
				exchange.getResponseBody().write(body.getBytes(StandardCharsets.UTF_8));
			}
		});
		assertEquals(body, GithubReleaseFetcher.fetch(url));
		assertEquals(List.of("GET", "nginxWebUI", "application/vnd.github+json"), request.get());
	}

	@Test
	void doesNotFollowRedirect() throws IOException {
		HttpServer target = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		AtomicInteger calls = new AtomicInteger();
		target.createContext("/", exchange -> {
			calls.incrementAndGet();
			exchange.close();
		});
		target.start();
		try {
			server.createContext("/", exchange -> {
				try (exchange) {
					exchange.getResponseHeaders().set("Location", "http://127.0.0.1:" + target.getAddress().getPort());
					exchange.sendResponseHeaders(301, -1);
				}
			});
			assertNull(GithubReleaseFetcher.fetch(url));
			assertEquals(0, calls.get());
		} finally {
			target.stop(0);
		}
	}

	private String fetchBytes(int size, boolean chunked) {
		server.createContext("/", exchange -> {
			try (exchange) {
				exchange.sendResponseHeaders(200, chunked ? 0 : size);
				exchange.getResponseBody().write(new byte[size]);
			}
		});
		return GithubReleaseFetcher.fetch(url);
	}

	@Test
	void oversizeWithLengthIsNull() {
		assertNull(fetchBytes(300_000, false));
	}

	@Test
	void oversizeChunkedIsNull() {
		assertNull(fetchBytes(300_000, true));
	}

	@Test
	void exactlyMaxBytesIsAccepted() {
		assertEquals(262144, fetchBytes(262144, false).length());
	}

	@Test
	void slowResponseTimesOut() {
		server.createContext("/", exchange -> {
			try (exchange) {
				Thread.sleep(5000);
				exchange.sendResponseHeaders(200, -1);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			}
		});
		long start = System.nanoTime();
		assertNull(GithubReleaseFetcher.fetch(url));
		long ms = (System.nanoTime() - start) / 1_000_000;
		assertTrue(ms >= 2500 && ms <= 4500, "elapsed ms: " + ms);
	}

	@Test
	void non200IsNull() {
		for (int status : List.of(404, 500)) {
			server.createContext("/" + status, exchange -> {
				try (exchange) {
					exchange.sendResponseHeaders(status, -1);
				}
			});
			assertNull(GithubReleaseFetcher.fetch(url + "/" + status));
		}
	}

	@Test
	void refusedConnectionIsNull() {
		server.stop(0);
		assertNull(GithubReleaseFetcher.fetch(url));
	}

	@Test
	void noCustomTlsOrHutoolHttp() throws IOException {
		for (String path : List.of("utils/GithubReleaseFetcher.java", "config/VersionConfig.java")) {
			String source = Files.readString(Path.of("src/main/java/com/cym", path));
			for (String forbidden : List.of("SSLSocketFactory", "HostnameVerifier", "cn.hutool.http", "nginxwebui.cn")) {
				assertFalse(source.contains(forbidden), forbidden);
			}
		}
	}
}
