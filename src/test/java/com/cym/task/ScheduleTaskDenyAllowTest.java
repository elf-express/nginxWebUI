package com.cym.task;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.model.DenyAllow;
import com.cym.service.DenyAllowService;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.date.DateUtil;
import cn.hutool.core.util.ReflectUtil;

/** E-616（D-DA05、D-DA06）：排程抓取改走 DenyAllowService.refreshForSchedule（同一套檢查）。 */
class ScheduleTaskDenyAllowTest {

	static class CountingService extends DenyAllowService {
		final List<String> refreshed = new ArrayList<>();
		int fetchCalls;

		@Override
		public boolean refreshForSchedule(DenyAllow da) {
			refreshed.add(da.getName());
			return false;
		}

		@Override
		public boolean fetchAndUpdate(DenyAllow da) {
			fetchCalls++;
			return false;
		}
	}

	@Test
	void scheduledFetchUsesRefreshForSchedule() {
		// 取 HH:mm 與排程執行跨分鐘時重跑，最多三次
		for (int attempt = 0; attempt < 3; attempt++) {
			InMemorySqlHelper sql = new InMemorySqlHelper();
			CountingService service = new CountingService();
			ScheduleTask task = new ScheduleTask();
			ReflectUtil.setFieldValue(task, "sqlHelper", sql);
			ReflectUtil.setFieldValue(task, "denyAllowService", service);

			String before = DateUtil.format(new Date(), "HH:mm");
			DenyAllow due = new DenyAllow();
			due.setName("e616-due");
			due.setType("deny");
			due.setSourceUrl("http://127.0.0.1:1/list");
			due.setFetchTime(before);
			sql.insertOrUpdate(due);
			DenyAllow later = new DenyAllow();
			later.setName("e616-later");
			later.setType("deny");
			later.setSourceUrl("http://127.0.0.1:1/list");
			later.setFetchTime("not-" + before);
			sql.insertOrUpdate(later);

			task.fetchDenyAllowLists();
			if (!before.equals(DateUtil.format(new Date(), "HH:mm"))) {
				continue;
			}
			assertEquals(List.of("e616-due"), service.refreshed);
			assertEquals(0, service.fetchCalls);
			return;
		}
		throw new AssertionError("minute boundary crossed three times in a row");
	}

	@Test
	void fetchWaitsForTheUpgrade() {
		InMemorySqlHelper sql = new InMemorySqlHelper();
		CountingService service = new CountingService();
		ScheduleTask task = new ScheduleTask();
		ReflectUtil.setFieldValue(task, "sqlHelper", sql);
		ReflectUtil.setFieldValue(task, "denyAllowService", service);
		// 這一分鐘與下一分鐘各一筆，執行時跨分鐘也剛好有一筆到時間
		Date now = new Date();
		for (int minutes = 0; minutes < 2; minutes++) {
			DenyAllow due = new DenyAllow();
			due.setName("e1014-due");
			due.setFetchTime(DateUtil.format(DateUtil.offsetMinute(now, minutes), "HH:mm"));
			sql.insertOrUpdate(due);
		}

		task.upgradeLock.setRunning(true);
		task.fetchDenyAllowLists();
		assertEquals(List.of(), service.refreshed);

		task.upgradeLock.setRunning(false);
		task.fetchDenyAllowLists();
		assertEquals(List.of("e1014-due"), service.refreshed);
		assertTrue(task.upgradeLock.awaitIdle(Duration.ZERO));
	}
}
