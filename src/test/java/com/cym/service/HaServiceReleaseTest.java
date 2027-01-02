package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTimeout;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.math.BigInteger;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.stream.Stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.HaConfig;
import com.cym.model.Setting;
import com.cym.testsupport.InMemorySqlHelper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

/** E-966：發 VIP 的釋放請求、核 keepalived 服務的回執 */
class HaServiceReleaseTest {
	private static final String VIP = "192.0.2.100";
	private static final HaConfig MASTER = new HaConfig("master", VIP, "7", "192.0.2.13", "192.0.2.12", "eth1", 24, 56,
			"Ha966abc");
	private static final String PENDING = "ha.releasePending";
	private static final String CONF = "keepalived.conf";
	private static final String REQUEST = "release.req";
	private static final String RECEIPT = "released.json";
	private static final String ID = "11111111-1111-4111-8111-111111111111";
	private static final String OTHER_ID = "22222222-2222-4222-8222-222222222222";
	private static final long TIME = 1_790_000_000_500L;
	/** 預期等不到回執的案例用的等待上限 */
	private static final long SHORT_WAIT_MS = 200;
	/** 比預設的等待上限短：超過就是不該等卻等了 */
	private static final Duration AT_ONCE = Duration.ofSeconds(5);
	private static final ObjectMapper JSON = new ObjectMapper();

	private interface Action {
		void run() throws IOException;
	}

	/** 記下每一步，以及那一步開始前 home/ha/ 裡有哪些檔案；另外可以在步驟之間插入動作 */
	private class RecordingService extends HaService {
		private Action afterRequest;
		private Action afterRemoveConf;

		@Override
		public void writeAtomic(Path target, String content) throws IOException {
			step("write " + target.getFileName());
			super.writeAtomic(target, content);
			Action action = afterRequest;
			afterRequest = null;
			if (action != null) {
				action.run();
			}
		}

		@Override
		public void removeConf() throws IOException {
			step("removeConf");
			super.removeConf();
			Action action = afterRemoveConf;
			afterRemoveConf = null;
			if (action != null) {
				action.run();
			}
		}
	}

	private record Running<T>(Thread thread, FutureTask<T> task) {
		T result() throws Exception {
			return task.get(10, TimeUnit.SECONDS);
		}
	}

	@TempDir
	Path home;

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final List<String> steps = Collections.synchronizedList(new ArrayList<>());
	private final List<Thread> threads = new ArrayList<>();
	private SettingService settings;
	private RecordingService service;
	/** 每次核回執都從讀 ha.releasePending 開始，用它在兩次核對之間插入動作 */
	private Action beforePendingRead;

	@BeforeEach
	void setUp() {
		// InMemorySqlHelper 不能同時讀寫，這裡有多條執行緒
		settings = new SettingService() {
			@Override
			public synchronized String get(String key) {
				if (PENDING.equals(key) && beforePendingRead != null) {
					try {
						beforePendingRead.run();
					} catch (IOException e) {
						throw new UncheckedIOException(e);
					}
				}
				return super.get(key);
			}

			@Override
			public synchronized void set(String key, String value) {
				if (PENDING.equals(key)) {
					step("pending");
				}
				super.set(key, value);
			}

			@Override
			public synchronized void remove(String key) {
				if (PENDING.equals(key)) {
					step("clearPending");
				}
				super.remove(key);
			}
		};
		settings.sqlHelper = sql;
		service = new RecordingService();
		service.homeConfig = new HomeConfig();
		service.homeConfig.home = home + "/";
		service.settingService = settings;
	}

	@AfterEach
	void stopThreads() throws Exception {
		// 中斷旗標不可留給下一個案例
		Thread.interrupted();
		for (Thread thread : threads) {
			thread.interrupt();
			thread.join(5_000);
			assertFalse(thread.isAlive());
		}
	}

	@Test
	void releaseVip_receiptInTime_true() throws Exception {
		enable();
		long before = System.currentTimeMillis();
		Running<Boolean> keepalived = start(() -> {
			await(() -> exists(REQUEST) && !exists(CONF));
			// 等待回執時不可持鎖，否則這一次呼叫會卡到等待結束
			boolean again = service.releaseVip();
			answer();
			return again;
		});
		assertTrue(service.releaseVip());
		assertFalse(keepalived.result());

		JsonNode request = request();
		assertEquals(3, request.size());
		String id = request.path("id").textValue();
		assertEquals(id, UUID.fromString(id).toString());
		assertEquals(VIP, request.path("vip").textValue());
		assertTrue(request.path("time").isIntegralNumber());
		long time = request.path("time").longValue();
		assertTrue(time >= before && time <= System.currentTimeMillis());
		assertEquals(id, settings.get(PENDING));
		assertEquals(List.of(REQUEST, RECEIPT), names());
		// 先有請求、記下 id，才刪設定檔；最後一次是等待中的那次呼叫
		assertEquals(List.of("write release.req [keepalived.conf]", "pending [keepalived.conf, release.req]",
				"removeConf [keepalived.conf, release.req]", "removeConf [release.req]"), steps);
	}

