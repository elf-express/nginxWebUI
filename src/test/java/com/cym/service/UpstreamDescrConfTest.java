package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Arrays;
import java.util.List;
import java.util.stream.Collectors;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/**
 * E-586：通過白名單的 descr（可含 ; { }）與節點欄位寫進 nginx.conf 後，描述仍是註解、不會拆出指令，
 * 節點行的格式不變。只釘住現況，不改產生邏輯。
 */
class UpstreamDescrConfTest {
	private InMemorySqlHelper sql;
	private ConfService conf;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		conf = new ConfService();
		ReflectUtil.setFieldValue(conf, "sqlHelper", sql);
		UpstreamService upstreams = new UpstreamService();
		ReflectUtil.setFieldValue(upstreams, "sqlHelper", sql);
		ReflectUtil.setFieldValue(conf, "upstreamService", upstreams);
		ReflectUtil.setFieldValue(conf, "settingService", new SettingService() {
			@Override public String get(String key) { return null; }
		});
		ReflectUtil.setFieldValue(conf, "nginxService", new NginxService() {
			@Override public List<String> getEnabledModulePaths() { return List.of(); }
		});
		ReflectUtil.setFieldValue(conf, "serverService", new ServerService() {
			@Override public List<Server> getListByProxyType(String[] types) { return List.of(); }
			@Override public List<Location> getLocationByServerId(String serverId) { return List.of(); }
		});
		ReflectUtil.setFieldValue(conf, "paramService", new ParamService() {
			@Override public List<Param> getListByTypeId(String id, String type) { return List.of(); }
		});
		TemplateService templates = new TemplateService();
		ReflectUtil.setFieldValue(templates, "sqlHelper", sql);
		ReflectUtil.setFieldValue(conf, "templateService", templates);
		DenyAllowService denyAllow = new DenyAllowService();
		ReflectUtil.setFieldValue(denyAllow, "sqlHelper", sql);
		ReflectUtil.setFieldValue(conf, "denyAllowService", denyAllow);

		Upstream upstream = new Upstream();
		upstream.setName("web-1");
		upstream.setProxyType(0); // InMemorySqlHelper 不套 @InitValue，要明設
		upstream.setSeq(1L);
		upstream.setConfigMode("legacy");
		upstream.setDescr("first; line {\nsecond");
		String upstreamId = sql.insertOrUpdate(upstream);

		UpstreamServer node = new UpstreamServer();
		node.setUpstreamId(upstreamId);
		node.setServer("::1");
		node.setPort(8080);
		node.setStatus("backup");
		node.setParam("slow_start=30s resolve");
		node.setEnable(1);
		sql.insertOrUpdate(node);
	}

	@Test
	void descrStaysACommentAndTheServerLineKeepsItsShape() {
		String text = conf.buildConf(false, false).getConf();
		List<String> lines = Arrays.stream(text.split("\n")).map(String::trim).collect(Collectors.toList());

		// handleConf 會把行尾的 {; 改成 {，所以這行沒有尾分號；其餘行尾的 ; 是 NgxParam 補的
		assertTrue(lines.contains("# first; line {"), text);
		assertTrue(lines.contains("# second;"), text);
		assertTrue(lines.contains("server [::1]:8080 backup slow_start=30s resolve;"), text);
		for (String line : lines) {
			if (line.contains("line")) {
				assertTrue(line.startsWith("#"), "comment split out of its line: " + line);
			}
		}
		String code = lines.stream().filter(line -> !line.startsWith("#")).collect(Collectors.joining("\n"));
		assertEquals(count(code, '{'), count(code, '}'), text);
	}

	private static long count(String text, char c) {
		return text.chars().filter(ch -> ch == c).count();
	}
}
