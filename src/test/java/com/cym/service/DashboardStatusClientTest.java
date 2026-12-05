package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

/** 監控端點用戶端（E-485）：固定網址、1 秒逾時、不跟轉址、token 不符或解析失敗都算失敗 */
class DashboardStatusClientTest {
	private static final String TOKEN = QpsMonitorConfTest.TOKEN;
	private static final String BODY = "Active connections: 2 \nserver accepts handled requests\n 16630948 16630947 31070465 \nReading: 0 Writing: 1 Waiting: 1 \n";

	private HttpServer server;
	private final AtomicInteger redirectHits = new AtomicInteger();

	@BeforeEach
	void start() throws IOException {
		server = HttpServer.create(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0);
		server.setExecutor(Executors.newCachedThreadPool(r -> {
			Thread t = new Thread(r);
			t.setDaemon(true);
			return t;
		}));
	}

	@AfterEach
	void stop() {
		server.stop(0);
	}

	private int port() {
		return server.getAddress().getPort();
	}

	private void serve(int status, String token, String body, long delayMs) {
		server.createContext(QpsMonitorConf.PATH, ex -> {
			if (delayMs > 0) {
				try {
					Thread.sleep(delayMs);
				} catch (InterruptedException e) {
					Thread.currentThread().interrupt();
				}
			}
			if (token != null) {
				ex.getResponseHeaders().add(QpsMonitorConf.TOKEN_HEADER, token);
			}
			reply(ex, status, body);
		});
		server.start();
	}

	private static void reply(HttpExchange ex, int status, String body) throws IOException {
		byte[] bytes = body.getBytes(StandardCharsets.US_ASCII);
		ex.sendResponseHeaders(status, bytes.length == 0 ? -1 : bytes.length);
		if (bytes.length > 0) {
			try (OutputStream out = ex.getResponseBody()) {
				out.write(bytes);
			}
		}
		ex.close();
	}

	@Test
	void parsesCountersWhenTokenMatches() {
		serve(200, TOKEN, BODY, 0);

		DashboardStatusClient.Probe probe = DashboardStatusClient.fetch(port(), TOKEN);

		assertTrue(probe.ok(), String.valueOf(probe.error()));
		assertEquals(new DashboardStatusClient.Counters(16630948L, 16630947L, 31070465L), probe.counters());
	}

	@Test
	void wrongTokenIsMismatch() {
		serve(200, "other-token-other-token-other-token-123", BODY, 0);

		DashboardStatusClient.Probe probe = DashboardStatusClient.fetch(port(), TOKEN);

		assertFalse(probe.ok());
		assertEquals(DashboardStatusClient.TOKEN_MISMATCH, probe.error());
	}

	@Test
	void missingTokenIsMismatch() {
		serve(200, null, BODY, 0);

		assertEquals(DashboardStatusClient.TOKEN_MISMATCH, DashboardStatusClient.fetch(port(), TOKEN).error());
	}

	@Test
	void redirectIsNotFollowed() {
		server.createContext("/elsewhere", ex -> {
			redirectHits.incrementAndGet();
			reply(ex, 200, BODY);
		});
		server.createContext(QpsMonitorConf.PATH, ex -> {
			ex.getResponseHeaders().add("Location", "http://127.0.0.1:" + port() + "/elsewhere");
			ex.getResponseHeaders().add(QpsMonitorConf.TOKEN_HEADER, TOKEN);
			reply(ex, 302, "");
		});
		server.start();

		assertEquals(DashboardStatusClient.FETCH_FAILED, DashboardStatusClient.fetch(port(), TOKEN).error());
		assertEquals(0, redirectHits.get());
	}

	@Test
	void non200IsFailure() {
		serve(404, TOKEN, "not found", 0);

		assertEquals(DashboardStatusClient.FETCH_FAILED, DashboardStatusClient.fetch(port(), TOKEN).error());
	}

	@Test
	void unparseableBodyIsFailure() {
		serve(200, TOKEN, "hello", 0);

		assertEquals(DashboardStatusClient.FETCH_FAILED, DashboardStatusClient.fetch(port(), TOKEN).error());
	}

	@Test
	void closedPortIsFailure() throws IOException {
		int closed;
		try (ServerSocket socket = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
			closed = socket.getLocalPort();
		}

		assertEquals(DashboardStatusClient.FETCH_FAILED, DashboardStatusClient.fetch(closed, TOKEN).error());
	}

