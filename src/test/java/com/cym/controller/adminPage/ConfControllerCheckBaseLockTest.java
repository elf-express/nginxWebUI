package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Function;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.ConfExt;
import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.service.ConfService;
import com.cym.service.NginxTestLockTest;
import com.cym.service.NginxTestService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-538：遠端管理頁與 /api/nginx/checkBase 走的 checkBase 也要等正在跑的 nginx -t */
class ConfControllerCheckBaseLockTest {
	@TempDir
	Path home;
	final CountDownLatch entered = new CountDownLatch(1);
	final CountDownLatch release = new CountDownLatch(1);
	final ExecutorService pool = Executors.newFixedThreadPool(2);

	@org.junit.jupiter.api.BeforeEach
	void setUpPathGuard() {
		com.cym.utils.NginxPathGuard.configure(null, java.util.List.of());
	}

	@AfterEach
	void tearDown() {
		com.cym.utils.NginxPathGuard.resetDefaults();
		release.countDown();
		pool.shutdownNow();
	}

	@Test
	@DisabledOnOs(OS.WINDOWS)
	void checkBaseStopsAHangingNginxAndReportsTimeout() throws Exception {
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home.toString().replace('\\', '/') + "/";
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		settings.set("nginxExe", NginxTestLockTest.fakeNginx(home, 5));
		MessageUtils m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		ConfService confService = new ConfService() {
			@Override
			public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
				ConfExt ext = new ConfExt();
				ext.setConf("events {}");
				ext.setFileList(new ArrayList<>());
				return ext;
			}
		};
		ConfController controller = new ConfController();
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "confService", confService);
		ReflectUtil.setFieldValue(controller, "homeConfig", homeConfig);
		controller.checkTimeoutSeconds = 1;

		long start = System.currentTimeMillis();
		JsonResult r = controller.checkBase();
		assertTrue(System.currentTimeMillis() - start < 4000, "逾時後要停掉 nginx，不等它跑完");
		assertFalse(r.isSuccess());
		assertTrue(r.getMsg().contains(m.get("confStr.verifyTimeout")), r.getMsg());
	}

	@Test
	@DisabledOnOs(OS.WINDOWS)
	void checkBaseWaitsForTheRunningCheck() throws Exception {
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home.toString().replace('\\', '/') + "/";

		NginxTestService blocking = new NginxTestService();
		ReflectUtil.setFieldValue(blocking, "confService", new ConfService());
		ReflectUtil.setFieldValue(blocking, "homeConfig", homeConfig);
		Function<String, String> blockingExec = cmd -> {
			entered.countDown();
			try {
				release.await(10, TimeUnit.SECONDS);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			}
			return "test is successful";
		};
		ReflectUtil.setFieldValue(blocking, "exec", blockingExec);

		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		settings.set("nginxExe", NginxTestLockTest.fakeNginx(home, 0));
		MessageUtils m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		ConfService confService = new ConfService() {
			@Override
			public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
				ConfExt ext = new ConfExt();
				ext.setConf("events {}\nhttp { # checkBase\n}");
				ext.setFileList(new ArrayList<>());
				return ext;
			}
		};
		ConfController controller = new ConfController();
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "confService", confService);
		ReflectUtil.setFieldValue(controller, "homeConfig", homeConfig);

		Future<NginxTestResult> first = pool.submit(() -> blocking.test("nginx", "", new ConfPayload("events {}\nhttp { # first\n}", List.of(), List.of())));
		assertTrue(entered.await(5, TimeUnit.SECONDS));
		Future<JsonResult> checkBase = pool.submit(controller::checkBase);

		assertThrows(TimeoutException.class, () -> checkBase.get(300, TimeUnit.MILLISECONDS), "checkBase 應該要等第一個 nginx -t 跑完");
		assertEquals("events {}\nhttp { # first\n}", Files.readString(home.resolve("temp/nginx.conf")));
		release.countDown();
		first.get(5, TimeUnit.SECONDS);
		assertTrue(checkBase.get(10, TimeUnit.SECONDS).isSuccess());
		assertEquals("events {}\nhttp { # checkBase\n}", Files.readString(home.resolve("temp/nginx.conf")));
	}
}