	@Test
	void releaseVip_timeout_falseKeepsPending() throws Exception {
		assertEquals(10_000, service.releaseWaitMs);
		enable();
		service.releaseWaitMs = 300;
		long start = System.nanoTime();
		assertFalse(service.releaseVip());
		long elapsed = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
		assertTrue(elapsed >= 300 && elapsed < 5_000, elapsed + " ms");
		assertEquals(request().path("id").textValue(), settings.get(PENDING));
		assertEquals(List.of(REQUEST), names());

		// 沿用上次的請求，而且不再等
		String sent = read(REQUEST);
		service.releaseWaitMs = 10_000;
		assertTimeout(AT_ONCE, () -> assertFalse(service.releaseVip()));
		assertEquals(sent, read(REQUEST));
		assertEquals(1, requestsWritten());

		// 等待中被中斷：馬上回，旗標留給呼叫端
		service.completeRelease();
		service.afterRemoveConf = () -> Thread.currentThread().interrupt();
		assertTimeout(AT_ONCE, () -> assertFalse(service.releaseVip()));
		assertTrue(Thread.interrupted());
		assertEquals(request().path("id").textValue(), settings.get(PENDING));

		// 第一次核對之後回執才到，接著被中斷：要再核一次，不可直接當成沒確認
		service.completeRelease();
		AtomicInteger checks = new AtomicInteger();
		service.afterRemoveConf = () -> {
			beforePendingRead = () -> {
				if (checks.incrementAndGet() == 2) {
					answer();
				}
			};
			Thread.currentThread().interrupt();
		};
		assertTimeout(AT_ONCE, () -> assertTrue(service.releaseVip()));
		assertTrue(Thread.interrupted());
		assertEquals(2, checks.get());
	}

	@Test
	void releaseVip_lateReceipt_retryTrue() throws Exception {
		enable();
		service.releaseWaitMs = SHORT_WAIT_MS;
		assertFalse(service.releaseVip());
		String sent = read(REQUEST);
		answer();
		assertTrue(service.releaseVip());
		assertEquals(sent, read(REQUEST));
		assertEquals(1, requestsWritten());
		service.completeRelease();

		// 設定檔刪不掉要讓呼叫端知道；下一次沿用同一個請求，把它補刪
		steps.clear();
		block(CONF);
		assertThrows(IOException.class, () -> service.releaseVip());
		sent = read(REQUEST);
		assertEquals(request().path("id").textValue(), settings.get(PENDING));
		assertThrows(IOException.class, () -> service.releaseVip());
		unblock(CONF);
		put(CONF, "conf");
		assertFalse(service.releaseVip());
		assertFalse(exists(CONF));
		answer();
		assertTrue(service.releaseVip());

		// 設定檔又寫回來：VIP 可能又在網卡上，舊回執不算，要等重新核對
		put(CONF, "conf");
		assertFalse(service.releaseVip());
		assertEquals("removeConf [keepalived.conf, release.req]", steps.get(steps.size() - 1), "先刪回執再刪設定檔");
		assertEquals(List.of(REQUEST), names());
		answer();
		assertTrue(service.releaseVip());
		assertEquals(sent, read(REQUEST));
		assertEquals(request().path("id").textValue(), settings.get(PENDING));
		assertEquals(1, requestsWritten());
	}

	@Test
	void releaseVip_afterConfirm_idempotent() throws Exception {
		enable();
		service.releaseWaitMs = SHORT_WAIT_MS;
		// 第一個呼叫寫了請求、還沒記下 id 時，第二個呼叫進來：不可再建一份
		AtomicReference<Running<Boolean>> second = new AtomicReference<>();
		service.afterRequest = () -> second.set(startUntilBlocked(service::releaseVip));
		assertFalse(service.releaseVip());
		assertFalse(second.get().result());
		assertEquals(1, requestsWritten());
		assertEquals(request().path("id").textValue(), settings.get(PENDING));

		String sent = read(REQUEST);
		answer();
		String receipt = read(RECEIPT);
		assertTrue(service.releaseVip());
		assertTrue(service.releaseVip());
		assertEquals(sent, read(REQUEST));
		assertEquals(receipt, read(RECEIPT));
		assertEquals(request().path("id").textValue(), settings.get(PENDING));
		assertEquals(1, requestsWritten());
	}

