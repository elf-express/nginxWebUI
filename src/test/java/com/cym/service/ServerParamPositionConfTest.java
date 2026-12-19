package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.model.Template;
import com.cym.model.Upstream;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** E-629：server 參數的位置。position 為 1 的放在最前面，其餘維持原位。 */
class ServerParamPositionConfTest {
	private InMemorySqlHelper sql;
	private ConfService conf;
	private final List<Server> servers = new ArrayList<>();
	private final Map<String, List<Param>> paramsByTypeId = new LinkedHashMap<>();

	@BeforeEach
	void setUp() {
		servers.clear();
		paramsByTypeId.clear();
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
			@Override public List<Param> getListByTypeId(String id, String type) {
				return paramsByTypeId.getOrDefault(id + "|" + type, List.of());
			}
		});
		TemplateService templates = new TemplateService();
		ReflectUtil.setFieldValue(templates, "sqlHelper", sql);
		ReflectUtil.setFieldValue(conf, "templateService", templates);
		DenyAllowService denyAllow = new DenyAllowService();
		ReflectUtil.setFieldValue(denyAllow, "sqlHelper", sql);
		ReflectUtil.setFieldValue(conf, "denyAllowService", denyAllow);
	}

	private Server server(int type, String listen) {
		Server s = new Server();
		s.setId("s" + servers.size());
		s.setProxyType(type);
		s.setListen(listen);
		s.setProxyUpstreamId(type == 0 ? null : "u1");
		s.setEnable(true);
		s.setIpv6(0);
		s.setSsl(0);
		s.setHttp2(0);
		s.setDef(0);
		s.setProxyProtocol(0);
		sql.insertOrUpdate(s);
		servers.add(s);
		return s;
	}

	private static Param param(String name, String value, Integer position) {
		Param p = new Param();
		p.setName(name);
		p.setValue(value);
		p.setPosition(position);
		return p;
	}

	private void params(Server s, String type, Param... params) {
		paramsByTypeId.put(s.getId() + "|" + type, List.of(params));
	}

	@Test
	void positionZeroOrNullOutputUnchanged() {
		Server s = server(0, "80");
		s.setDescr("d1");
		params(s, "server", param("client_max_body_size", "1m", 0), param("proxy_http_version", "1.1", null));

		String output = conf.buildConf(false, false).getConf();

		assertEquals("""
			http {
			    include conf.d/allowlist_http.conf;
			    server {
			        # d1;
			        listen 80;
			        client_max_body_size 1m;
			        proxy_http_version 1.1;
			    }
			}""", output);
	}

	private static void assertInOrder(String text, String... parts) {
		int from = -1;
		for (String part : parts) {
			int at = text.indexOf(part, from + 1);
			assertTrue(at > from, "expected '" + part + "' after index " + from + " in:\n" + text);
			from = at;
		}
	}

	private static int count(String text, String part) {
		return text.split(java.util.regex.Pattern.quote(part), -1).length - 1;
	}

	private String block(String output, String marker) {
		for (String chunk : output.split("server \\{")) {
			if (chunk.contains(marker)) {
				return chunk;
			}
		}
		return fail("no server block containing " + marker + " in:\n" + output);
	}

	@Test
	void httpPositionOneGoesBeforeServerName() {
		Server s = server(0, "80");
		s.setDescr("d1");
		s.setServerName("a.test");
		params(s, "server", param("set", "$a 1", 1), param("client_max_body_size", "1m", 0));

		String output = conf.buildConf(false, false).getConf();

		assertInOrder(output, "# d1;", "set $a 1;", "server_name a.test;", "listen 80;", "client_max_body_size 1m;");
	}

	@Test
	void twoPositionOneParamsKeepOrder() {
		Server s = server(0, "80");
		s.setServerName("a.test");
		params(s, "server", param("set", "$a 1", 1), param("set", "$b 2", 1));

		String output = conf.buildConf(false, false).getConf();

		assertInOrder(output, "set $a 1;", "set $b 2;", "server_name a.test;");
		assertEquals(1, count(output, "set $a 1;"), output);
		assertEquals(1, count(output, "set $b 2;"), output);
	}

	@Test
	void tcpAndUdpPositionOneGoBeforeListen() {
		Upstream u = new Upstream();
		u.setId("u1");
		u.setName("ssh");
		u.setProxyType(1);
		u.setTactics("");
		sql.insertOrUpdate(u);
		Server tcp = server(1, "2222");
		Server udp = server(2, "5353");
		params(tcp, "server1", param("proxy_timeout", "5s", 1), param("proxy_connect_timeout", "1s", 0));
		params(udp, "server2", param("proxy_timeout", "5s", 1), param("proxy_connect_timeout", "1s", 0));

		String output = conf.buildConf(false, false).getConf();

		String tcpBlock = block(output, "listen 2222;");
		assertInOrder(tcpBlock, "proxy_timeout 5s;", "listen 2222;", "proxy_pass ssh;", "proxy_connect_timeout 1s;");
		String udpBlock = block(output, "listen 5353");
		assertInOrder(udpBlock, "proxy_timeout 5s;", "listen 5353", "proxy_pass ssh;", "proxy_connect_timeout 1s;");
	}

	@Test
	void autoAppliedTemplateParamHonoursPosition() {
		ReflectUtil.setFieldValue(conf, "paramService", realParamService());
		Template template = new Template();
		template.setName("e629-auto");
		template.setDef("server");
		sql.insertOrUpdate(template);
		Param auto = param("set", "$t 1", 1);
		auto.setTemplateId(template.getId());
		sql.insertOrUpdate(auto);
		Server s = server(0, "80");
		s.setServerName("a.test");
		Param own = param("client_max_body_size", "1m", 0);
		own.setServerId(s.getId());
		sql.insertOrUpdate(own);

		String output = conf.buildConf(false, false).getConf();

		assertInOrder(output, "set $t 1;", "server_name a.test;", "listen 80;", "client_max_body_size 1m;");
		assertEquals(1, count(output, "set $t 1;"), output);
	}

	private ParamService realParamService() {
		ParamService real = new ParamService();
		ReflectUtil.setFieldValue(real, "sqlHelper", sql);
		return real;
	}

	@Test
	void unknownPositionStaysAtTail() {
		Server s = server(0, "80");
		s.setServerName("a.test");
		params(s, "server", param("set", "$two 2", 2), param("set", "$neg 3", -1));

		String output = conf.buildConf(false, false).getConf();

		assertInOrder(output, "server_name a.test;", "listen 80;", "set $two 2;");
		assertInOrder(output, "listen 80;", "set $neg 3;");
		assertEquals(1, count(output, "set $two 2;"), output);
		assertEquals(1, count(output, "set $neg 3;"), output);
	}
}
