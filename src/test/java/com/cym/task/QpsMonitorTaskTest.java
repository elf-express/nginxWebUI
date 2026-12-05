package com.cym.task;

import static org.junit.jupiter.api.Assertions.*;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;

import com.cym.service.DashboardQpsCollector;
import com.cym.service.StatusEndpointApplier;

/** QPS 監控排程（E-485）：啟動 60 秒後才處理 pending，例外不往外丟 */
class QpsMonitorTaskTest {

	@Test
	void applyPendingWaitsForStartupGrace() {
		int[] calls = { 0 };
		QpsMonitorTask task = new QpsMonitorTask();
		task.statusEndpointApplier = new StatusEndpointApplier() {
			@Override
			public void checkPending() {
				calls[0]++;
			}
		};

		task.uptimeMs = () -> QpsMonitorTask.STARTUP_GRACE_MS - 1;
		task.applyPending();
		assertEquals(0, calls[0]);

		task.uptimeMs = () -> QpsMonitorTask.STARTUP_GRACE_MS;
		task.applyPending();
		assertEquals(1, calls[0]);
	}

	@Test
	void failuresAreSwallowed() {
		QpsMonitorTask task = new QpsMonitorTask();
		task.uptimeMs = () -> QpsMonitorTask.STARTUP_GRACE_MS;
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
	void sampleIsNotBlockedByRunningApplyPending() throws Exception {
		CountDownLatch entered = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		int[] ticks = { 0 };
		QpsMonitorTask task = new QpsMonitorTask();
		task.uptimeMs = () -> QpsMonitorTask.STARTUP_GRACE_MS;
		task.statusEndpointApplier = new StatusEndpointApplier() {
			@Override
			public void checkPending() {
				entered.countDown();
				try {
					release.await(5, TimeUnit.SECONDS);
				} catch (InterruptedException e) {
					Thread.currentThread().interrupt();
				}
			}
		};
		task.dashboardQpsCollector = new DashboardQpsCollector() {
			@Override
			public void tick() {
				ticks[0]++;
			}
		};
		Thread apply = new Thread(task::applyPending);
		apply.start();
		try {
			assertTrue(entered.await(5, TimeUnit.SECONDS));

			task.sample();

			assertEquals(1, ticks[0]);
		} finally {
			release.countDown();
			apply.join(5_000L);
		}
	}
}