	@Test
	void releaseConfirmed_keepsEvidence() throws Exception {
		confirmed();
		steps.clear();
		String sent = read(REQUEST);
		String receipt = read(RECEIPT);
		assertTrue(service.releaseConfirmed());
		assertTrue(service.releaseConfirmed());
		assertEquals(Map.of(PENDING, ID), stored());
		assertEquals(sent, read(REQUEST));
		assertEquals(receipt, read(RECEIPT));

		// 還沒確認時也一樣只讀
		putReceipt(OTHER_ID, VIP, TIME, false);
		receipt = read(RECEIPT);
		assertFalse(service.releaseConfirmed());
		assertEquals(Map.of(PENDING, ID), stored());
		assertEquals(sent, read(REQUEST));
		assertEquals(receipt, read(RECEIPT));
		assertEquals(List.of(), steps);
	}

	@Test
	void completeRelease_thenNewRound_ignoresOldReceipt() throws Exception {
		confirmed();
		String oldReceipt = read(RECEIPT);
		steps.clear();
		service.completeRelease();
		assertEquals(List.of("clearPending [release.req, released.json]"), steps, "設定要先清");
		assertEquals(Map.of(), stored());
		assertEquals(List.of(), names());
		assertTrue(service.releaseConfirmed());

		// 上一輪的回執在新請求之後才出現
		enable();
		service.releaseWaitMs = SHORT_WAIT_MS;
		service.afterRequest = () -> put(RECEIPT, oldReceipt);
		assertFalse(service.releaseVip());
		assertNotEquals(ID, settings.get(PENDING));
		answer();
		assertTrue(service.releaseVip());

		// 檔案刪不掉不影響結束，另一個檔照樣刪
		block(RECEIPT);
		service.completeRelease();
		assertFalse(stored().containsKey(PENDING));
		assertEquals(List.of(RECEIPT), names());
		unblock(RECEIPT);

		// 請求建到一半時收尾：要等建完再整組清掉，不可只剩 id 而沒有請求檔
		service.releaseWaitMs = 10_000;
		AtomicReference<Running<Void>> complete = new AtomicReference<>();
		service.afterRequest = () -> complete.set(startUntilBlocked(() -> {
			service.completeRelease();
			return null;
		}));
		assertTimeout(AT_ONCE, () -> assertTrue(service.releaseVip()));
		complete.get().result();
		assertFalse(stored().containsKey(PENDING));
		assertEquals(List.of(), names());
	}

	@Test
	void releaseConfirmed_oldReceipt_false() throws Exception {
		confirmed();
		putReceipt(OTHER_ID, VIP, TIME, false);
		assertFalse(service.releaseConfirmed());

		putReceipt(ID, VIP, TIME - 1, false);
		assertFalse(service.releaseConfirmed(), "比請求還早");
		putReceipt(ID, VIP, TIME, false);
		assertTrue(service.releaseConfirmed(), "同一個時間算數");
		putReceipt(ID, VIP, TIME + 1, false);
		assertTrue(service.releaseConfirmed());

		// 時間不是整數
		for (Object time : new Object[] { null, String.valueOf(TIME + 1), TIME + 1.5 }) {
			putReceipt(ID, VIP, time, false);
			assertFalse(service.releaseConfirmed(), "receipt " + time);
		}
		putReceipt(ID, VIP, TIME, false);
		for (Object time : new Object[] { null, String.valueOf(TIME), 1.5, BigInteger.ONE.shiftLeft(63) }) {
			putRequest(ID, VIP, time);
			assertFalse(service.releaseConfirmed(), "request " + time);
		}
	}

	@Test
	void releaseConfirmed_wrongVip_false() throws Exception {
		confirmed();
		putReceipt(ID, "192.0.2.101", TIME, false);
		assertFalse(service.releaseConfirmed());

		// 兩邊相同但不是字串
		for (Object vip : new Object[] { null, 5 }) {
			putRequest(ID, vip, TIME);
			putReceipt(ID, vip, TIME, false);
			assertFalse(service.releaseConfirmed(), "vip " + vip);
		}
	}

