package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.ConfExt;
import com.cym.ext.ConfFile;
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
		try (LogCapture logs = LogCapture.attach(service.getClass())) {
			assertEquals("SKIPPED", service.precheckConf());
			assertEquals(expectedLogs, logs.messages());
		}
		assertTrue(commands.isEmpty());
	}

	void assertSkippedBeforeTempWrite(ConfService service, List<String> expectedLogs) {
		assertSkipped(service, expectedLogs);
		assertFalse(Files.exists(home.resolve("temp")));
	}

	@Test void precheckBadExeSkipped() {
		assertSkippedBeforeTempWrite(setup(new ConfService(), "nginx$(id)"), List.of("nginxExe is not a safe nginx path, skip precheck"));
	}

	@Test void precheckBadDirSkipped() throws Exception {
		ConfService service = setup(new ConfService(), "nginx");
		service.settingService.set("nginxDir", Files.createDirectory(home.resolve("a$b")).toString());
		assertSkippedBeforeTempWrite(service, List.of("nginxDir is not a safe nginx path, skip precheck"));
	}

	@Test void precheckEmptySkipped() {
		assertSkippedBeforeTempWrite(setup(new ConfService(), ""), List.of());
	}

	@Test void precheckSkipsExeRemovedByTempWrite() throws Exception {
		Path exe = Files.createFile(Files.createDirectory(home.resolve("temp")).resolve("nginx"));
		ConfService service = setup(new NginxTestLockTest.FixedConfService(), exe.toString());
		assertSkipped(service, List.of("nginxExe is not a safe nginx path, skip precheck"));
		assertTrue(Files.isRegularFile(home.resolve("temp/nginx.conf")));
		assertFalse(Files.exists(exe));
	}

	@Test void precheckSkipsDirRemovedByTempWrite() throws Exception {
		Path dir = Files.createDirectories(home.resolve("temp/prefix"));
		ConfService service = setup(new NginxTestLockTest.FixedConfService(), "nginx");
		service.settingService.set("nginxDir", dir.toString());
		assertSkipped(service, List.of("nginxDir is not a safe nginx path, skip precheck"));
		assertTrue(Files.isRegularFile(home.resolve("temp/nginx.conf")));
		assertFalse(Files.exists(dir));
	}

	@Test void invalidGeneratedChildFailsPrecheckWithoutWritingOrRunning() throws Exception {
		ConfService service = setup(new NginxTestLockTest.FixedConfService() {
			@Override public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
				ConfExt ext = super.buildConf(decompose, check);
				ConfFile child = new ConfFile();
				child.setName("nested/file.conf");
				child.setConf("content");
				ext.setFileList(List.of(child));
				return ext;
			}
		}, "nginx");
		Path previous = Files.writeString(Files.createDirectory(home.resolve("temp")).resolve("nginx.conf"), "previous");
		assertEquals("Invalid configuration payload", service.precheckConf());
		assertTrue(commands.isEmpty());
		assertEquals("previous", Files.readString(previous));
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
