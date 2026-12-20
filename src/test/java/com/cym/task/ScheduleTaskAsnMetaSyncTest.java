package com.cym.task;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Date;
import java.util.concurrent.atomic.AtomicBoolean;

import org.junit.jupiter.api.Test;

import com.cym.service.AsnMetaService;
import com.cym.service.SettingService;

import cn.hutool.core.date.DateUtil;

/**
 * ASN 目錄排程同步的時間／開關判斷（project.skipAsnMetaSync，E2E 與離線環境用）。
 */
public class ScheduleTaskAsnMetaSyncTest {

	@Test
	void skipEnabledNeverStartsScheduledSync() {
		assertFalse(scheduledSyncBegins(true, 0));
	}

	@Test
	void skipUnsetStillSyncsAtMatchingTime() {
		assertTrue(scheduledSyncBegins(null, 0));
	}

	@Test
	void otherMinuteDoesNotStartSync() {
		assertFalse(scheduledSyncBegins(null, 1));
	}

	@Test
	void matchingTimeSyncs() {
		assertTrue(ScheduleTask.asnMetaSyncDue(false, "04:15", "04:15"));
	}

	@Test
	void otherMinuteDoesNothing() {
		assertFalse(ScheduleTask.asnMetaSyncDue(false, "04:15", "04:16"));
	}

	@Test
	void skipEnabledNeverSyncs() {
		assertFalse(ScheduleTask.asnMetaSyncDue(true, "04:15", "04:15"));
	}

	@Test
	void missingOrInvalidSyncTimeFallsBackTo0415() {
		for (String invalid : new String[] { null, "", "4:15", "25:00" }) {
			assertTrue(ScheduleTask.asnMetaSyncDue(false, invalid, "04:15"), String.valueOf(invalid));
		}
		assertFalse(ScheduleTask.asnMetaSyncDue(false, "25:00", "04:16"));
	}

	/** 跑一次排程，回報是否走到 tryBeginSync；它回 false，所以不會進背景執行緒、不連網。 */
	private static boolean scheduledSyncBegins(Boolean skip, int minutesFromNow) {
		AtomicBoolean begun = new AtomicBoolean(false);
		Date fixed = new Date();
		ScheduleTask task = new ScheduleTask();
		task.now = () -> fixed;
		task.skipAsnMetaSync = skip;
		task.settingService = new SettingService() {
			@Override
			public String get(String key) {
				return "asn.meta.syncTime".equals(key) ? DateUtil.format(DateUtil.offsetMinute(fixed, minutesFromNow), "HH:mm") : null;
			}
		};
		task.asnMetaService = new AsnMetaService() {
			@Override
			public boolean tryBeginSync() {
				begun.set(true);
				return false;
			}
		};
		task.syncAsMeta();
		return begun.get();
	}
}