	@Test
	void slowResponseTimesOut() {
		serve(200, TOKEN, BODY, 3000);

		long started = System.nanoTime();
		DashboardStatusClient.Probe probe = DashboardStatusClient.fetch(port(), TOKEN);
		long elapsedMs = (System.nanoTime() - started) / 1_000_000L;

		assertEquals(DashboardStatusClient.FETCH_FAILED, probe.error());
		assertTrue(elapsedMs < 2500, "elapsed " + elapsedMs + "ms");
	}

	@Test
	void otherStatusesAreFailure() {
		AtomicInteger status = new AtomicInteger();
		server.createContext(QpsMonitorConf.PATH, ex -> {
			ex.getResponseHeaders().add(QpsMonitorConf.TOKEN_HEADER, TOKEN);
			reply(ex, status.get(), BODY);
		});
		server.start();

		for (int code : new int[] { 201, 301, 403, 500, 503 }) {
			status.set(code);
			assertEquals(DashboardStatusClient.FETCH_FAILED, DashboardStatusClient.fetch(port(), TOKEN).error(), "status " + code);
		}
	}

	@Test
	void oversizedHeadersAreFailure() {
		server.createContext(QpsMonitorConf.PATH, ex -> {
			ex.getResponseHeaders().add(QpsMonitorConf.TOKEN_HEADER, TOKEN);
			ex.getResponseHeaders().add("X-Padding", "a".repeat(DashboardStatusClient.MAX_HEADER));
			reply(ex, 200, BODY);
		});
		server.start();

		long started = System.nanoTime();
		DashboardStatusClient.Probe probe = DashboardStatusClient.fetch(port(), TOKEN);
		long elapsedMs = (System.nanoTime() - started) / 1_000_000L;

		assertEquals(DashboardStatusClient.FETCH_FAILED, probe.error());
		assertTrue(elapsedMs < 1000, "elapsed " + elapsedMs + "ms");
	}

	@Test
	void droppedConnectionIsNotRetried() throws Exception {
		AtomicInteger accepts = new AtomicInteger();
		try (RawServer raw = new RawServer(socket -> {
			accepts.incrementAndGet();
			readRequest(socket);
		})) {
			assertEquals(DashboardStatusClient.FETCH_FAILED, DashboardStatusClient.fetch(raw.port(), TOKEN).error());
			Thread.sleep(300);
		}

		assertEquals(1, accepts.get());
	}

	@Test
	void sendsFixedHttp10RequestAndAcceptsRawResponse() throws Exception {
		AtomicReference<String> request = new AtomicReference<>();
		try (RawServer raw = new RawServer(socket -> {
			request.set(readRequest(socket));
			socket.getOutputStream().write(("HTTP/1.1 200 OK\r\nserver: nginx\r\nx-nwu-status-token: " + TOKEN
					+ "\r\nConnection: close\r\n\r\n" + BODY).getBytes(StandardCharsets.US_ASCII));
		})) {
			DashboardStatusClient.Probe probe = DashboardStatusClient.fetch(raw.port(), TOKEN);

			assertTrue(probe.ok(), String.valueOf(probe.error()));
			assertEquals(new DashboardStatusClient.Counters(16630948L, 16630947L, 31070465L), probe.counters());
			assertEquals("GET /__nginxwebui_status HTTP/1.0\r\nHost: 127.0.0.1:" + raw.port()
					+ "\r\nConnection: close\r\n\r\n", request.get());
		}
	}

	@Test
	void transferEncodingIsFailure() throws Exception {
		assertRawFails(okHead("Transfer-Encoding: chunked\r\n") + Integer.toHexString(BODY.length()) + "\r\n" + BODY + "\r\n0\r\n\r\n");
	}

	@Test
	void tricklingResponseHitsOverallDeadline() throws Exception {
		try (RawServer raw = new RawServer(socket -> {
			readRequest(socket);
			OutputStream out = socket.getOutputStream();
			// 用戶端斷線或測試關閉 server 後寫入會丟 IOException，handler 隨即結束
			for (byte b : ("HTTP/1.0 200 OK\r\n" + QpsMonitorConf.TOKEN_HEADER + ": " + TOKEN + "\r\n\r\n" + BODY)
					.getBytes(StandardCharsets.US_ASCII)) {
				out.write(b);
				out.flush();
				sleep(300);
			}
		})) {
			long started = System.nanoTime();
			DashboardStatusClient.Probe probe = DashboardStatusClient.fetch(raw.port(), TOKEN);
			long elapsedMs = (System.nanoTime() - started) / 1_000_000L;

			assertEquals(DashboardStatusClient.FETCH_FAILED, probe.error());
			assertTrue(elapsedMs >= 1800, "elapsed " + elapsedMs + "ms");
			assertTrue(elapsedMs < 2800, "elapsed " + elapsedMs + "ms");
		}
	}

