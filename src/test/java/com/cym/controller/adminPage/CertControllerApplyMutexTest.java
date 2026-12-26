package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;

import cn.hutool.core.util.ReflectUtil;
import com.cym.config.HomeConfig;
import com.cym.model.Cert;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.TimeExeUtils;

/** 憑證申請一次只能跑一個：執行中擋下第二個，結束後可以再申請（A-8）。 */
@EnabledOnOs(OS.LINUX)
class CertControllerApplyMutexTest {
	private static final long WAIT_SECONDS = 5;

	private final CertController controller = new CertController();
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final Cert cert = new Cert();
	private final MessageUtils messages = TestMessages.load();
	private final BlockingExecutor executor = new BlockingExecutor();

	/** 只有第 1 次呼叫會停住；之後立即回傳，互斥被拿掉時測試才會以斷言失敗結束，不會卡住 */
	private static class BlockingExecutor extends TimeExeUtils {
		final CountDownLatch entered = new CountDownLatch(1);
		final CountDownLatch release = new CountDownLatch(1);
		final AtomicInteger calls = new AtomicInteger();

		@Override
		public String execCMD(List<String> cmd, String[] envs, long timeout) {
			if (calls.incrementAndGet() == 1) {
				entered.countDown();
				try {
					release.await(WAIT_SECONDS, TimeUnit.SECONDS);
				} catch (InterruptedException e) {
					Thread.currentThread().interrupt();
				}
			}
			return "no certificate issued";
		}
	}

	@BeforeEach
	void setUp() {
		HomeConfig config = new HomeConfig();
		config.home = "/certificate fixture/";
		config.acmeSh = config.home + ".acme.sh/acme.sh";
		controller.settingService = new SettingService();
		ReflectUtil.setFieldValue(controller.settingService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(messages, "settingService", controller.settingService);
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "homeConfig", config);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		controller.timeExeUtils = executor;
		cert.setDomain("mutex.example.com");
		cert.setType(0);
		cert.setDnsType("cfToken");
		cert.setCfToken("fixture-token");
		sql.insert(cert);
	}

	private JsonResult apply() {
		return controller.apply(cert.getId(), "issue");
	}

	private Thread startFirstApply() {
		Thread first = new Thread(this::apply, "e783-first-apply");
		first.setDaemon(true);
		first.start();
		return first;
	}

	private void awaitFirstRunning() throws InterruptedException {
		assertTrue(executor.entered.await(WAIT_SECONDS, TimeUnit.SECONDS), "first apply should reach the command");
	}

	private void finish(Thread first) throws InterruptedException {
		executor.release.countDown();
		first.join(TimeUnit.SECONDS.toMillis(WAIT_SECONDS));
		assertFalse(first.isAlive(), "first apply should have ended");
	}

	@Test
	void secondApplyIsRejectedWhileFirstRuns() throws InterruptedException {
		Thread first = startFirstApply();
		try {
			awaitFirstRunning();

			JsonResult second = apply();

			assertAll(
					() -> assertFalse(second.isSuccess()),
					() -> assertEquals(messages.get("certStr.error4"), second.getMsg()),
					() -> assertEquals(1, executor.calls.get()));
		} finally {
			finish(first);
		}
	}

	@Test
	void applyWorksAgainAfterFirstEnds() throws InterruptedException {
		Thread first = startFirstApply();
		try {
			awaitFirstRunning();
		} finally {
			finish(first);
		}

		JsonResult again = apply();

		assertAll(
				() -> assertNotEquals(messages.get("certStr.error4"), again.getMsg()),
				() -> assertEquals(messages.get("certStr.applyFail"), again.getMsg()),
				() -> assertEquals(2, executor.calls.get()));
	}
}
