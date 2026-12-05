package com.cym.task;

import static org.junit.jupiter.api.Assertions.*;

import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

import org.junit.jupiter.api.Test;

import com.cym.controller.adminPage.ConfController;
import com.cym.service.DashboardQpsCollector;
import com.cym.service.DashboardStatusClient;
import com.cym.service.QpsMonitorConf;
import com.cym.service.SettingService;
import com.cym.service.StatusEndpointApplier;

import cn.hutool.core.util.ReflectUtil;

/** QPS 監控排程（E-485）：第一次觸發起 60 秒後才處理 pending，例外不往外丟 */
class QpsMonitorTaskTest {
	private static final String TOKEN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123456";

	/** 讓 task 越過啟動延遲：先在時間 0 觸發一次，再把時鐘撥到延遲結束 */
	private static void pastGrace(QpsMonitorTask task) {
		long[] now = { 0L };
		task.nowMs = () -> now[0];
		task.applyPending();
		now[0] = QpsMonitorTask.STARTUP_GRACE_MS;
	}

	@Test
	void applyPendingWaitsForGraceFromFirstTrigger() {
		int[] calls = { 0 };
		QpsMonitorTask task = new QpsMonitorTask();
		task.statusEndpointApplier = new StatusEndpointApplier() {
			@Override
			public void checkPending() {
				calls[0]++;
			}
		};
		long[] now = { 3_600_000L };
		task.nowMs = () -> now[0];

		task.applyPending();
		assertEquals(0, calls[0], "first trigger never applies, however long the JVM has been up");

		now[0] += QpsMonitorTask.STARTUP_GRACE_MS - 1;
		task.applyPending();
		assertEquals(0, calls[0]);

		now[0] += 1;
		task.applyPending();
		assertEquals(1, calls[0]);

		now[0] += 60_000L;
		task.applyPending();
		assertEquals(2, calls[0]);
	}

	@Test
	void failuresAreSwallowed() {
		QpsMonitorTask task = new QpsMonitorTask();
		task.statusEndpointApplier = new StatusEndpointApplier() {
			@Override
			public void checkPending() {
				throw new IllegalStateException("boom");
			}
		};
		task.dashboardQpsCollector = new DashboardQpsCollector() {
			@Override
			public void tick() {
				throw new IllegalStateException("boom");
			}
		};
		pastGrace(task);

		assertDoesNotThrow(task::applyPending);
		assertDoesNotThrow(task::sample);
	}

	@Test
	void sampleTicksCollector() {
		int[] ticks = { 0 };
		QpsMonitorTask task = new QpsMonitorTask();
		task.dashboardQpsCollector = new DashboardQpsCollector() {
			@Override
			public void tick() {
				ticks[0]++;
			}
		};

		task.sample();

		assertEquals(1, ticks[0]);
	}

	@Test
	void sampleCompletesWhileApplyPendingHoldsTransactionLock() throws Exception {
		ConfController controller = new ConfController();
		CountDownLatch entered = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		boolean[] lockHeldByApply = { false };
		Map<String, String> store = new HashMap<>();
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.DISABLED);
		SettingService blockingSettings = new SettingService() {
			@Override
			public String get(String key) {
				if (QpsMonitorConf.STATE_KEY.equals(key) && Thread.holdsLock(controller)) {
					lockHeldByApply[0] = true;
					entered.countDown();
					try {
						release.await(5, TimeUnit.SECONDS);
					} catch (InterruptedException e) {
						Thread.currentThread().interrupt();
					}
				}
				return store.get(key);
			}
		};
		StatusEndpointApplier applier = new StatusEndpointApplier();
		ReflectUtil.setFieldValue(applier, "settingService", blockingSettings);
		ReflectUtil.setFieldValue(applier, "confController", controller);

		int[] probes = { 0 };
		DashboardQpsCollector collector = new DashboardQpsCollector();
		Supplier<QpsMonitorConf.Settings> applied = () -> new QpsMonitorConf.Settings(QpsMonitorConf.APPLIED,
				new QpsMonitorConf.Endpoint(18081, TOKEN));
		ReflectUtil.setFieldValue(collector, "settings", applied);
		ReflectUtil.setFieldValue(collector, "probe", (java.util.function.BiFunction<Integer, String, DashboardStatusClient.Probe>) (port,
				token) -> {
			probes[0]++;
			return new DashboardStatusClient.Probe(new DashboardStatusClient.Counters(1, 1, 1), null);
		});

		QpsMonitorTask task = new QpsMonitorTask();
		task.statusEndpointApplier = applier;
		task.dashboardQpsCollector = collector;
		pastGrace(task);
		Thread apply = new Thread(task::applyPending);
		apply.start();
		try {
			assertTrue(entered.await(5, TimeUnit.SECONDS));
			assertTrue(lockHeldByApply[0]);

			assertTimeoutPreemptively(Duration.ofSeconds(2), task::sample);

			assertEquals(1, probes[0]);
			assertTrue(apply.isAlive(), "applyPending must still hold the lock while sample runs");
		} finally {
			release.countDown();
			apply.join(5_000L);
		}
	}
}
