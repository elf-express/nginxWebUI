package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;

import cn.hutool.core.util.ReflectUtil;

/** E-538：nginx -t 卡住時要在逾時後停掉，回報「逾時」而不是語法錯誤，並放開校驗鎖 */
@DisabledOnOs(OS.WINDOWS)
class NginxTestTimeoutTest {
	@TempDir
	Path home;
	NginxTestService service;

	@BeforeEach
	void setUp() {
		com.cym.utils.NginxPathGuard.configure(null, java.util.List.of());
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home.toString().replace('\\', '/') + "/";
		service = new NginxTestService();
		ReflectUtil.setFieldValue(service, "confService", new ConfService());
		ReflectUtil.setFieldValue(service, "homeConfig", homeConfig);
	}

	@org.junit.jupiter.api.AfterEach
	void resetPathGuard() {
		com.cym.utils.NginxPathGuard.resetDefaults();
	}

	private String script(String name, String body) throws Exception {
		Path p = home.resolve(name);
		Files.createDirectories(p.getParent());
		Files.writeString(p, "#!/bin/sh\n" + body);
		Files.setPosixFilePermissions(p, PosixFilePermissions.fromString("rwxr-xr-x"));
		return p.toString().replace('\\', '/');
	}

	@Test
	void execWithTimeoutStopsALongRunningCommand() throws Exception {
		String slow = script("slow.sh", "sleep 5\necho done\n");
		long start = System.currentTimeMillis();
		assertThrows(NginxTestService.NginxTimeoutException.class, () -> NginxTestService.execWithTimeout(slow, 1));
		assertTrue(System.currentTimeMillis() - start < 4000, "應該在逾時後就停掉，不等指令跑完");
	}

	@Test
	void execWithTimeoutReturnsStdoutAndStderr() throws Exception {
		String both = script("both.sh", "echo out-line\necho err-line >&2\n");
		String out = NginxTestService.execWithTimeout(both, 5);
		assertTrue(out.contains("out-line"), out);
		assertTrue(out.contains("err-line"), out);
	}

	@Test
	void testReportsTimeoutAndReleasesTheLock() throws Exception {
		service.timeoutSeconds = 1;
		NginxTestResult r = service.test(script("slow/nginx", "sleep 5\n"), "", new ConfPayload("events {}", List.of(), List.of()));
		assertFalse(r.passed());
		assertTrue(r.timedOut());

		service.timeoutSeconds = 10;
		String fast = script("fast/nginx", "echo 'nginx: configuration file x test is successful'\n");
		NginxTestResult next = service.test(fast, "", new ConfPayload("events {}", List.of(), List.of()));
		assertTrue(next.passed(), "逾時後鎖要放開，下一次校驗照常執行");
		assertFalse(next.timedOut());
	}

	@Test
	void timeoutKeepsTheOutputReadSoFar() throws Exception {
		String slow = script("partial.sh", "echo partial-line\nsleep 10\n");
		NginxTestService.NginxTimeoutException e = assertThrows(NginxTestService.NginxTimeoutException.class,
				() -> NginxTestService.execWithTimeout(slow, 4));
		assertTrue(e.partialOutput().contains("partial-line"), e.partialOutput());
	}

	@Test
	void outputStillOpenAfterExitIsTreatedAsTimeout() throws Exception {
		// 主程序馬上結束，但背景子程序還握著輸出 pipe。JDK 有時會在程序結束時自己讀完並關掉 pipe，
		// 所以結果可能是回傳也可能是逾時；兩種都要在時限內結束，回傳時不能是空字串。
		String leak = script("leak.sh", "echo hi\nsleep 8 &\n");
		long start = System.currentTimeMillis();
		try {
			String out = NginxTestService.execWithTimeout(leak, 2);
			assertTrue(out.contains("hi"), out);
		} catch (NginxTestService.NginxTimeoutException e) {
			assertTrue(e.partialOutput().contains("hi"), e.partialOutput());
		}
		assertTrue(System.currentTimeMillis() - start < 6000, "最多再等剩下的時限");
	}

