package com.cym.task;

import static org.junit.jupiter.api.Assertions.assertEquals;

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
}
