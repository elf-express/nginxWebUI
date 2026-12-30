package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.LoggerFactory;

import com.cym.model.WafEvent;
import com.cym.model.WafEventRule;
import com.cym.testsupport.FakeLapi;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.utils.CrowdSecCredentials;
import com.sun.net.httpserver.HttpServer;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.classic.spi.ThrowableProxyUtil;
import ch.qos.logback.core.read.ListAppender;
import cn.hutool.json.JSONUtil;

/** E-945：同步結果是 ok 後判斷攔截量、冷卻與失敗紀錄。門檻 25、時間窗 10 分鐘，收件端是本機的 HttpServer */
class WafWebhookThresholdTest {
	private static final String MACHINE = "nginxwebui";
	private static final String PASSWORD = TestEnv.fixturePass("crowdsec-machine");
	private static final String KEY = "bouncer-key-0123456789";
	private static final long MIN = 60_000L;
	private static final long WINDOW = 10 * MIN;
	private static final String LOG = "log";
	private static final String TOKEN = "s3cr3t-token";
	private static final String BODY_MARKER = "b0dy-marker";
	private static final String TOKEN_PATH = "/hook?token=" + TOKEN;

	@TempDir
	Path tmp;

	private final Map<String, String> env = new HashMap<>();
	private FakeLapi lapi;
	private Receiver receiver;
	private InMemorySqlHelper sql;
	private SettingService settings;
	private WafWebhookService webhook;
	private long now = millis("2026-12-29T08:10:30Z");

	/** 綁 127.0.0.1 隨機埠的收件端，先記下本文再依 status、body、delayMs 回應 */
	private static final class Receiver implements AutoCloseable {
		final List<String> bodies = new CopyOnWriteArrayList<>();
		final CountDownLatch firstArrived = new CountDownLatch(1);
		volatile int status = 200;
		volatile String body = "";
		volatile long delayMs;
		private final ExecutorService pool = Executors.newCachedThreadPool();
		private final HttpServer server;

