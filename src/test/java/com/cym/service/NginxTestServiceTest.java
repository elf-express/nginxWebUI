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

import cn.hutool.core.util.ReflectUtil;

class NginxTestServiceTest {
	@TempDir
	Path home;
	NginxTestService service;
	String homeStr;
	final List<String> commands = new ArrayList<>();

	@BeforeEach
	void setUp() {
		homeStr = home.toString().replace('\\', '/') + "/";
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = homeStr;
		service = new NginxTestService();
		ReflectUtil.setFieldValue(service, "confService", new ConfService());
		ReflectUtil.setFieldValue(service, "homeConfig", homeConfig);
	}

	private void reply(String output) {
		service.exec = cmd -> {
			commands.add(cmd);
			return output;
		};
	}

	@Test
	void passesWhenNginxSaysSuccessful() {
		reply("nginx: the configuration file x syntax is ok\nnginx: configuration file x test is successful\n");
		NginxTestResult r = service.test("nginx", "/etc/nginx", new ConfPayload("http {}", List.of(), List.of()));
		assertTrue(r.passed());
		assertEquals("nginx -t -c " + homeStr + "temp/nginx.conf -p /etc/nginx", r.cmd());
		assertEquals(List.of(r.cmd()), commands);
	}

	@Test
	void failsOtherwiseAndKeepsRawOutput() {
		reply("nginx: [emerg] unknown directive \"gzp\" in " + homeStr + "temp/nginx.conf:2\n");
		NginxTestResult r = service.test("nginx", "", new ConfPayload("http {}", List.of(), List.of()));
		assertFalse(r.passed());
		assertEquals("nginx -t -c " + homeStr + "temp/nginx.conf", r.cmd());
		assertTrue(r.output().contains("unknown directive"));
	}

	@Test
	void writesMainAndSubFilesToTemp() throws Exception {
		reply("test is successful");
		service.test("nginx", "", new ConfPayload("http { include conf.d/a.conf; }", List.of("server { listen 80; }"), List.of("a.conf")));
		assertEquals("http { include conf.d/a.conf; }", Files.readString(home.resolve("temp/nginx.conf")));
		assertEquals("server { listen 80; }", Files.readString(home.resolve("temp/conf.d/a.conf")));
	}

	@Test
	void execFailureBecomesAFailedResult() {
		service.exec = cmd -> {
			throw new IllegalStateException("Cannot run program nginx");
		};
		NginxTestResult r = service.test("nginx", "", new ConfPayload("", List.of(), List.of()));
		assertFalse(r.passed());
		assertEquals("Cannot run program nginx", r.output());
	}
}