	@Test
	void releaseConfirmed_stillHeld_false() throws Exception {
		confirmed();
		String receipt = read(RECEIPT);
		Files.delete(file(RECEIPT));
		assertFalse(service.releaseConfirmed(), "沒有回執");

		for (Object held : new Object[] { true, "false", null, 0 }) {
			putReceipt(ID, VIP, TIME, held);
			assertFalse(service.releaseConfirmed(), "held " + held);
		}
		put(RECEIPT, "{\"id\":\"" + ID + "\",\"vip\":\"" + VIP + "\",\"time\":" + TIME + "}");
		assertFalse(service.releaseConfirmed(), "沒有 held");
		put(RECEIPT, receipt.substring(0, receipt.length() - 1));
		assertFalse(service.releaseConfirmed(), "不完整的 JSON");
		put(RECEIPT, receipt);
		assertTrue(service.releaseConfirmed());
	}

	@Test
	void releaseConfirmed_requestIdMismatch_false() throws Exception {
		confirmed();
		putRequest(OTHER_ID, VIP, TIME);
		assertFalse(service.releaseConfirmed(), "只有回執相符");
		putReceipt(OTHER_ID, VIP, TIME, false);
		assertFalse(service.releaseConfirmed(), "兩個檔相符，但不是記下的請求");
		putReceipt(ID, VIP, TIME, false);
		Files.delete(file(REQUEST));
		assertFalse(service.releaseConfirmed(), "沒有請求檔");

		// id 是數字，轉成字串才相同
		settings.set(PENDING, "5");
		putRequest(5, VIP, TIME);
		putReceipt("5", VIP, TIME, false);
		assertFalse(service.releaseConfirmed());
		putRequest("5", VIP, TIME);
		putReceipt(5, VIP, TIME, false);
		assertFalse(service.releaseConfirmed());
	}

	@Test
	void releaseVip_confMissingWhileEnabled_requestsAndFalseWhileHeld() throws Exception {
		service.save(MASTER);
		// 以保存的 VIP 為準
		settings.set("ha.vip", "192.0.2.150");
		service.releaseWaitMs = SHORT_WAIT_MS;
		assertFalse(exists(CONF));
		assertFalse(service.releaseVip());
		assertEquals("192.0.2.150", request().path("vip").textValue());
		assertEquals(request().path("id").textValue(), settings.get(PENDING));
		assertEquals(List.of(REQUEST), names());

		answer();
		assertTrue(service.releaseVip());
	}

	@Test
	void releaseVip_newRequestDropsOldReceipt() throws Exception {
		enable();
		service.releaseWaitMs = SHORT_WAIT_MS;
		putRequest(ID, VIP, TIME);
		putReceipt(ID, VIP, TIME, false);
		assertFalse(service.releaseVip());
		assertEquals("write release.req [keepalived.conf, release.req]", steps.get(0), "舊回執要先刪");
		assertEquals(List.of(REQUEST), names());
		assertNotEquals(ID, request().path("id").textValue());
		service.completeRelease();

		// 前面的步驟失敗就停：keepalived 照常執行，也沒有留下對不上的 id
		enable();
		steps.clear();
		block(RECEIPT);
		assertThrows(IOException.class, () -> service.releaseVip());
		assertEquals(List.of(), steps);
		assertEquals(List.of(CONF, RECEIPT), names());
		unblock(RECEIPT);

		block(REQUEST);
		assertThrows(IOException.class, () -> service.releaseVip());
		assertEquals(List.of("write release.req [keepalived.conf, release.req]"), steps);
		assertEquals(List.of(CONF, REQUEST), names());
		assertFalse(stored().containsKey(PENDING));
	}

	@Test
	void releaseVip_neverEnabled_true() throws Exception {
		assertTrue(service.releaseVip());
		assertTrue(service.releaseConfirmed());
		assertEquals(Map.of(), stored());

		settings.set("ha.enabled", "false");
		settings.set("ha.vip", VIP);
		assertTrue(service.releaseVip());
		assertTrue(service.releaseConfirmed());
		assertEquals(List.of(), names());
		assertEquals(List.of(), steps);
	}

	/** E-1018：取消途中的標記跟著清掉，留著的話下一組主備會以為備機已經放掉；結果一起寫入 */
	@Test
	void clear_dropsTheCancelMarks_andWritesTheResult() throws Exception {
		enable();
		settings.set("ha.pairKey", "k");
		settings.set("ha.disabling", "true");
		settings.set("ha.peerReleased", "true");
		service.clear(Map.of("ha.lastResult", "r"));
		assertEquals(Map.of("ha.lastResult", "r"), stored());

		service.clear();
		assertEquals(Map.of("ha.lastResult", "r"), stored(), "結果留到下次送出要求");
	}

