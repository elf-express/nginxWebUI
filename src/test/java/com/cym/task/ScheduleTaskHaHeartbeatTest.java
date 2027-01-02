package com.cym.task;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.fail;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.scheduling.annotation.Scheduled;

import com.cym.config.HaPortGuard;
import com.cym.service.HaHeartbeat;
import com.cym.service.HaService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;

import cn.hutool.core.util.ReflectUtil;

/** E-957：給 keepalived 容器看的心跳，格式要和 nwu-keepalived.sh 的 check 相符 */
class ScheduleTaskHaHeartbeatTest {
	private static final long TIME = 1_790_000_000_000L;

	@TempDir
	Path home;

	private Path ha;
	private ScheduleTask task;

	@BeforeEach
	void setUp() {
		ha = home.resolve("ha");
		task = new ScheduleTask();
		task.haService = new HaService() {
			@Override
			public Path haDir() {
				return ha;
			}
		};
	}

	@Test
	void haHeartbeat_writesTimeAndNginx() throws Exception {
		Files.createDirectories(ha);
		Files.writeString(ha.resolve("host.json"), "{}");
		Path heartbeat = ha.resolve("heartbeat.json");

		task.now = () -> new Date(TIME);
		task.nginxRunning = () -> true;
		task.haHeartbeat();
		assertEquals("{\"time\":1790000000000,\"nginx\":true}\n", Files.readString(heartbeat));

		task.now = () -> new Date(TIME + 2000);
		task.nginxRunning = () -> false;
		task.haHeartbeat();
		assertEquals("{\"time\":1790000002000,\"nginx\":false}\n", Files.readString(heartbeat));

		// 上一輪還在查 nginx 時直接略過；連續幾輪都很慢也只記一次略過，等到有一輪期間沒有略過才記一次恢復
		String skipped = "ha heartbeat skipped, the previous one is still running";
		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			for (int round = 1; round <= 2; round++) {
				Files.delete(heartbeat);
				int[] checks = { 0 };
				boolean[] wroteWhileRunning = { false };
				task.nginxRunning = () -> {
					if (++checks[0] == 1) {
						task.haHeartbeat();
						task.haHeartbeat();
						wroteWhileRunning[0] = Files.exists(heartbeat);
					}
					return false;
				};
				task.haHeartbeat();
				assertEquals(1, checks[0]);
				assertFalse(wroteWhileRunning[0]);
				assertEquals("{\"time\":1790000002000,\"nginx\":false}\n", Files.readString(heartbeat));
				assertEquals(List.of(skipped), log.messages());
			}

			// 還沒恢復就丟例外：記過略過，仍要記得到真正的原因
			task.nginxRunning = () -> {
				throw new IllegalStateException("ps");
			};
			task.haHeartbeat();
			task.haHeartbeat();
			assertEquals(List.of(skipped, "ha heartbeat failed"), log.messages());

			task.nginxRunning = () -> false;
			task.haHeartbeat();
			task.haHeartbeat();
			assertEquals(List.of(skipped, "ha heartbeat failed", "ha heartbeat recovered"), log.messages());
		}

		// 查 nginx 丟例外之後，下一輪照常寫
		Files.delete(heartbeat);
		task.nginxRunning = () -> {
			throw new IllegalStateException("ps");
		};
		task.haHeartbeat();
		assertFalse(Files.exists(heartbeat));
		task.nginxRunning = () -> false;
		task.haHeartbeat();
		assertEquals("{\"time\":1790000002000,\"nginx\":false}\n", Files.readString(heartbeat));

