package com.cym.service.ai;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import cn.hutool.core.util.ReflectUtil;
import com.cym.config.HomeConfig;
import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.service.ConfService;
import com.cym.service.NginxDocService;
import com.cym.service.NginxTestService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;

class AiFixServiceRecheckTest {
	@TempDir Path tmp;
	final AiFixService service = new AiFixService();
	final SettingService settings = new SettingService();
	final AiFixServiceTest.FakeClient client = new AiFixServiceTest.FakeClient();
	final ConfPayload payload = new ConfPayload("events {}", List.of(), List.of());
	final List<String> executables = new ArrayList<>();
	final List<String> directories = new ArrayList<>();

	@BeforeEach void setUp() {
		com.cym.utils.NginxPathGuard.configure(null, java.util.List.of());
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		service.settingService = settings;
		service.aiSettingService = new AiSettingService();
		service.aiSettingService.settingService = settings;
		service.aiSettingService.save("http://ai.local/v1", "m", "sk-test", "", false);
		service.aiClient = client;
		service.nginxTestService = new NginxTestService() {
			@Override public NginxTestResult test(String exe, String dir, ConfPayload p) {
				executables.add(exe);
				directories.add(dir);
				return new NginxTestResult(true, "nginx -t", "test is successful");
			}
		};
		settings.set("nginxExe", "nginx");
	}

	void assertRejected() {
		assertEquals(AiException.Code.NGINX_NOT_SET, assertThrows(AiException.class, () -> service.fix(payload, false)).code());
		assertTrue(executables.isEmpty());
		assertTrue(client.calls.isEmpty());
	}

	@Test void badExeNotSentToAi() {
		settings.set("nginxExe", "nginx$(id)");
		assertRejected();
	}

	@Test void badDirNotSentToAi() throws Exception {
		settings.set("nginxDir", Files.createDirectory(tmp.resolve("a$b")).toString());
		assertRejected();
	}

	@Test void prefixRemovedDuringTempRewriteIsNotSentToAi() throws Exception {
		Path prefix = Files.createDirectories(tmp.resolve("temp/prefix"));
		settings.set("nginxDir", prefix.toString());
		HomeConfig home = new HomeConfig();
		home.home = tmp.toString().replace('\\', '/') + "/";
		MessageUtils messages = TestMessages.load();
		messages.setSettingService(settings);
		NginxTestService nginx = new NginxTestService();
		ReflectUtil.setFieldValue(nginx, "homeConfig", home);
		ReflectUtil.setFieldValue(nginx, "confService", new ConfService());
		ReflectUtil.setFieldValue(nginx, "m", messages);
		Function<String, String> unexpectedExec = cmd -> fail("nginx should not run with a missing prefix");
		ReflectUtil.setFieldValue(nginx, "exec", unexpectedExec);
		service.nginxTestService = nginx;
		service.nginxDocService = new NginxDocService();

		AiException error = assertThrows(AiException.class, () -> service.fix(payload, false));
		assertAll(() -> assertEquals(AiException.Code.NGINX_NOT_SET, error.code()),
				() -> assertTrue(client.calls.isEmpty()), () -> assertFalse(Files.exists(prefix)));
	}

	@Test void nullDirStillTested() throws Exception {
		assertTrue(service.fix(payload, false).passed());
		assertEquals(List.of("nginx"), executables);
		assertEquals(List.of(""), directories);
	}

	@org.junit.jupiter.api.AfterEach void resetPathGuard() { com.cym.utils.NginxPathGuard.resetDefaults(); }

	@Test void forwardsNormalizedPaths() throws Exception {
		Path exePath = Files.createFile(tmp.resolve("nginx"));
		exePath.toFile().setExecutable(true);
		String exe = exePath.toString().replace('\\', '/');
		String dir = tmp.toString().replace('\\', '/');
		settings.set("nginxExe", exe.replace('/', '\\'));
		settings.set("nginxDir", dir.replace('/', '\\'));
		assertTrue(service.fix(payload, false).passed());
		assertEquals(List.of(exe), executables);
		assertEquals(List.of(dir), directories);
	}
}
