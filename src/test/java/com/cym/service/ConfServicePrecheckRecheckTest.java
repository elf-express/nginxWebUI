package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;

import cn.hutool.core.util.ReflectUtil;

class ConfServicePrecheckRecheckTest {
	@TempDir Path home;
	final List<String> commands = new ArrayList<>();

	ConfService setup(ConfService service, String exe) {
		service.settingService = new SettingService();
		ReflectUtil.setFieldValue(service.settingService, "sqlHelper", new InMemorySqlHelper());
		service.settingService.set("nginxExe", exe);
		service.homeConfig = new HomeConfig();
		service.homeConfig.home = home.toString().replace('\\', '/') + "/";
		service.precheckExec = cmd -> { commands.add(cmd); return "test is successful"; };
		return service;
	}

	void assertSkipped(ConfService service, List<String> expectedLogs) {
		try (LogCapture logs = LogCapture.attach(ConfService.class)) {
			assertEquals("SKIPPED", service.precheckConf());
			assertEquals(expectedLogs, logs.messages());
		}
		assertTrue(commands.isEmpty());
		assertFalse(Files.exists(home.resolve("temp")));
	}

	@Test void precheckBadExeSkipped() {
		assertSkipped(setup(new ConfService(), "nginx$(id)"), List.of("nginxExe is not a safe nginx path, skip precheck"));
	}

	@Test void precheckBadDirSkipped() throws Exception {
		ConfService service = setup(new ConfService(), "nginx");
		service.settingService.set("nginxDir", Files.createDirectory(home.resolve("a$b")).toString());
		assertSkipped(service, List.of("nginxDir is not a safe nginx path, skip precheck"));
	}

	@Test void precheckEmptySkipped() {
		assertSkipped(setup(new ConfService(), ""), List.of());
	}

	@Test void precheckNullDirAccepted() {
		ConfService service = setup(new NginxTestLockTest.FixedConfService(), "nginx");
		assertNull(service.precheckConf());
		assertEquals(List.of("nginx -t -c " + service.homeConfig.home + "temp/nginx.conf"), commands);
	}

	@Test void precheckGoodSameString() throws Exception {
		ConfService service = setup(new NginxTestLockTest.FixedConfService(), "nginx");
		String prefix = Files.createDirectory(home.resolve("prefix")).toString().replace('\\', '/');
		service.settingService.set("nginxDir", prefix);
		assertNull(service.precheckConf());
		assertEquals(List.of("nginx -t -c " + service.homeConfig.home + "temp/nginx.conf -p " + prefix), commands);
	}
}
