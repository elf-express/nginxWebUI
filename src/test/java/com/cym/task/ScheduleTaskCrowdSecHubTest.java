package com.cym.task;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Duration;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.Test;
import org.noear.solon.scheduling.annotation.Scheduled;

import com.cym.service.CrowdSecHubService;

/** E-982：每 5 分鐘補寫錯開檔，並檢查規則目錄有沒有換新。 */
class ScheduleTaskCrowdSecHubTest {
	@Test
	void hubTasksRunEveryFiveMinutes() throws Exception {
		assertEquals("0 */5 * * * ?",
				ScheduleTask.class.getMethod("crowdSecHubTasks").getAnnotation(Scheduled.class).cron());

		AtomicInteger ticks = new AtomicInteger();
		ScheduleTask task = new ScheduleTask();
		task.crowdSecHubService = new CrowdSecHubService() {
			@Override
			public void tick() {
				ticks.incrementAndGet();
			}
		};
		task.crowdSecHubTasks();
		assertEquals(1, ticks.get());
	}

	@Test
	void hubTasksWaitForTheUpgrade() {
		AtomicInteger ticks = new AtomicInteger();
		ScheduleTask task = new ScheduleTask();
		task.crowdSecHubService = new CrowdSecHubService() {
			@Override
			public void tick() {
				ticks.incrementAndGet();
				assertFalse(task.upgradeLock.awaitIdle(Duration.ZERO));
				throw new IllegalStateException("hub failed");
			}
		};
		task.upgradeLock.setRunning(true);
		task.crowdSecHubTasks();
		assertEquals(0, ticks.get());

		task.upgradeLock.setRunning(false);
		assertThrows(IllegalStateException.class, task::crowdSecHubTasks);
		assertEquals(1, ticks.get());
		// 丟例外也算結束，之後才開始得了升版
		assertTrue(task.upgradeLock.awaitIdle(Duration.ZERO));
	}
}
