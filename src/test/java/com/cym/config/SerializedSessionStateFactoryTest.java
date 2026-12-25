package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Field;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.noear.solon.SimpleSolonApp;
import org.noear.solon.Solon;
import org.noear.solon.SolonApp;
import org.noear.solon.core.handle.SessionState;
import org.noear.solon.sessionstate.local.LocalSessionState;
import org.noear.solon.sessionstate.local.integration.SessionstateLocalPlugin;

import com.cym.NginxWebUI;
import com.cym.testsupport.FakeContext;

/** 同一個 session 的續期與清除一次只能有一條執行緒在做 */
class SerializedSessionStateFactoryTest {
	private static Object previousApp;
	private static SolonApp app;

	/** LocalSessionState 初始化要讀 Solon.cfg()；只建構 app、不啟動，結束後還原 */
	@BeforeAll
	static void installApp() throws Exception {
		Field field = field(Solon.class, "app");
		previousApp = field.get(null);
		app = new SimpleSolonApp(SerializedSessionStateFactoryTest.class);
		field.set(null, app);
	}

	@AfterAll
	static void restoreApp() throws Exception {
		field(Solon.class, "app").set(null, previousApp);
	}

	@Test
	void concurrentPublishesDoNotOverlap() throws Exception {
		assertEquals(1, cancelCalls("a".repeat(36), SessionState::sessionPublish, SessionState::sessionPublish));
	}

	@Test
	void clearWaitsForPublish() throws Exception {
		assertEquals(1, cancelCalls("b".repeat(36), SessionState::sessionPublish, SessionState::sessionClear));
	}

	@Test
	void publishWaitsForReset() throws Exception {
		assertEquals(1, cancelCalls("c".repeat(36), SessionState::sessionReset, SessionState::sessionPublish));
	}

	@Test
	void sessionDataSurvivesPublishAndIsRemovedByClear() throws Exception {
		String sid = "d".repeat(36);
		state(sid).sessionSet("k", "v");
		state(sid).sessionPublish();
		assertEquals("v", state(sid).sessionGet("k", String.class));
		state(sid).sessionClear();
		assertNull(state(sid).sessionGet("k", String.class));
	}

	/** 正式啟動路徑：main 註冊後，Solon 內建外掛不會換回原本的 factory */
	@Test
	void startupRegistrationSurvivesSolonPlugin() {
		NginxWebUI.configure(app);
		new SessionstateLocalPlugin().start(app.context());
		assertInstanceOf(SerializedSessionStateFactory.class, app.chains().getSessionStateFactory());
	}

	private static SessionState state(String sid) {
		return new SerializedSessionStateFactory().create(new FakeContext("/x").cookie("SOLONID", sid));
	}

	/** 第一條停在 cancel 裡時放第二條進來，回傳同一個計時被取消幾次；沒有同步時是 2 */
	private static int cancelCalls(String sid, Action first, Action second) throws Exception {
		state(sid).sessionSet("k", "v");
		BlockingFuture timer = plantTimer(sid);
		ExecutorService pool = Executors.newFixedThreadPool(2);
		try {
			Future<?> a = pool.submit(() -> run(first, sid));
			assertTrue(timer.entered.await(5, TimeUnit.SECONDS));
			Future<?> b = pool.submit(() -> run(second, sid));
			a.get(5, TimeUnit.SECONDS);
			b.get(5, TimeUnit.SECONDS);
		} finally {
			pool.shutdownNow();
		}
		return timer.calls.get();
	}

	private static Object run(Action action, String sid) throws Exception {
		action.run(state(sid));
		return null;
	}

	private static BlockingFuture plantTimer(String sid) throws Exception {
		Object store = field(LocalSessionState.class, "_store").get(null);
		Object entity = ((Map<?, ?>) field(store.getClass(), "_data").get(store)).get(sid);
		BlockingFuture timer = new BlockingFuture();
		field(entity.getClass(), "_future").set(entity, timer);
		return timer;
	}

	private static Field field(Class<?> type, String name) throws Exception {
		Field field = type.getDeclaredField(name);
		field.setAccessible(true);
		return field;
	}

	private interface Action {
		void run(SessionState state) throws Exception;
	}

	private static final class BlockingFuture extends CompletableFuture<Object> {
		final AtomicInteger calls = new AtomicInteger();
		final CountDownLatch entered = new CountDownLatch(1);
		private final CountDownLatch both = new CountDownLatch(2);

		@Override
		public boolean cancel(boolean mayInterruptIfRunning) {
			calls.incrementAndGet();
			entered.countDown();
			both.countDown();
			try {
				both.await(1, TimeUnit.SECONDS);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			}
			return true;
		}
	}
}
