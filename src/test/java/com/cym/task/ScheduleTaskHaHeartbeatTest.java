package com.cym.task;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.fail;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Date;
import java.util.List;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.service.HaService;
import com.cym.testsupport.LogCapture;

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
