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
	void passesWhenNginxSaysSuccessful() throws Exception {
		Files.createDirectories(home.resolve("prefix"));
		reply("nginx: the configuration file x syntax is ok\nnginx: configuration file x test is successful\n");
		NginxTestResult r = service.test("nginx", homeStr + "prefix", new ConfPayload("http {}", List.of(), List.of()));
		assertTrue(r.passed());
		assertEquals("nginx -t -c " + homeStr + "temp/nginx.conf -p " + homeStr + "prefix", r.cmd());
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

	/** E-537：temp 每次重建；建 logs/，帶 -p temp/ 時 nginx 才開得了預設的 logs/error.log */
	@Test
	void createsLogsDirInTempForPrefixRelativeErrorLog() throws Exception {
		reply("test is successful");
		Files.createDirectories(home.resolve("temp/logs"));
		Files.writeString(home.resolve("temp/logs/stale.log"), "old");
		service.test("nginx", homeStr + "temp/", new ConfPayload("http {}", List.of(), List.of()));
		assertTrue(Files.isDirectory(home.resolve("temp/logs")));
		assertFalse(Files.exists(home.resolve("temp/logs/stale.log")), "temp 仍要整個重建");
	}

	/** E-883：設定沒有 nginxExe 列時指令與存空字串相同 */
	@Test
	void nullExeCommandEqualsEmpty() {
		String file = homeStr + "temp/nginx.conf";
		assertEquals(NginxTestService.checkedTestCommand("", "", file), NginxTestService.checkedTestCommand(null, "", file));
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