	@Test
	void contentLengthWithSignIsFailure() throws Exception {
		assertRawFails(okHead("Content-Length: +" + BODY.length() + "\r\n") + BODY);
	}

	@Test
	void contentLengthWithMoreThanTenDigitsIsFailure() throws Exception {
		assertRawFails(okHead("Content-Length: " + String.format("%011d", BODY.length()) + "\r\n") + BODY);
	}

	@Test
	void duplicateContentLengthIsFailure() throws Exception {
		assertRawFails(okHead("Content-Length: " + BODY.length() + "\r\nContent-Length: " + BODY.length() + "\r\n") + BODY);
	}

	@Test
	void negativeContentLengthIsFailure() throws Exception {
		assertRawFails(okHead("Content-Length: -5\r\n") + BODY);
	}

	@Test
	void contentLengthOfTenDigitsIsAccepted() throws Exception {
		try (RawServer raw = respond(okHead("Content-Length: " + String.format("%010d", BODY.length()) + "\r\n") + BODY)) {
			assertTrue(DashboardStatusClient.fetch(raw.port(), TOKEN).ok());
		}
	}

	@Test
	void duplicateTokenHeaderIsMismatch() throws Exception {
		try (RawServer raw = respond(okHead(QpsMonitorConf.TOKEN_HEADER + ": " + TOKEN + "\r\n") + BODY)) {
			assertEquals(DashboardStatusClient.TOKEN_MISMATCH, DashboardStatusClient.fetch(raw.port(), TOKEN).error());
		}
	}

	@Test
	void contentLengthLongerThanBodyThenCloseIsFailure() throws Exception {
		assertRawFails(okHead("Content-Length: " + (BODY.length() + 10) + "\r\n") + BODY);
	}

	@Test
	void keepAliveWithContentLengthSucceedsQuickly() throws Exception {
		try (RawServer raw = new RawServer(socket -> {
			readRequest(socket);
			socket.getOutputStream().write((okHead("Content-Length: " + BODY.length() + "\r\nConnection: keep-alive\r\n") + BODY)
					.getBytes(StandardCharsets.US_ASCII));
			socket.getOutputStream().flush();
			// 不關連線，等用戶端關閉（read 回 -1）或測試關閉 server
			socket.getInputStream().read();
		})) {
			long started = System.nanoTime();
			DashboardStatusClient.Probe probe = DashboardStatusClient.fetch(raw.port(), TOKEN);
			long elapsedMs = (System.nanoTime() - started) / 1_000_000L;

			assertTrue(probe.ok(), String.valueOf(probe.error()));
			assertEquals(new DashboardStatusClient.Counters(16630948L, 16630947L, 31070465L), probe.counters());
			assertTrue(elapsedMs < 500, "elapsed " + elapsedMs + "ms");
		}
	}

	@Test
	void headerSplitAcrossTwoWritesSucceeds() throws Exception {
		String response = okHead("") + BODY;
		int split = response.indexOf("\r\n") + 5;
		try (RawServer raw = new RawServer(socket -> {
			readRequest(socket);
			OutputStream out = socket.getOutputStream();
			out.write(response.substring(0, split).getBytes(StandardCharsets.US_ASCII));
			out.flush();
			sleep(100);
			out.write(response.substring(split).getBytes(StandardCharsets.US_ASCII));
			out.flush();
		})) {
			DashboardStatusClient.Probe probe = DashboardStatusClient.fetch(raw.port(), TOKEN);

			assertTrue(probe.ok(), String.valueOf(probe.error()));
		}
	}

	@Test
	void bodyOverLimitIsTruncatedAndStillParsed() throws Exception {
		String body = BODY + "x".repeat(DashboardStatusClient.MAX_BODY * 2);
		try (RawServer raw = respond(okHead("") + body)) {
			DashboardStatusClient.Probe probe = DashboardStatusClient.fetch(raw.port(), TOKEN);

			assertTrue(probe.ok(), String.valueOf(probe.error()));
			assertEquals(new DashboardStatusClient.Counters(16630948L, 16630947L, 31070465L), probe.counters());
		}
		try (RawServer raw = respond(okHead("Content-Length: " + body.length() + "\r\n") + body)) {
			DashboardStatusClient.Probe probe = DashboardStatusClient.fetch(raw.port(), TOKEN);

			assertTrue(probe.ok(), String.valueOf(probe.error()));
		}
	}

