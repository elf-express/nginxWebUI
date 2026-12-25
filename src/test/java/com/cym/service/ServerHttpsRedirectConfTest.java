package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.ext.ConfExt;
import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

class ServerHttpsRedirectConfTest {
	private InMemorySqlHelper sql;
	private ConfService conf;
	private final List<Server> servers = new ArrayList<>();

	@BeforeEach
	void setUp() {
		servers.clear();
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
			@Override public List<Server> getListByProxyType(String[] types) {
				return servers.stream().filter(s -> List.of(types).contains(String.valueOf(s.getProxyType()))).toList();
			}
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
	}

	private Server redirect(String listen, String rewriteListen, int ipv6) {
		Server s = new Server();
		s.setId("s" + servers.size());
		s.setProxyType(0);
		s.setListen(listen);
		s.setEnable(true);
		s.setSsl(1);
		s.setRewrite(1);
		s.setRewriteListen(rewriteListen);
		s.setIpv6(ipv6);
		s.setHttp2(0);
		s.setDef(0);
		s.setProxyProtocol(0);
		sql.insertOrUpdate(s);
		servers.add(s);
		return s;
	}

	private String build() {
		ConfExt result = conf.buildConf(false, false);
		assertNotNull(result);
		return result.getConf();
	}

	@Test
	void bracketedIpv6ListenRedirectsToItsPort() {
		redirect("[::1]:8443", "80", 0);
		String output = build();
		assertTrue(output.contains("return 301 https://$host:8443$request_uri;"), output);
	}

	@Test
	void rangeCommaAndHostRedirectToFirstPort() {
		for (String listen : List.of("443-445", "443,8443", "127.0.0.1:443")) {
			servers.clear();
			redirect(listen, "80", 0);
			String output = build();
			assertTrue(output.contains("https://$host:443$request_uri"), listen + "\n" + output);
			assertFalse(output.contains("443-445$request_uri"), listen + "\n" + output);
		}
	}

	@Test
	void reverseRangeRedirectsToFirstExpandedPort() {
		redirect("445-443", "80", 0);
		String output = build();
		assertTrue(output.contains("https://$host:445$request_uri"), output);
	}

	@Test
	void ipv6RewriteLineUsesLastColonTail() {
		redirect("443", "[::1]:80", 1);
		String output = build();
		assertEquals(1, output.lines().filter(line -> line.trim().equals("listen [::]:80;")).count(), output);
		assertFalse(output.contains("listen [::]:;"), output);
		assertTrue(output.contains("listen [::1]:80;"), output);

		servers.clear();
		redirect("443", "80", 1);
		assertTrue(build().contains("listen [::]:80;"));
	}

	@Test
	void ipv6RewriteLineWithEmptyTailIsSkipped() {
		Server s = redirect("443", "80:", 1);
		String output = build();
		assertTrue(output.contains(ConfService.skippedServerComment(s)), output);
		assertFalse(output.contains("listen 443"), output);
		assertFalse(conf.listenValid(s));

		s.setIpv6(0);
		output = build();
		assertTrue(output.contains(ConfService.skippedServerComment(s)), output);
		assertFalse(conf.listenValid(s));
	}
}
