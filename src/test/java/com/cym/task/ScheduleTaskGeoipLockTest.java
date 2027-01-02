package com.cym.task;

import static org.junit.jupiter.api.Assertions.*;

import java.time.Duration;
import java.util.Date;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.controller.adminPage.GeoipController;
import com.cym.service.GeoipService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.date.DateUtil;
import cn.hutool.core.util.ReflectUtil;

/** E-781（E-618 第 69 條）：真正的 ScheduleTask.fetchGeoip() 與手動下載端點共用 GeoipService 的下載鎖。 */
class ScheduleTaskGeoipLockTest {
	private static final String DOWNLOAD_THREAD = "geoip-download";
	private static final long WAIT_MS = 5_000;

	private record Download(String key, Thread thread) {
	}

	/** 只換掉會連網的下載方法與排程時間；下載鎖用 GeoipService 真正的實作。 */
	private static class FakeGeoipService extends GeoipService {
		final List<Download> downloads = new CopyOnWriteArrayList<>();
		final AtomicInteger cloudflare = new AtomicInteger();
		final CountDownLatch entered = new CountDownLatch(1);
		final CountDownLatch release = new CountDownLatch(1);
		/** 這個 key 的下載會停住，直到測試放開 release；null＝都不停 */
		volatile String holdKey;

		@Override
		public boolean download(String key) {
			downloads.add(new Download(key, Thread.currentThread()));
			if (key.equals(holdKey)) {
				entered.countDown();
				await(release, "release of download " + key);
			}
			return true;
		}

		@Override
		public boolean downloadCloudflare() {
			cloudflare.incrementAndGet();
			return true;
		}

		/** 回目前的 HH:mm，讓 fetchGeoip() 走「下載全部」；第 59 秒先等到換分鐘，避免兩次讀時間跨分鐘。 */
		@Override
		public String getFetchTime() {
			long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(WAIT_MS);
			Date now = new Date();
			while (DateUtil.second(now) == 59) {
				assertTrue(System.nanoTime() < deadline, "the minute did not roll over in time");
				try {
					Thread.sleep(50);
				} catch (InterruptedException e) {
					throw new IllegalStateException(e);
				}
				now = new Date();
			}
			return DateUtil.format(now, "HH:mm");
		}

		List<String> keys() {
			return downloads.stream().map(Download::key).toList();
		}
	}

	private FakeGeoipService service;
	private GeoipController controller;
	private ScheduleTask task;
	private MessageUtils m;

	@BeforeEach
	void setUp() {
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", new InMemorySqlHelper());
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		service = new FakeGeoipService();
		controller = new GeoipController();
		ReflectUtil.setFieldValue(controller, "geoipService", service);
		ReflectUtil.setFieldValue(controller, "m", m);
		task = new ScheduleTask();
		task.geoipService = service;
	}

	private static void await(CountDownLatch latch, String what) {
		try {
			assertTrue(latch.await(WAIT_MS, TimeUnit.MILLISECONDS), "timed out waiting for " + what);
		} catch (InterruptedException e) {
			throw new IllegalStateException(e);
		}
	}

	/** 等排程開的下載執行緒全部結束；fetchGeoip() 返回時執行緒已經 start，不會漏看。 */
	private static void awaitDownloadThreads() throws InterruptedException {
		for (Thread thread : Thread.getAllStackTraces().keySet()) {
			if (DOWNLOAD_THREAD.equals(thread.getName())) {
				thread.join(WAIT_MS);
				assertFalse(thread.isAlive(), "the geoip-download thread did not finish");
			}
		}
	}

	private void assertBusy(JsonResult result) {
		assertFalse(result.isSuccess());
		assertNotNull(m.get("geoipStr.busy"));
		assertEquals(m.get("geoipStr.busy"), result.getMsg());
	}

	@Test
	void manualDownloadIsBusyWhileScheduleRuns() throws Exception {
		service.holdKey = "all";
		try {
			task.fetchGeoip();
			await(service.entered, "the scheduled download");

			assertBusy(controller.download("city"));
			assertBusy(controller.downloadCloudflare());

			assertEquals(List.of("all"), service.keys());
			assertEquals(DOWNLOAD_THREAD, service.downloads.get(0).thread().getName());
			assertEquals(0, service.cloudflare.get());
		} finally {
			service.release.countDown();
			awaitDownloadThreads();
		}
	}

	@Test
	void scheduleSkipsWhileManualDownloadHoldsLock() throws Exception {
		service.holdKey = "city";
		CompletableFuture<JsonResult> manual = CompletableFuture.supplyAsync(() -> controller.download("city"));
		try {
			await(service.entered, "the manual download");

			task.fetchGeoip();
			awaitDownloadThreads();

			assertEquals(List.of("city"), service.keys());
		} finally {
			service.release.countDown();
			awaitDownloadThreads();
		}
		assertTrue(manual.get(WAIT_MS, TimeUnit.MILLISECONDS).isSuccess());
	}

	@Test
	void cloudflareDownloadWorksAfterScheduleReleasesLock() throws Exception {
		task.fetchGeoip();
		awaitDownloadThreads();
		assertEquals(List.of("all"), service.keys());

		JsonResult result = controller.downloadCloudflare();

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(1, service.cloudflare.get());
		assertTrue(service.tryBeginDownload());
	}

	/** 下載在背景執行緒做，做完才算寫入結束 */
	@Test
	void downloadWaitsForTheUpgradeAndTheUpgradeForIt() throws Exception {
		service.holdKey = "all";
		task.upgradeLock.setRunning(true);
		task.fetchGeoip();
		awaitDownloadThreads();
		assertEquals(List.of(), service.keys());
		assertTrue(service.tryBeginDownload());
		service.endDownload();

		task.upgradeLock.setRunning(false);
		try {
			task.fetchGeoip();
			await(service.entered, "the scheduled download");
			assertFalse(task.upgradeLock.awaitIdle(Duration.ZERO));
		} finally {
			service.release.countDown();
			awaitDownloadThreads();
		}
		assertTrue(task.upgradeLock.awaitIdle(Duration.ZERO));
	}
}
