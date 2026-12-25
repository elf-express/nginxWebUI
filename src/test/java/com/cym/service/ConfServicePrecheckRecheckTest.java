package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.io.UncheckedIOException;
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
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

class ConfServicePrecheckRecheckTest {
	@TempDir Path home;
	final List<String> commands = new ArrayList<>();

	@org.junit.jupiter.api.BeforeEach void setUpPathGuard() { com.cym.utils.NginxPathGuard.configure(null, java.util.List.of()); }

	@org.junit.jupiter.api.AfterEach void resetPathGuard() { com.cym.utils.NginxPathGuard.resetDefaults(); }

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
		exe.toFile().setExecutable(true);
		ConfService service = setup(new NginxTestLockTest.FixedConfService(), exe.toString());
		assertSkipped(service, List.of("nginxExe is not a safe nginx path, skip precheck"));
		assertTrue(Files.isRegularFile(home.resolve("temp/nginx.conf")));
		assertFalse(Files.exists(exe));
	}

	@Test void precheckKeepsTempWhenPrefixDisappearsDuringBuild() throws Exception {
		Path prefix = Files.createDirectory(home.resolve("prefix"));
		Path temp = Files.createDirectory(home.resolve("temp"));
		Path previous = Files.writeString(temp.resolve("nginx.conf"), "previous");
		Path child = Files.writeString(Files.createDirectory(temp.resolve("conf.d")).resolve("keep.conf"), "keep");
		ConfService service = setup(new NginxTestLockTest.FixedConfService() {
			@Override public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
				try {
					Files.delete(prefix);
				} catch (IOException e) {
					throw new UncheckedIOException(e);
				}
				return super.buildConf(decompose, check);
			}
		}, "nginx");
		service.settingService.set("nginxDir", prefix.toString());
		assertSkipped(service, List.of("nginxDir is not a safe nginx path, skip precheck"));
		assertEquals("previous", Files.readString(previous));
		assertEquals("keep", Files.readString(child));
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
		MessageUtils messages = TestMessages.load();
		messages.setSettingService(service.settingService);
		service.m = messages;
		for (String language : List.of("", "zh_TW", "en_US")) {
			service.settingService.set("lang", language);
			assertEquals(messages.get("confStr.subNameInvalid"), service.precheckConf());
		}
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
