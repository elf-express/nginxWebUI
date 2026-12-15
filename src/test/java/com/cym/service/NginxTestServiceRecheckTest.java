package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;

class NginxTestServiceRecheckTest {
	@TempDir Path home;
	final NginxTestService service = new NginxTestService();
	final MessageUtils messages = TestMessages.load();
	final List<String> commands = new ArrayList<>();
	final ConfPayload payload = new ConfPayload("events {}", List.of(), List.of());
	String tempConf;

	@BeforeEach void setUp() {
		service.confService = new ConfService();
		service.homeConfig = new HomeConfig();
		service.homeConfig.home = home.toString().replace('\\', '/') + "/";
		tempConf = service.homeConfig.home + "temp/nginx.conf";
		messages.setSettingService(new SettingService() {
			@Override public String get(String key) { return "en_US"; }
		});
		service.m = messages;
		service.exec = cmd -> { commands.add(cmd); return "test is successful"; };
	}

	void assertRejected(String exe, String dir) throws Exception {
		assertEquals(new NginxTestResult(false, "", messages.get("confStr.nginxPathInvalid"), false),
				service.test(exe, dir, payload));
		assertTrue(commands.isEmpty());
		assertEquals("events {}", Files.readString(home.resolve("temp/nginx.conf")));
	}

	@Test void testRejectsBadExe() throws Exception {
		assertRejected("nginx$(id)", "");
	}

	@Test void testRejectsBadDir() throws Exception {
		assertRejected("nginx", Files.createDirectory(home.resolve("a$b")).toString());
	}

	@Test void testEmptyExeWithBadDir() throws Exception {
		assertRejected("", Files.createDirectory(home.resolve("a$b")).toString());
	}

	@Test void testEmptyExeNotExecuted() throws Exception {
		assertEquals(new NginxTestResult(false, " -t -c " + tempConf, "", false), service.test("", "", payload));
		assertTrue(commands.isEmpty());
		assertEquals("events {}", Files.readString(home.resolve("temp/nginx.conf")));
	}

	@Test void testNullDirAccepted() {
		assertTrue(service.test("nginx", null, payload).passed());
		assertEquals(List.of("nginx -t -c " + tempConf), commands);
	}

	@Test void testGoodSameString() throws Exception {
		String prefix = Files.createDirectory(home.resolve("prefix")).toString().replace('\\', '/');
		assertTrue(service.test("nginx", prefix, payload).passed());
		assertEquals(List.of("nginx -t -c " + tempConf + " -p " + prefix), commands);
	}
}