		Receiver() throws IOException {
			server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
			server.createContext("/", ex -> {
				bodies.add(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
				firstArrived.countDown();
				try {
					Thread.sleep(delayMs);
				} catch (InterruptedException e) {
					Thread.currentThread().interrupt();
					return;
				}
				byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
				ex.sendResponseHeaders(status, bytes.length == 0 ? -1 : bytes.length);
				if (bytes.length > 0) {
					ex.getResponseBody().write(bytes);
				}
				ex.close();
			});
			server.setExecutor(pool);
			server.start();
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

	/** 接住 com.cym 底下所有日誌，連同所附例外 */
	private static final class CymLog implements AutoCloseable {
		private final Logger logger = (Logger) LoggerFactory.getLogger("com.cym");
		private final ListAppender<ILoggingEvent> appender = new ListAppender<>();

		CymLog() {
			appender.start();
			logger.addAppender(appender);
		}

		/** Webhook 服務自己記的訊息 */
		List<String> webhookMessages() {
			return appender.list.stream().filter(e -> WafWebhookService.class.getName().equals(e.getLoggerName()))
					.map(ILoggingEvent::getFormattedMessage).toList();
		}

		/** 其中的 warn */
		List<String> webhookWarnings() {
			return appender.list.stream()
					.filter(e -> WafWebhookService.class.getName().equals(e.getLoggerName()) && e.getLevel() == Level.WARN)
					.map(ILoggingEvent::getFormattedMessage).toList();
		}

		void assertNoSecrets() {
			for (ILoggingEvent e : appender.list) {
				String text = e.getFormattedMessage()
						+ (e.getThrowableProxy() == null ? "" : "\n" + ThrowableProxyUtil.asString(e.getThrowableProxy()));
				assertFalse(text.contains(TOKEN), text);
				assertFalse(text.contains(BODY_MARKER), text);
			}
		}

		@Override
		public void close() {
			logger.detachAppender(appender);
			appender.stop();
		}
	}

	@BeforeEach
	void setUp() throws Exception {
		lapi = new FakeLapi(MACHINE, PASSWORD, KEY);
		env.put("CROWDSEC_LAPI_URL", lapi.url());
		env.put("CROWDSEC_MACHINE_PASSWORD", PASSWORD);
		env.put("CROWDSEC_BOUNCER_KEY", KEY);
		receiver = new Receiver();
		sql = new InMemorySqlHelper();
		settings = new SettingService();
		settings.sqlHelper = sql;
		webhook = wired(new WafWebhookService());
		webhook.executor = Runnable::run;
	}

	@AfterEach
	void tearDown() {
		receiver.close();
		lapi.close();
	}

	private WafWebhookService wired(WafWebhookService service) {
		service.settingService = settings;
		service.sqlHelper = sql;
		return service;
	}

	/** 接線同 WafEventSyncServiceTest.sync()，多接 webhook */
	private WafEventSyncService sync() {
		CrowdSecClient c = new CrowdSecClient();
		c.credentials = new CrowdSecCredentials(env::get, tmp.resolve("no-secrets"));
		c.clock = () -> now;
		WafEventService events = new WafEventService();
		events.sqlHelper = sql;
		events.countryOf = ip -> "TW";
		events.distinctHosts = from -> new ArrayList<>();
		WafEventSyncService s = new WafEventSyncService();
		s.clock = () -> now;
		s.settingService = settings;
		s.crowdSecClient = c;
		s.wafEventService = events;
		s.wafWebhookService = webhook;
		return s;
	}

	private static long millis(String iso) {
		return Instant.parse(iso).toEpochMilli();
	}

	private void enable(String url) {
		assertTrue(webhook.save("true", url, "10", "25"));
	}

	private WafEvent addEvent(long eventTime, String action) {
		WafEvent event = new WafEvent();
		event.setEventTime(eventTime);
		event.setAction(action);
		sql.insert(event);
		return event;
	}

	private void addEvents(int count, long eventTime, String action) {
		for (int i = 0; i < count; i++) {
			addEvent(eventTime, action);
		}
	}

	private void assertBlockedCounts(Integer... expected) {
		assertEquals(List.of(expected), receiver.bodies.stream().map(b -> JSONUtil.parseObj(b).getInt("blockedCount")).toList());
	}

	/** 剛關閉、沒有人在聽的埠 */
	private static String refusedUrl(String path) throws IOException {
		try (ServerSocket socket = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
			return "http://127.0.0.1:" + socket.getLocalPort() + path;
		}
	}

	@Test
	void disabledSendsNothing() {
		addEvents(100, now - MIN, WafEventService.ACTION_BLOCK);

		webhook.evaluate(now);
		assertBlockedCounts();

		// 三欄都有效，只是關閉
		assertTrue(webhook.save("false", receiver.url("/hook"), "10", "25"));
		webhook.evaluate(now);
		assertBlockedCounts();

		// 對照：同樣的資料，打開就會送
		enable(receiver.url("/hook"));
		webhook.evaluate(now);
		assertBlockedCounts(100);
	}

	@Test
	void overThresholdOnly() {
		enable(receiver.url("/hook"));
		addEvents(24, now - MIN, WafEventService.ACTION_BLOCK);
		WafEvent merged = addEvent(now - MIN, WafEventService.ACTION_BLOCK);
		for (int i = 0; i < 3; i++) {
			WafEventRule rule = new WafEventRule();
			rule.setEventId(merged.getId());
			rule.setAlertId(String.valueOf(i));
			rule.setEventTime(now - MIN);
			sql.insert(rule);
		}
		addEvents(10, now - MIN, LOG);

		webhook.evaluate(now);
		assertBlockedCounts();

		addEvent(now - MIN, WafEventService.ACTION_BLOCK);
		webhook.evaluate(now);
		assertEquals(1, receiver.bodies.size());
		String body = receiver.bodies.get(0);
		assertEquals("{\"event\":\"waf.threshold_exceeded\",\"test\":false,\"blockedCount\":26,\"threshold\":25,\"windowMinutes\":10,"
				+ "\"windowStart\":\"2026-12-29T08:00:30Z\",\"windowEnd\":\"2026-12-29T08:10:30Z\",\"sentAt\":\""
				+ JSONUtil.parseObj(body).getStr("sentAt") + "\"}", body);
	}

	@Test
	void windowBoundsAreInclusive() {
		enable(receiver.url("/hook"));
		addEvent(now - WINDOW - 1, WafEventService.ACTION_BLOCK);
		addEvent(now + 1, WafEventService.ACTION_BLOCK);
		addEvents(24, now - MIN, WafEventService.ACTION_BLOCK);
		addEvent(now - WINDOW, WafEventService.ACTION_BLOCK);
		webhook.evaluate(now);
		assertBlockedCounts();

		addEvent(now, WafEventService.ACTION_BLOCK);
		webhook.evaluate(now);
		assertBlockedCounts(26);
	}

	@Test
	void onlyOkSyncEvaluates() {
		enable(receiver.url("/hook"));
		addEvents(26, now - MIN, WafEventService.ACTION_BLOCK);
		WafEventSyncService s = sync();

		env.remove("CROWDSEC_MACHINE_PASSWORD");
		assertEquals(WafEventSyncService.NOT_CONFIGURED, s.sync(now).outcome());
		assertBlockedCounts();

		env.put("CROWDSEC_MACHINE_PASSWORD", PASSWORD);
		lapi.alertsStatus = 500;
		assertEquals(WafEventSyncService.FAILED, s.sync(now).outcome());
		assertBlockedCounts();

		// 外層同步拉取途中再同步一次：內層 busy 不送，外層 ok 才送
		lapi.alertsStatus = 0;
		AtomicReference<WafEventSyncService.SyncResult> inner = new AtomicReference<>();
		AtomicInteger sentWhileBusy = new AtomicInteger(-1);
		lapi.alertsResponder = q -> {
			inner.set(s.sync(now));
			sentWhileBusy.set(receiver.bodies.size());
			return "[]";
		};
		WafEventSyncService.SyncResult recovered = s.sync(now);
		assertEquals(WafEventSyncService.BUSY, inner.get().outcome());
		assertEquals(0, sentWhileBusy.get());
		assertEquals(WafEventSyncService.OK, recovered.outcome());
		assertEquals(0, recovered.added());
		assertBlockedCounts(26);
	}

	@Test
	void oneNotificationPerWindow() {
		enable(receiver.url("/hook"));
		addEvents(26, now, WafEventService.ACTION_BLOCK);
		webhook.evaluate(now);
		assertBlockedCounts(26);
		assertEquals(String.valueOf(now), settings.get(WafWebhookService.KEY_NOTIFIED_AT));

		addEvent(now + MIN, WafEventService.ACTION_BLOCK);
		webhook.evaluate(now + 5 * MIN);
		webhook.evaluate(now + WINDOW - 1);
		assertBlockedCounts(26);

		webhook.evaluate(now + WINDOW);
		assertBlockedCounts(26, 27);
		assertEquals(String.valueOf(now + WINDOW), settings.get(WafWebhookService.KEY_NOTIFIED_AT));
	}

	@Test
	void saveClearsCooldown() {
		enable(receiver.url("/hook"));
		addEvents(26, now - MIN, WafEventService.ACTION_BLOCK);
		webhook.evaluate(now);
		webhook.evaluate(now);
		assertBlockedCounts(26);

		enable(receiver.url("/hook"));
		webhook.evaluate(now);
		assertBlockedCounts(26, 26);
	}

	@Test
	void saveDuringDeliveryDiscardsOldResult() {
		addEvents(26, now - MIN, WafEventService.ACTION_BLOCK);
		for (WafWebhookService.Delivery oldResult : List.of(new WafWebhookService.Delivery(true, null, null),
				new WafWebhookService.Delivery(false, "http", 500))) {
			List<String> posts = new ArrayList<>();
			webhook = wired(new WafWebhookService() {
				@Override
				Delivery post(String url, String json) {
					posts.add(url + " " + JSONUtil.parseObj(json).getInt("threshold"));
					if (posts.size() > 1) {
						return new Delivery(true, null, null);
					}
					// 從另一條執行緒儲存：傳送時若還握著鎖，這裡會逾時
					assertTrue(CompletableFuture.supplyAsync(() -> save("true", "http://127.0.0.1:8080/new", "20", "10"))
							.orTimeout(10, TimeUnit.SECONDS).join());
					return oldResult;
				}
			});
			enable("http://127.0.0.1:8080/old");

			webhook.evaluate(now);
			assertEquals(List.of("http://127.0.0.1:8080/old 25"), posts);
			assertNull(settings.get(WafWebhookService.KEY_NOTIFIED_AT));
			assertNull(settings.get(WafWebhookService.KEY_FAILURE_AT));
			assertNull(settings.get(WafWebhookService.KEY_FAILURE));
			assertNull(settings.get(WafWebhookService.KEY_FAILURE_STATUS));

			// 沒有冷卻，下一次用新設定判斷並照常寫回
			webhook.evaluate(now);
			assertEquals(List.of("http://127.0.0.1:8080/old 25", "http://127.0.0.1:8080/new 10"), posts);
			assertEquals(String.valueOf(now), settings.get(WafWebhookService.KEY_NOTIFIED_AT));
		}
	}

	@Test
	void failureRetriesNextSyncWithoutCooldown() {
		enable(receiver.url(TOKEN_PATH));
		addEvents(26, now - MIN, WafEventService.ACTION_BLOCK);
		WafEventSyncService s = sync();
		receiver.status = 500;
		receiver.body = BODY_MARKER;

		try (CymLog log = new CymLog()) {
			long before = System.currentTimeMillis();
			assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
			long after = System.currentTimeMillis();

			WafWebhookService.Settings failed = webhook.settings();
			assertEquals("http", failed.lastFailure());
			assertEquals(500, failed.httpStatus());
			assertTrue(failed.lastFailureAt() >= before && failed.lastFailureAt() <= after, failed.toString());
			assertNull(settings.get(WafWebhookService.KEY_NOTIFIED_AT));
			assertBlockedCounts(26);

			now += MIN;
			receiver.status = 200;
			assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
			assertBlockedCounts(26, 26);
			assertEquals(String.valueOf(now), settings.get(WafWebhookService.KEY_NOTIFIED_AT));
			assertEquals(failed, webhook.settings());

			// 整份比對：失敗只記一則，只有原因碼與狀態碼
			assertEquals(List.of("WAF webhook delivery failed: reason=http, httpStatus=500"), log.webhookMessages());
			log.assertNoSecrets();
		}
	}

	@Test
	void exceptionLogsReasonOnly() throws IOException {
		enable(refusedUrl(TOKEN_PATH));
		addEvents(26, now - MIN, WafEventService.ACTION_BLOCK);

		try (CymLog log = new CymLog()) {
			assertEquals(WafEventSyncService.OK, sync().sync(now).outcome());

			assertEquals("unreachable", webhook.settings().lastFailure());
			assertNull(webhook.settings().httpStatus());
			assertEquals(List.of("WAF webhook delivery failed: reason=unreachable, httpStatus=null"), log.webhookMessages());
			log.assertNoSecrets();
		}
	}

	@Test
	void blockedAddressIsRecorded() {
		AtomicInteger posts = new AtomicInteger();
		webhook = wired(new WafWebhookService() {
			@Override
			Delivery post(String url, String json) {
				posts.incrementAndGet();
				return new Delivery(true, null, null);
			}
		});
		enable("http://169.254.169.254/hook");
		// 上一次失敗留下的狀態碼要一起移除
		settings.set(WafWebhookService.KEY_FAILURE_STATUS, "500");
		addEvents(26, now - MIN, WafEventService.ACTION_BLOCK);

		webhook.evaluate(now);

		assertEquals(0, posts.get());
		assertEquals("blocked", webhook.settings().lastFailure());
		assertNotNull(webhook.settings().lastFailureAt());
		assertNull(webhook.settings().httpStatus());
		assertNull(settings.get(WafWebhookService.KEY_NOTIFIED_AT));
	}

	@Test
	void syncDoesNotWaitForDelivery() throws Exception {
		AtomicInteger evaluations = new AtomicInteger();
		AtomicReference<Thread> worker = new AtomicReference<>();
		webhook = wired(new WafWebhookService() {
			@Override
			void evaluate(long at) {
				evaluations.incrementAndGet();
				worker.set(Thread.currentThread());
				super.evaluate(at);
			}
		});
		WafEventSyncService s = sync();
		// 先同步一次暖機（登入、載入類別），不算進下面的時間
		assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
		awaitWorker();
		assertEquals(1, evaluations.get());

		enable(receiver.url("/hook"));
		addEvents(26, now - MIN, WafEventService.ACTION_BLOCK);
		receiver.delayMs = 1500;
		long start = System.nanoTime();
		assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
		long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
		assertTrue(elapsedMs < 1000, "sync took " + elapsedMs + " ms");

		// 請求到了、回應還沒回：這時再來一次要略過，不是排在後面
		assertTrue(receiver.firstArrived.await(10, TimeUnit.SECONDS));
		webhook.onSyncOk(now);
		awaitWorker();
		assertEquals(2, evaluations.get());
		assertBlockedCounts(26);
		assertEquals(String.valueOf(now), settings.get(WafWebhookService.KEY_NOTIFIED_AT));
		assertTrue(worker.get().isDaemon());

		// 結束後就放開，下一次照常判斷（冷卻中，不送）
		webhook.onSyncOk(now);
		awaitWorker();
		assertEquals(3, evaluations.get());
		assertBlockedCounts(26);
	}

	/** 等單一背景執行緒把先前排進去的工作都做完 */
	private void awaitWorker() throws InterruptedException {
		CountDownLatch drained = new CountDownLatch(1);
		webhook.executor.execute(drained::countDown);
		assertTrue(drained.await(10, TimeUnit.SECONDS));
	}

	@Test
	void syncResultUnaffectedByWebhookError() {
		AtomicInteger evaluations = new AtomicInteger();
		webhook = wired(new WafWebhookService() {
			@Override
			void evaluate(long at) {
				if (evaluations.incrementAndGet() == 1) {
					throw new IllegalStateException(receiver.url(TOKEN_PATH));
				}
				super.evaluate(at);
			}
		});
		enable(receiver.url(TOKEN_PATH));
		addEvents(26, now - MIN, WafEventService.ACTION_BLOCK);
		WafEventSyncService s = sync();

		try (CymLog log = new CymLog()) {
			webhook.executor = task -> {
				throw new RejectedExecutionException(receiver.url(TOKEN_PATH));
			};
			assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
			assertEquals(0, evaluations.get());

			webhook.executor = Runnable::run;
			assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
			assertEquals(1, evaluations.get());
			assertBlockedCounts();

			// 拒收與例外之後都已放開，下一次照常送
			assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
			assertBlockedCounts(26);

			assertEquals(List.of("WAF webhook evaluation failed: RejectedExecutionException",
					"WAF webhook evaluation failed: IllegalStateException"), log.webhookMessages());
			log.assertNoSecrets();
		}
	}

	@Test
	void handOverErrorDoesNotBlockNextEvaluation() {
		enable(receiver.url("/hook"));
		addEvents(26, now - MIN, WafEventService.ACTION_BLOCK);

		// 背景執行緒建不出來：Error 照樣往外丟
		webhook.executor = task -> {
			throw new OutOfMemoryError("unable to create native thread");
		};
		assertThrows(OutOfMemoryError.class, () -> webhook.onSyncOk(now));
		assertBlockedCounts();

		webhook.executor = Runnable::run;
		webhook.onSyncOk(now);
		assertBlockedCounts(26);
	}

	@Test
	void repeatedEvaluationFailureWarnsOnce() {
		AtomicInteger evaluations = new AtomicInteger();
		webhook = wired(new WafWebhookService() {
			@Override
			void evaluate(long at) {
				// 只有第 3 次正常完成
				if (evaluations.incrementAndGet() != 3) {
					throw new IllegalStateException(receiver.url(TOKEN_PATH));
				}
			}
		});
		webhook.executor = Runnable::run;
		String warning = "WAF webhook evaluation failed: IllegalStateException";

		try (CymLog log = new CymLog()) {
			webhook.onSyncOk(now);
			webhook.onSyncOk(now);
			assertEquals(2, evaluations.get());
			assertEquals(List.of(warning), log.webhookWarnings());

			webhook.onSyncOk(now);
			webhook.onSyncOk(now);
			assertEquals(4, evaluations.get());
			assertEquals(List.of(warning, warning), log.webhookWarnings());
			log.assertNoSecrets();
		}
	}
}
