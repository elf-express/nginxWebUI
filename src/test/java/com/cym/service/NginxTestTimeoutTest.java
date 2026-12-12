package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;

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
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home.toString().replace('\\', '/') + "/";
		service = new NginxTestService();
		ReflectUtil.setFieldValue(service, "confService", new ConfService());
		ReflectUtil.setFieldValue(service, "homeConfig", homeConfig);
	}

	private String script(String name, String body) throws Exception {
		Path p = home.resolve(name);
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
		NginxTestResult r = service.test(script("slow-nginx.sh", "sleep 5\n"), "", new ConfPayload("events {}", List.of(), List.of()));
		assertFalse(r.passed());
		assertTrue(r.timedOut());

		String fast = script("fast-nginx.sh", "echo 'nginx: configuration file x test is successful'\n");
		NginxTestResult next = service.test(fast, "", new ConfPayload("events {}", List.of(), List.of()));
		assertTrue(next.passed(), "逾時後鎖要放開，下一次校驗照常執行");
		assertFalse(next.timedOut());
	}
}
