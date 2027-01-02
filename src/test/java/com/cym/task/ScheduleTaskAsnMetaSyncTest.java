package com.cym.task;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Duration;
import java.util.Date;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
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

	/** 同步在背景執行緒做，做完才算寫入結束 */
	@Test
	void syncWaitsForTheUpgradeAndTheUpgradeForIt() throws Exception {
		Date fixed = new Date();
		CountDownLatch entered = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		CompletableFuture<Thread> worker = new CompletableFuture<>();
		ScheduleTask task = new ScheduleTask();
		task.now = () -> fixed;
		task.settingService = new SettingService() {
			@Override
			public String get(String key) {
				return DateUtil.format(fixed, "HH:mm");
			}
		};
		task.asnMetaService = new AsnMetaService() {
			@Override
			public int syncFromRemote() {
				worker.complete(Thread.currentThread());
				entered.countDown();
				try {
					release.await(20, TimeUnit.SECONDS);
				} catch (InterruptedException e) {
					throw new IllegalStateException(e);
				}
				return 0;
			}
		};
		task.upgradeLock.setRunning(true);
		task.syncAsMeta();
		// 沒有佔住同步，之後才能再跑
		assertTrue(task.asnMetaService.tryBeginSync());
		task.asnMetaService.endSync();

		task.upgradeLock.setRunning(false);
		task.syncAsMeta();
		try {
			assertTrue(entered.await(20, TimeUnit.SECONDS));
			assertFalse(task.upgradeLock.awaitIdle(Duration.ZERO));
		} finally {
			release.countDown();
		}
		worker.get(20, TimeUnit.SECONDS).join(20_000);
		assertTrue(task.upgradeLock.awaitIdle(Duration.ZERO));
	}
}
