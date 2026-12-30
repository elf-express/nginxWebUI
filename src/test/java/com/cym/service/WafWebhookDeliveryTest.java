package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.ServerSocket;
import java.net.SocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.MethodSource;

import com.cym.model.Setting;
import com.cym.service.WafWebhookService.Delivery;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** E-952：WAF Webhook 的內容與傳送，收件端是本機的 HttpServer */
class WafWebhookDeliveryTest {
	private static final Delivery DELIVERED = new Delivery(true, null, null);

	/** 沒接 settingService：傳送與測試傳送只要讀寫設定就會 NullPointerException */
	private final WafWebhookService service = new WafWebhookService();

	private record Hit(String method, List<String> contentType, List<String> userAgent, String body) {
	}

	/** 綁 127.0.0.1 隨機埠的收件端，先記下請求再交給 reply 回應 */
	private static final class Receiver implements AutoCloseable {
		final List<Hit> hits = new CopyOnWriteArrayList<>();
		private final ExecutorService pool = Executors.newCachedThreadPool();
		private final HttpServer server;

		Receiver(HttpHandler reply) throws IOException {
			server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
			server.createContext("/", ex -> {
				hits.add(new Hit(ex.getRequestMethod(), ex.getRequestHeaders().get("Content-Type"),
						ex.getRequestHeaders().get("User-Agent"),
						new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)));
				reply.handle(ex);
			});
			server.setExecutor(pool);
			server.start();
		}

		static Receiver answering(int status) throws IOException {
			return new Receiver(ex -> ex.sendResponseHeaders(status, -1));
		}

		String url(String path) {
			return "http://127.0.0.1:" + server.getAddress().getPort() + path;
		}

