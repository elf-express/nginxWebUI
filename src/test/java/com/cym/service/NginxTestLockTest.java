package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.ConfExt;
import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/**
 * E-538：所有「寫 temp/ 再跑 nginx -t」的入口共用同一把鎖，鎖住寫入＋執行整段。
 * 先用一個被卡住的 nginx -t 佔住鎖，再確認其他入口要等它跑完才動 temp。
 */
public class NginxTestLockTest {
	@TempDir
	Path home;
	String homeStr;
	HomeConfig homeConfig;
	final CountDownLatch entered = new CountDownLatch(1);
	final CountDownLatch release = new CountDownLatch(1);
	final ExecutorService pool = Executors.newFixedThreadPool(3);

	@BeforeEach
	void setUp() {
		homeStr = home.toString().replace('\\', '/') + "/";
		homeConfig = new HomeConfig();
		homeConfig.home = homeStr;
		com.cym.utils.NginxPathGuard.configure(null, java.util.List.of());
	}

	@AfterEach
	void tearDown() {
		com.cym.utils.NginxPathGuard.resetDefaults();
		release.countDown();
		pool.shutdownNow();
	}

	/** 跑 nginx -t 時卡住、直到 release 的檢查服務 */
	NginxTestService blockingService() {
		NginxTestService s = newService();
		s.exec = cmd -> {
			entered.countDown();
			try {
				release.await(10, TimeUnit.SECONDS);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			}
			return "test is successful";
		};
		return s;
	}

	NginxTestService newService() {
		NginxTestService s = new NginxTestService();
		ReflectUtil.setFieldValue(s, "confService", new ConfService());
		ReflectUtil.setFieldValue(s, "homeConfig", homeConfig);
		return s;
	}

	/** 先啟動被卡住的檢查，確認它已佔住鎖 */
	Future<NginxTestResult> holdLock() throws Exception {
		NginxTestService blocking = blockingService();
		Future<NginxTestResult> first = pool.submit(() -> blocking.test("nginx", "", new ConfPayload("events {}\nhttp { # first\n}", List.of(), List.of())));
		assertTrue(entered.await(5, TimeUnit.SECONDS), "第一個 nginx -t 沒有開始");
		return first;
	}

	static <T> void assertStillWaiting(Future<T> f) throws Exception {
		assertThrows(TimeoutException.class, () -> f.get(300, TimeUnit.MILLISECONDS), "應該要等第一個 nginx -t 跑完");
	}

	/** 假的 nginx 執行檔：印出成功訊息，可選擇先睡幾秒 */
	public static String fakeNginx(Path dir, int sleepSeconds) throws Exception {
		Path script = Files.createDirectories(dir.resolve("fake-nginx-" + sleepSeconds)).resolve("nginx");
		Files.writeString(script, "#!/bin/sh\n" + (sleepSeconds > 0 ? "sleep " + sleepSeconds + "\n" : "")
				+ "echo 'nginx: the configuration file x syntax is ok'\necho 'nginx: configuration file x test is successful'\n");
		Files.setPosixFilePermissions(script, PosixFilePermissions.fromString("rwxr-xr-x"));
		return script.toString().replace('\\', '/');
	}

	/** buildConf 直接回固定內容的 ConfService，避免整套資料庫依賴 */
	static class FixedConfService extends ConfService {
		@Override
		public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
			ConfExt ext = new ConfExt();
			ext.setConf("events {}\nhttp { # precheck\n}");
			ext.setFileList(new ArrayList<>());
			return ext;
		}
	}

	ConfService precheckService(String nginxExe) {
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		settings.set("nginxExe", nginxExe);
		ConfService confService = new FixedConfService();
		ReflectUtil.setFieldValue(confService, "settingService", settings);
		ReflectUtil.setFieldValue(confService, "homeConfig", homeConfig);
		return confService;
	}

	@Test
	void anotherNginxTestServiceWaitsForTheRunningCheck() throws Exception {
		Future<NginxTestResult> first = holdLock();
		List<String> secondCmds = new ArrayList<>();
		NginxTestService other = newService();
		other.exec = cmd -> {
			secondCmds.add(cmd);
			return "test is successful";
		};
		Future<NginxTestResult> second = pool.submit(() -> other.test("nginx", "", new ConfPayload("events {}\nhttp { # second\n}", List.of(), List.of())));

		assertStillWaiting(second);
		assertEquals("events {}\nhttp { # first\n}", Files.readString(home.resolve("temp/nginx.conf")), "第一個檢查跑完前 temp 不能被改寫");
		release.countDown();
		assertTrue(first.get(5, TimeUnit.SECONDS).passed());
		assertTrue(second.get(5, TimeUnit.SECONDS).passed());
		assertEquals(1, secondCmds.size());
	}

	@Test
	@DisabledOnOs(OS.WINDOWS)
	void precheckConfWaitsForTheRunningCheck() throws Exception {
		ConfService confService = precheckService(fakeNginx(home, 0));
		Future<NginxTestResult> first = holdLock();
		Future<String> precheck = pool.submit(confService::precheckConf);

		assertStillWaiting(precheck);
		assertEquals("events {}\nhttp { # first\n}", Files.readString(home.resolve("temp/nginx.conf")));
		release.countDown();
		first.get(5, TimeUnit.SECONDS);
		assertNull(precheck.get(10, TimeUnit.SECONDS), "預檢應該通過");
		assertEquals("events {}\nhttp { # precheck\n}", Files.readString(home.resolve("temp/nginx.conf")));
	}

	/** 審查 Important：等鎖要有上限，等的時候也不能握著 ConfService 的鎖（否則 buildConf 全部卡住） */
	@Test
	@DisabledOnOs(OS.WINDOWS)
	void precheckConfGivesUpWaitingForTheLockAndDoesNotBlockBuildConf() throws Exception {
		ConfService confService = precheckService(fakeNginx(home, 0));
		confService.precheckTimeoutSeconds = 1;
		holdLock();
		Future<String> precheck = pool.submit(confService::precheckConf);
		Thread.sleep(200);
		Future<ConfExt> build = pool.submit(() -> confService.buildConf(false, false));
		assertNotNull(build.get(500, TimeUnit.MILLISECONDS), "precheckConf 等鎖時不能擋住 buildConf");
		assertEquals("SKIPPED", precheck.get(5, TimeUnit.SECONDS));
		assertEquals("events {}\nhttp { # first\n}", Files.readString(home.resolve("temp/nginx.conf")), "沒拿到鎖就不能動 temp");
	}

	@Test
	void precheckConfIsSkippedWhenNginxCannotRun() {
		assertEquals("SKIPPED", precheckService(homeStr + "no-such-nginx").precheckConf());
	}

	@Test
	@DisabledOnOs(OS.WINDOWS)
	void precheckConfIsSkippedOnTimeout() throws Exception {
		ConfService confService = precheckService(fakeNginx(home, 5));
		confService.precheckTimeoutSeconds = 1;
		assertEquals("SKIPPED", confService.precheckConf());
	}
}