	@Test
	void clear_keepsReleasePending() throws Exception {
		enable();
		service.releaseWaitMs = SHORT_WAIT_MS;
		assertFalse(service.releaseVip());
		String id = settings.get(PENDING);
		service.clear();
		assertEquals(Map.of(PENDING, id), stored());

		// 已經不是啟用中，但 VIP 還沒確認放掉，不可當成沒啟用過
		assertFalse(service.releaseVip());
		answer();
		assertTrue(service.releaseVip());
		assertEquals(1, requestsWritten());
		service.completeRelease();
		assertEquals(Map.of(), stored());
		assertTrue(service.releaseVip());
		assertEquals(1, requestsWritten());
	}

	private void enable() throws IOException {
		service.save(MASTER);
		service.writeConf(MASTER);
	}

	/** 一組相符的請求與回執；各案例再改壞其中一處，才知道是那一處讓它不算 */
	private void confirmed() throws IOException {
		settings.set(PENDING, ID);
		putRequest(ID, VIP, TIME);
		putReceipt(ID, VIP, TIME, false);
		assertTrue(service.releaseConfirmed());
	}

	/** 代替 keepalived 服務：依現在的請求寫回執 */
	private void answer() throws IOException {
		JsonNode request = request();
		putReceipt(request.path("id").textValue(), request.path("vip").textValue(), request.path("time").longValue(), false);
	}

	private void putRequest(Object id, Object vip, Object time) throws IOException {
		Map<String, Object> request = new LinkedHashMap<>();
		request.put("id", id);
		request.put("vip", vip);
		request.put("time", time);
		put(REQUEST, JSON.writeValueAsString(request));
	}

	private void putReceipt(Object id, Object vip, Object time, Object held) throws IOException {
		Map<String, Object> receipt = new LinkedHashMap<>();
		receipt.put("id", id);
		receipt.put("vip", vip);
		receipt.put("time", time);
		receipt.put("held", held);
		put(RECEIPT, JSON.writeValueAsString(receipt));
	}

	private JsonNode request() throws IOException {
		return JSON.readTree(read(REQUEST));
	}

	private Path file(String name) {
		return home.resolve("ha").resolve(name);
	}

	private boolean exists(String name) {
		return Files.exists(file(name));
	}

	private String read(String name) throws IOException {
		return Files.readString(file(name));
	}

	private void put(String name, String content) throws IOException {
		Files.createDirectories(home.resolve("ha"));
		Files.writeString(file(name), content);
	}

	/** 換成有內容的資料夾：刪不掉，也不能被檔案取代 */
	private void block(String name) throws IOException {
		Files.deleteIfExists(file(name));
		Files.createDirectories(file(name).resolve("child"));
	}

	private void unblock(String name) throws IOException {
		Files.delete(file(name).resolve("child"));
		Files.delete(file(name));
	}

	private List<String> names() {
		if (!Files.exists(home.resolve("ha"))) {
			return List.of();
		}
		try (Stream<Path> files = Files.list(home.resolve("ha"))) {
			return files.map(p -> p.getFileName().toString()).sorted().toList();
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}

	private Map<String, String> stored() {
		Map<String, String> values = new TreeMap<>();
		sql.findAll(Setting.class).forEach(row -> values.put(row.getKey(), row.getValue()));
		return values;
	}

	private void step(String name) {
		steps.add(name + " " + names());
	}

	private long requestsWritten() {
		return steps.stream().filter(step -> step.startsWith("write release.req")).count();
	}

	private <T> Running<T> start(Callable<T> work) {
		FutureTask<T> task = new FutureTask<>(work);
		Thread thread = new Thread(task);
		thread.setDaemon(true);
		threads.add(thread);
		thread.start();
		return new Running<>(thread, task);
	}

	/** 開始後等到它卡住或做完才回來，讓兩個呼叫一定交錯 */
	private <T> Running<T> startUntilBlocked(Callable<T> work) {
		Running<T> running = start(work);
		await(() -> running.thread().getState() != Thread.State.RUNNABLE);
		return running;
	}

	private static void await(BooleanSupplier condition) {
		long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
		while (!condition.getAsBoolean()) {
			assertTrue(System.nanoTime() < deadline, "等不到");
			try {
				Thread.sleep(5);
			} catch (InterruptedException e) {
				throw new IllegalStateException(e);
			}
		}
	}
}