	@Test
	void timeoutAlsoStopsChildProcesses() throws Exception {
		Path pidFile = home.resolve("child.pid");
		String parent = script("parent.sh", "sleep 30 &\necho $! > " + pidFile + "\nwait\n");
		assertThrows(NginxTestService.NginxTimeoutException.class, () -> NginxTestService.execWithTimeout(parent, 4));
		long pid = Long.parseLong(Files.readString(pidFile).trim());
		long deadline = System.currentTimeMillis() + 3000;
		while (System.currentTimeMillis() < deadline && running(pid)) {
			Thread.sleep(100);
		}
		assertFalse(running(pid), "逾時時子程序也要停掉");
	}

	/** Linux 容器裡 PID 1 不一定回收孤兒，被殺掉的程序會留成 zombie（isAlive 仍為 true），zombie 視同已停止 */
	private static boolean running(long pid) throws Exception {
		Path stat = Path.of("/proc/" + pid + "/stat");
		if (Files.exists(stat)) {
			String s = Files.readString(stat);
			return s.charAt(s.lastIndexOf(')') + 2) != 'Z';
		}
		return ProcessHandle.of(pid).map(ProcessHandle::isAlive).orElse(false);
	}

	@Test
	void interruptIsReportedAsUnverifiedNotAsSyntaxError() throws Exception {
		service.timeoutSeconds = 30;
		String slow = script("interrupt/nginx", "sleep 20\n");
		AtomicReference<NginxTestResult> result = new AtomicReference<>();
		Thread t = new Thread(() -> result.set(service.test(slow, "", new ConfPayload("events {}", List.of(), List.of()))));
		t.start();
		Thread.sleep(1000);
		t.interrupt();
		t.join(5000);
		assertFalse(t.isAlive());
		assertFalse(result.get().passed());
		assertTrue(result.get().timedOut(), "中斷代表沒驗證完，不是語法錯誤");
	}

	@Test
	void checkTimeoutDefaultsTo60AndPrecheckTo15() {
		String old = System.getProperty(NginxTestService.TIMEOUT_PROPERTY);
		try {
			System.clearProperty(NginxTestService.TIMEOUT_PROPERTY);
			assertEquals(60, NginxTestService.checkTimeoutSeconds());
			assertEquals(15, NginxTestService.precheckTimeoutSeconds());
			System.setProperty(NginxTestService.TIMEOUT_PROPERTY, "7");
			assertEquals(7, NginxTestService.checkTimeoutSeconds());
			assertEquals(7, NginxTestService.precheckTimeoutSeconds());
			System.setProperty(NginxTestService.TIMEOUT_PROPERTY, "abc");
			assertEquals(60, NginxTestService.checkTimeoutSeconds());
			System.setProperty(NginxTestService.TIMEOUT_PROPERTY, "0");
			assertEquals(60, NginxTestService.checkTimeoutSeconds());
		} finally {
			if (old == null) {
				System.clearProperty(NginxTestService.TIMEOUT_PROPERTY);
			} else {
				System.setProperty(NginxTestService.TIMEOUT_PROPERTY, old);
			}
		}
	}

	@Test
	void timeoutReturnsOnlyAfterTheProcessHasExited() throws Exception {
		// 回來後呼叫端就放鎖；nginx 若還活著，下一次校驗會在它讀 temp/ 時改檔（PR #232 審查）
		Path pidFile = home.resolve("main.pid");
		String slow = script("main.sh", "echo $$ > " + pidFile + "\nexec sleep 30\n");
		assertThrows(NginxTestService.NginxTimeoutException.class, () -> NginxTestService.execWithTimeout(slow, 4));
		long pid = Long.parseLong(Files.readString(pidFile).trim());
		assertFalse(running(pid), "逾時丟例外時程序必須已經結束");
	}

	@Test
	void interruptedDestroyStillWaitsAndKeepsTheFlag() throws Exception {
		Process p = new ProcessBuilder("/bin/sleep", "30").start();
		Thread.currentThread().interrupt();
		try {
			NginxTestService.destroyTree(p);
			assertTrue(Thread.currentThread().isInterrupted(), "中斷旗標要補回");
		} finally {
			Thread.interrupted();
		}
		assertFalse(p.isAlive(), "被中斷時也要等程序結束");
	}
}
