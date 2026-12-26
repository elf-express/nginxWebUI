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
import com.cym.utils.ConfWriteLock;

import cn.hutool.core.util.ReflectUtil;

/** QPS 監控排程（E-485）：第一次觸發不處理 pending，之後每次都處理；例外不往外丟 */
class QpsMonitorTaskTest {
	private static final String TOKEN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123456";

	/** 讓 task 越過第一次觸發 */
	private static void pastFirstTrigger(QpsMonitorTask task) {
		task.applyPending();
	}

	@Test
	void applyPendingSkipsOnlyFirstTrigger() {
		int[] calls = { 0 };
		int[] ticks = { 0 };
		QpsMonitorTask task = new QpsMonitorTask();
		task.statusEndpointApplier = new StatusEndpointApplier() {
			@Override
			public void checkPending() {
				calls[0]++;
			}
		};
		task.dashboardQpsCollector = new DashboardQpsCollector() {
			@Override
			public void tick() {
				ticks[0]++;
			}
		};

		task.sample();
		assertEquals(1, ticks[0], "sample runs before the first applyPending trigger");

		task.applyPending();
		assertEquals(0, calls[0], "first trigger never applies");

		task.applyPending();
		assertEquals(1, calls[0], "second trigger applies right away");

		task.applyPending();
		assertEquals(2, calls[0]);

		task.sample();
		assertEquals(2, ticks[0]);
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
		pastFirstTrigger(task);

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
				if (QpsMonitorConf.STATE_KEY.equals(key) && ConfWriteLock.isHeldByCurrentThread()) {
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
		pastFirstTrigger(task);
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