		@Override
		public void close() {
			server.stop(0);
			pool.shutdownNow();
		}
	}

	/** 只換掉「真的發 HTTP 請求」那一步，記下每次呼叫 */
	private static final class CountingService extends WafWebhookService {
		final List<String> posts = new ArrayList<>();

		@Override
		Delivery post(String url, String json) {
			posts.add(url + " " + json);
			return DELIVERED;
		}
	}

	private static void sleepThenAnswer(HttpExchange ex, long ms) throws IOException {
		try {
			Thread.sleep(ms);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			return;
		}
		ex.sendResponseHeaders(200, -1);
	}

	/** 剛關閉、沒有人在聽的埠 */
	private static String refusedUrl(String path) throws IOException {
		try (ServerSocket socket = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
			return "http://127.0.0.1:" + socket.getLocalPort() + path;
		}
	}

	private static long millis(String iso) {
		return Instant.parse(iso).toEpochMilli();
	}

	@Test
	void formalPayloadMatchesTheSpecExample() throws IOException {
		String json = WafWebhookService.payload(false, 31, 25, 10, millis("2026-12-29T08:00:30Z"), millis("2026-12-29T08:10:30Z"),
				millis("2026-12-29T08:10:31.987Z"));

		assertEquals("{\"event\":\"waf.threshold_exceeded\",\"test\":false,\"blockedCount\":31,\"threshold\":25,\"windowMinutes\":10,"
				+ "\"windowStart\":\"2026-12-29T08:00:30Z\",\"windowEnd\":\"2026-12-29T08:10:30Z\",\"sentAt\":\"2026-12-29T08:10:31Z\"}",
				json);
		try (Receiver receiver = Receiver.answering(204)) {
			assertEquals(DELIVERED, service.send(receiver.url("/hook"), json));
			assertEquals(List.of(new Hit("POST", List.of("application/json; charset=utf-8"), List.of("nginxWebUI/WAF-webhook"), json)),
					receiver.hits);
		}
	}

	static Stream<Arguments> testNumbers() {
		return Stream.of( //
				Arguments.of("10", "0", 10, null), //
				Arguments.of(null, "1000001", null, null), //
				Arguments.of(" ", "abc", null, null), //
				Arguments.of("1.5", "-1", null, null), //
				Arguments.of("10", "25", 10, 25));
	}

	@ParameterizedTest
	@MethodSource("testNumbers")
	void testPayloadKeepsNullKeys(String windowMinutes, String threshold, Integer sentWindow, Integer sentThreshold)
			throws IOException {
		try (Receiver receiver = Receiver.answering(200)) {
			Instant before = Instant.now().truncatedTo(ChronoUnit.SECONDS);

			assertEquals(DELIVERED, service.test(receiver.url("/hook"), windowMinutes, threshold));

			Instant after = Instant.now();
			assertEquals(1, receiver.hits.size());
			String body = receiver.hits.get(0).body();
			String sentAt = JSONUtil.parseObj(body).getStr("sentAt");
			assertTrue(sentAt.matches("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z"), sentAt);
			assertFalse(Instant.parse(sentAt).isBefore(before), sentAt);
			assertFalse(Instant.parse(sentAt).isAfter(after), sentAt);
			// 整串比對：恰好 8 個鍵、順序固定、null 的鍵還在
			assertEquals("{\"event\":\"waf.test\",\"test\":true,\"blockedCount\":0,\"threshold\":" + sentThreshold
					+ ",\"windowMinutes\":" + sentWindow + ",\"windowStart\":null,\"windowEnd\":null,\"sentAt\":\"" + sentAt + "\"}", body);
		}
	}

	@Test
	void timeoutIsReported() throws IOException {
		try (Receiver receiver = new Receiver(ex -> sleepThenAnswer(ex, 1000))) {
			service.timeoutMs = 200;
			assertEquals(new Delivery(false, "timeout", null), service.send(receiver.url("/hook"), "{}"));

			// 每次傳送都重新讀 timeoutMs：放寬後同一個收件端就來得及
			service.timeoutMs = 10_000;
			assertEquals(DELIVERED, service.send(receiver.url("/hook"), "{}"));
		}
	}

	@Test
	void unfinishedResponseBodyIsNotAwaited() throws IOException {
		CountDownLatch release = new CountDownLatch(1);
		try (Receiver receiver = new Receiver(ex -> {
			ex.sendResponseHeaders(200, 0);
			ex.getResponseBody().write('x');
			ex.getResponseBody().flush();
			try {
				release.await(60, TimeUnit.SECONDS);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			}
			ex.close();
		})) {
			assertTimeoutPreemptively(Duration.ofSeconds(30), () -> {
				assertEquals(DELIVERED, service.send(receiver.url("/hook"), "{}"));
			});
		} finally {
			release.countDown();
		}
	}

	@Test
	void refusedAndUnknownHostAreUnreachable() throws IOException {
		Delivery unreachable = new Delivery(false, "unreachable", null);

		assertEquals(unreachable, service.send(refusedUrl("/hook"), "{}"));
		assertEquals(unreachable, service.send("http://nonexistent.invalid/hook", "{}"));
		// 語法檢查不看埠的範圍，HttpClient 丟的 IllegalArgumentException 不可外拋
		assertEquals(unreachable, service.send("http://127.0.0.1:99999/hook", "{}"));
	}

	/** sendAsync 會當場呼叫 ProxySelector，用它丟出訊息帶網址、又不是 IllegalArgumentException 的例外 */
	@Test
	void unexpectedRuntimeExceptionIsUnreachable() {
		ReflectUtil.setFieldValue(service, "http", HttpClient.newBuilder().proxy(new ProxySelector() {
			@Override
			public List<Proxy> select(URI uri) {
				throw new IllegalStateException(uri.toString());
			}

			@Override
			public void connectFailed(URI uri, SocketAddress address, IOException failure) {
			}
		}).build());

		try (LogCapture log = LogCapture.attach(WafWebhookService.class)) {
			assertEquals(new Delivery(false, "unreachable", null), service.send("http://127.0.0.1:8080/hook?token=s3cr3t-token", "{}"));
			assertEquals(List.of("WAF webhook delivery failed: reason=unreachable, httpStatus=null"), log.messages());
		}
	}

	@ParameterizedTest
	@CsvSource({ "http://169.254.169.254/hook,blocked", "ftp://127.0.0.1/hook,blocked", "http://nonexistent.invalid/hook,unreachable" })
	void blockedAddressSendsNothing(String url, String reason) {
		CountingService counting = new CountingService();

		assertEquals(new Delivery(false, reason, null), counting.send(url, "{}"));
		assertEquals(List.of(), counting.posts);

		// 對照：同一個替身遇到合格位址恰好被呼叫一次，證明它在傳送路徑上
		assertEquals(DELIVERED, counting.send("http://127.0.0.1:8080/hook", "{\"a\":1}"));
		assertEquals(List.of("http://127.0.0.1:8080/hook {\"a\":1}"), counting.posts);
	}

	@Test
	void non2xxIsHttpWithStatus() throws IOException {
		try (Receiver receiver = Receiver.answering(500)) {
			assertEquals(new Delivery(false, "http", 500), service.send(receiver.url("/hook"), "{}"));
			assertEquals(1, receiver.hits.size());
		}
	}

	@Test
	void redirectIsNotFollowed() throws IOException {
		try (Receiver target = Receiver.answering(200); Receiver receiver = new Receiver(ex -> {
			ex.getResponseHeaders().set("Location", target.url("/moved"));
			ex.sendResponseHeaders(302, -1);
		})) {
			assertEquals(new Delivery(false, "http", 302), service.send(receiver.url("/hook"), "{}"));
			assertEquals(1, receiver.hits.size());
			assertEquals(List.of(), target.hits);
		}
	}

	@Test
	void interruptIsKept() throws IOException {
		try (Receiver receiver = new Receiver(ex -> sleepThenAnswer(ex, 1000))) {
			Thread.currentThread().interrupt();
			Delivery delivery;
			boolean interrupted;
			try {
				delivery = service.send(receiver.url("/hook"), "{}");
			} finally {
				interrupted = Thread.interrupted();
			}
			assertEquals(new Delivery(false, "unreachable", null), delivery);
			assertTrue(interrupted);
		}
	}

	@Test
	void testDoesNotTouchSettings() throws IOException {
		InMemorySqlHelper sql = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		settings.sqlHelper = sql;
		service.settingService = settings;
		assertTrue(service.save("false", "https://hooks.example.test/waf", "30", "50"));
		settings.set(WafWebhookService.KEY_NOTIFIED_AT, "1798531200000");
		settings.set(WafWebhookService.KEY_FAILURE_AT, "1798531260000");
		settings.set(WafWebhookService.KEY_FAILURE, "timeout");
		Map<String, String> before = stored(sql);

		try (Receiver receiver = Receiver.answering(500)) {
			assertEquals(new Delivery(false, "http", 500), service.test(receiver.url("/hook"), "10", "25"));
			assertEquals(1, receiver.hits.size());
		}

		assertEquals(before, stored(sql));
	}

	/** setting 表的全部內容 */
	private static Map<String, String> stored(InMemorySqlHelper sql) {
		return sql.findAll(Setting.class).stream().collect(Collectors.toMap(Setting::getKey, Setting::getValue));
	}

	@Test
	void urlNeverLogged() throws IOException {
		String path = "/hook?token=s3cr3t-token";
		try (LogCapture log = LogCapture.attach(WafWebhookService.class); Receiver receiver = Receiver.answering(500)) {
			service.send(receiver.url(path), "{}");
			service.send(refusedUrl(path), "{}");
			service.send("http://127.0.0.1:99999" + path, "{}");
			service.send("http://169.254.169.254" + path, "{}");

			// 整份日誌逐則比對：只有原因碼與狀態碼
			assertEquals(List.of("WAF webhook delivery failed: reason=http, httpStatus=500",
					"WAF webhook delivery failed: reason=unreachable, httpStatus=null",
					"WAF webhook delivery failed: reason=unreachable, httpStatus=null",
					"WAF webhook delivery failed: reason=blocked, httpStatus=null"), log.messages());
			assertFalse(log.messages().toString().contains("s3cr3t-token"));
		}
	}
}
