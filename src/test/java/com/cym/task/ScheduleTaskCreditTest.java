package com.cym.task;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.List;
import java.util.function.LongSupplier;

import org.junit.jupiter.api.Test;
import org.noear.solon.scheduling.annotation.Scheduled;

import com.cym.model.Credit;
import com.cym.service.CreditService;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** 每日清除過期的 creditKey。 */
class ScheduleTaskCreditTest {
	private static final long T = 1767225600000L;

	@Test
	void dailyCleanupDeletesExpired() {
		InMemorySqlHelper db = new InMemorySqlHelper();
		CreditService credits = new CreditService();
		ReflectUtil.setFieldValue(credits, "sqlHelper", db);
		ReflectUtil.setFieldValue(credits, "clock", (LongSupplier) () -> T);
		ScheduleTask task = new ScheduleTask();
		task.creditService = credits;
		save(db, "expired", T - 1);
		save(db, "valid", T + 1);

		task.cleanupExpiredCredits();

		assertEquals(List.of("valid"), db.findAll(Credit.class).stream().map(Credit::getKey).toList());
	}

	@Test
	void cleanupCronIs0350() throws Exception {
		assertEquals("0 50 3 * * ?",
				ScheduleTask.class.getMethod("cleanupExpiredCredits").getAnnotation(Scheduled.class).cron());
	}

	private static void save(InMemorySqlHelper db, String key, long expireTime) {
		Credit credit = new Credit();
		credit.setKey(key);
		credit.setExpireTime(expireTime);
		db.insertOrUpdate(credit);
	}
}