	@Test
	void lfOnlyResponseIsFailure() throws Exception {
		assertRawFails("HTTP/1.1 200 OK\n" + QpsMonitorConf.TOKEN_HEADER + ": " + TOKEN + "\n\n" + BODY);
	}

	@Test
	void fourDigitStatusIsFailure() throws Exception {
		assertRawFails("HTTP/1.1 2000\r\n" + QpsMonitorConf.TOKEN_HEADER + ": " + TOKEN + "\r\n\r\n" + BODY);
	}

	@Test
	void outOfRangePortIsFailureWithoutException() {
		assertEquals(DashboardStatusClient.FETCH_FAILED, assertDoesNotThrow(() -> DashboardStatusClient.fetch(-1, TOKEN)).error());
		assertEquals(DashboardStatusClient.FETCH_FAILED, assertDoesNotThrow(() -> DashboardStatusClient.fetch(65536, TOKEN)).error());
	}

	/** 200 狀態列加正確 token，再接 extra 標頭與空行 */
	private static String okHead(String extra) {
		return "HTTP/1.1 200 OK\r\n" + QpsMonitorConf.TOKEN_HEADER + ": " + TOKEN + "\r\n" + extra + "\r\n";
	}

	/** 讀完請求後送出固定回應並關閉連線 */
	private static RawServer respond(String response) throws IOException {
		return new RawServer(socket -> {
			readRequest(socket);
			socket.getOutputStream().write(response.getBytes(StandardCharsets.US_ASCII));
		});
	}

	private static void assertRawFails(String response) throws IOException {
		try (RawServer raw = respond(response)) {
			assertEquals(DashboardStatusClient.FETCH_FAILED, DashboardStatusClient.fetch(raw.port(), TOKEN).error());
		}
	}

	/** 原始 socket 伺服器：每次連線交給 handler 處理後關閉；關閉時一併關掉進行中的連線 */
	private static final class RawServer implements AutoCloseable {
		private final ServerSocket server;
		private final Set<Socket> open = ConcurrentHashMap.newKeySet();

		RawServer(RawHandler handler) throws IOException {
			server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
			Thread acceptor = new Thread(() -> {
				while (!server.isClosed()) {
					try (Socket socket = server.accept()) {
						open.add(socket);
						try {
							handler.handle(socket);
						} finally {
							open.remove(socket);
						}
					} catch (IOException e) {
						// 用戶端提前關閉或伺服器關閉都屬預期，繼續等下一個連線或結束
					}
				}
			});
			acceptor.setDaemon(true);
			acceptor.start();
		}

		int port() {
			return server.getLocalPort();
		}

		@Override
		public void close() throws IOException {
			server.close();
			for (Socket socket : open) {
				try {
					socket.close();
				} catch (IOException e) {
					// 已關閉的連線不需處理
				}
			}
		}
	}

	/** 讀到請求標頭結尾為止，回傳請求原文 */
	private static String readRequest(Socket socket) throws IOException {
		InputStream in = socket.getInputStream();
		StringBuilder sb = new StringBuilder();
		int c;
		while ((c = in.read()) >= 0) {
			sb.append((char) c);
			if (sb.length() >= 4 && sb.substring(sb.length() - 4).equals("\r\n\r\n")) {
				break;
			}
		}
		return sb.toString();
	}

	private static void sleep(long ms) {
		try {
			Thread.sleep(ms);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}

	@FunctionalInterface
	private interface RawHandler {
		void handle(Socket socket) throws IOException;
	}

	@Test
	void parseHandlesStubStatusFormat() {
		assertEquals(new DashboardStatusClient.Counters(1L, 2L, 3L),
				DashboardStatusClient.parse("server accepts handled requests\n 1 2 3 \n"));
		assertNull(DashboardStatusClient.parse("server accepts handled requests\n a b c\n"));
		assertNull(DashboardStatusClient.parse(""));
		assertNull(DashboardStatusClient.parse(null));
	}

	@Test
	void tokenComparison() {
		assertTrue(DashboardStatusClient.tokenMatches(TOKEN, TOKEN));
		assertTrue(DashboardStatusClient.tokenMatches(TOKEN, " " + TOKEN + " "));
		assertFalse(DashboardStatusClient.tokenMatches(TOKEN, TOKEN + "x"));
		assertFalse(DashboardStatusClient.tokenMatches(TOKEN, null));
		assertFalse(DashboardStatusClient.tokenMatches(null, TOKEN));
	}
}