		// 有內容的資料夾換不掉：寫檔失敗不往外丟，連續失敗只記一次，恢復後再失敗才再記
		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			for (int round = 1; round <= 2; round++) {
				Files.deleteIfExists(heartbeat);
				Files.createDirectories(heartbeat.resolve("child"));
				task.haHeartbeat();
				task.haHeartbeat();
				assertEquals(round, log.messages().stream().filter("ha heartbeat failed"::equals).count());

				Files.delete(heartbeat.resolve("child"));
				Files.delete(heartbeat);
				task.haHeartbeat();
				assertEquals("{\"time\":1790000002000,\"nginx\":false}\n", Files.readString(heartbeat));
			}
		}
	}

	/** E-1018：別的行程改了主備設定（例如在主機上解除），兩秒內跟上；讀不到時不往外丟，連續失敗只記一次 */
	@Test
	void refreshHaPort_followsTheDatabase() throws Exception {
		assertEquals("1/2 * * * * ?", ScheduleTask.class.getMethod("refreshHaPort").getAnnotation(Scheduled.class).cron());
		boolean[] broken = { false };
		SettingService settings = new SettingService() {
			@Override
			public String get(String key) {
				if (broken[0]) {
					throw new IllegalStateException("db-secret-in-message");
				}
				return super.get(key);
			}
		};
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		task.haPortGuard = new HaPortGuard();
		ReflectUtil.setFieldValue(task.haPortGuard, "settingService", settings);
		task.refreshHaPort();
		assertEquals(HaPortGuard.Verdict.OPEN, task.haPortGuard.check("192.0.2.99", "/"));

		settings.set("ha.enabled", "true");
		settings.set("ha.role", "backup");
		task.refreshHaPort();
		assertEquals(HaPortGuard.Verdict.DROP, task.haPortGuard.check("192.0.2.99", "/"));

		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			String failed = "cannot read the failover settings for the port (IllegalStateException)";
			for (int round = 1; round <= 2; round++) {
				broken[0] = true;
				task.refreshHaPort();
				task.refreshHaPort();
				assertEquals(HaPortGuard.Verdict.DROP, task.haPortGuard.check("192.0.2.99", "/"));
				broken[0] = false;
				task.refreshHaPort();
				assertEquals(Collections.nCopies(round, failed), log.messages());
			}
		}

		settings.set("ha.enabled", "false");
		task.refreshHaPort();
		assertEquals(HaPortGuard.Verdict.OPEN, task.haPortGuard.check("192.0.2.99", "/"));
	}

	/** 資料庫卡住時後面的輪次直接略過，不可以占滿所有排程共用的執行緒 */
	@Test
	void refreshHaPort_skipsWhileTheLastOneIsRunning() {
		int[] reads = { 0 };
		task.haPortGuard = new HaPortGuard() {
			@Override
			public void refresh() {
				if (++reads[0] == 1) {
					task.refreshHaPort();
				}
			}
		};

		task.refreshHaPort();
		assertEquals(1, reads[0]);
		task.refreshHaPort();
		assertEquals(2, reads[0]);
	}

	/** E-1018：每 5 秒量一次備機；讀不到設定時不往外丟，連續失敗只記一次，而且不記例外的訊息 */
	@Test
	void measureHaPeer_runsEveryFiveSeconds() throws Exception {
		Scheduled scheduled = ScheduleTask.class.getMethod("measureHaPeer").getAnnotation(Scheduled.class);
		assertNotNull(scheduled, "沒有排程");
		assertEquals("3/5 * * * * ?", scheduled.cron());
		int[] runs = { 0 };
		boolean[] broken = { false };
		task.haPeerHeartbeat = new HaHeartbeat() {
			@Override
			public void run() {
				runs[0]++;
				if (broken[0]) {
					throw new IllegalStateException("db-secret-in-message");
				}
			}
		};
		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			for (int round = 1; round <= 2; round++) {
				broken[0] = true;
				task.measureHaPeer();
				task.measureHaPeer();
				broken[0] = false;
				task.measureHaPeer();
				assertEquals(Collections.nCopies(round, "cannot measure the standby (IllegalStateException)"), log.messages());
			}
		}
		assertEquals(6, runs[0]);
	}

	@Test
	void haHeartbeat_noHostJson_writesNothing() throws Exception {
		task.nginxRunning = () -> fail("沒有 keepalived 服務時不必查 nginx");

		task.haHeartbeat();
		assertFalse(Files.exists(ha));

		Files.createDirectories(ha);
		task.haHeartbeat();
		try (Stream<Path> files = Files.list(ha)) {
			assertEquals(List.of(), files.toList());
		}
	}
}
