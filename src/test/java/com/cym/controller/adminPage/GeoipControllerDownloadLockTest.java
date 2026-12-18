package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.GeoipService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-554：GeoIP 手動下載與排程共用 GeoipService 的下載鎖；拿不到鎖回 geoipStr.busy，例外也會釋放鎖。 */
class GeoipControllerDownloadLockTest {
	/** 覆寫兩支下載方法：計數，可設成回 true、丟例外，或在下載中做事。 */
	static class FakeGeoipService extends GeoipService {
		final AtomicInteger downloads = new AtomicInteger();
		final AtomicInteger cloudflare = new AtomicInteger();
		boolean fail;
		Runnable during = () -> {
		};

		@Override
		public boolean download(String key) {
			downloads.incrementAndGet();
			during.run();
			if (fail) throw new IllegalStateException("boom");
			return true;
		}

		@Override
		public boolean downloadCloudflare() {
			cloudflare.incrementAndGet();
			during.run();
			if (fail) throw new IllegalStateException("boom");
			return true;
		}
	}

	private FakeGeoipService service;
	private GeoipController controller;
	private MessageUtils m;

	@BeforeEach
	void setUp() {
		InMemorySqlHelper sql = new InMemorySqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		service = new FakeGeoipService();
		controller = new GeoipController();
		ReflectUtil.setFieldValue(controller, "geoipService", service);
		ReflectUtil.setFieldValue(controller, "m", m);
	}

	private void assertBusy(JsonResult result) {
		assertFalse(result.isSuccess());
		assertNotNull(m.get("geoipStr.busy"));
		assertEquals(m.get("geoipStr.busy"), result.getMsg());
	}

	@Test
	void busyWhileScheduleHoldsLock() {
		assertTrue(service.tryBeginDownload());

		assertBusy(controller.download("city"));
		assertEquals(0, service.downloads.get());
	}

	@Test
	void cloudflareBusyWhileLocked() {
		assertTrue(service.tryBeginDownload());

		assertBusy(controller.downloadCloudflare());
		assertEquals(0, service.cloudflare.get());
	}

	@Test
	void proceedsAfterRelease() {
		assertTrue(service.tryBeginDownload());
		service.endDownload();

		assertTrue(controller.download("city").isSuccess());
		assertEquals(1, service.downloads.get());
		assertTrue(service.tryBeginDownload());
	}

	@Test
	void lockReleasedWhenDownloadThrows() {
		service.fail = true;

		assertThrows(IllegalStateException.class, () -> controller.download("city"));
		assertTrue(service.tryBeginDownload());
		service.endDownload();

		assertThrows(IllegalStateException.class, () -> controller.downloadCloudflare());
		assertTrue(service.tryBeginDownload());
	}

	@Test
	void manualDownloadHoldsLockForSchedule() {
		boolean[] scheduleGotLock = { true };
		service.during = () -> scheduleGotLock[0] = service.tryBeginDownload();

		assertTrue(controller.download("city").isSuccess());

		assertFalse(scheduleGotLock[0]);
		assertTrue(service.tryBeginDownload());
	}
}
