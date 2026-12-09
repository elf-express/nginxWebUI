package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.ext.ConfExt;
import com.cym.ext.ConfFile;
import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** E-527：TCP/UDP server 找不到負載均衡時整個略過，不產生沒有 proxy_pass 的 stream server。 */
class StreamServerMissingUpstreamConfTest {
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

	@Test
	void serverPointingAtDeletedUpstreamIsSkippedWithAComment() {
		server(1, "2222", "deleted-upstream-id");

		String output = conf.buildConf(false, false).getConf();

		assertFalse(output.contains("listen 2222;"), output);
		assertFalse(output.contains("stream {"), output);
		assertTrue(output.contains("# nginxWebUI: skipped TCP server listen 2222"), output);
	}

	@Test
	void serverWithEmptyUpstreamIdIsSkipped() {
		server(2, "5353", "");
		server(1, "2223", null);

		String output = conf.buildConf(false, false).getConf();

		assertFalse(output.contains("listen 5353;"), output);
		assertFalse(output.contains("listen 2223;"), output);
		assertTrue(output.contains("# nginxWebUI: skipped UDP server listen 5353"), output);
		assertTrue(output.contains("# nginxWebUI: skipped TCP server listen 2223"), output);
	}

	@Test
	void serverPointingAtHttpUpstreamIsSkipped() {
		server(1, "2222", upstream("web", 0));

		String output = conf.buildConf(false, false).getConf();

		assertFalse(output.contains("listen 2222;"), output);
		assertFalse(output.contains("proxy_pass web"), output);
	}

	@Test
	void validServerKeepsProxyPassAndBrokenNeighbourDoesNotAffectIt() {
		server(1, "2222", upstream("ssh", 1));
		server(1, "3333", "deleted-upstream-id");

		String output = conf.buildConf(false, false).getConf();

		assertTrue(output.contains("listen 2222;"), output);
		assertTrue(output.contains("proxy_pass ssh;"), output);
		assertFalse(output.contains("listen 3333;"), output);
		assertTrue(output.contains("skipped TCP server listen 3333"), output);
		assertEquals(1, countOf(output, "proxy_pass "), output);
		assertEquals(1, countOf(output, "listen "), output);
	}

	@Test
	void decomposedBuildWritesNoFileForTheSkippedServer() {
		server(1, "2222", upstream("ssh", 1));
		server(1, "3333", "deleted-upstream-id");

		ConfExt ext = conf.buildConf(true, false);

		List<String> names = ext.getFileList().stream().map(ConfFile::getName).toList();
		assertTrue(names.contains("tcp.2222.conf"), names.toString());
		assertFalse(names.contains("tcp.3333.conf"), names.toString());
		assertFalse(ext.getConf().contains("tcp.3333.conf"), ext.getConf());
		assertTrue(ext.getConf().contains("skipped TCP server listen 3333"), ext.getConf());
	}

	private static int countOf(String text, String needle) {
		// 註解那一行也含 "listen "，只算真正的指令
		int count = 0;
		for (String line : text.split("\n")) {
			if (!line.trim().startsWith("#") && line.contains(needle)) {
				count++;
			}
		}
		return count;
	}

	private String upstream(String name, int proxyType) {
		Upstream upstream = new Upstream();
		upstream.setName(name);
		upstream.setProxyType(proxyType);
		upstream.setTactics("");
		return sql.insertOrUpdate(upstream);
	}

	private void server(int proxyType, String listen, String upstreamId) {
		Server server = new Server();
		server.setProxyType(proxyType);
		server.setListen(listen);
		server.setProxyUpstreamId(upstreamId);
		server.setEnable(true);
		server.setIpv6(0);
		server.setSsl(0);
		server.setDef(0);
		server.setProxyProtocol(0);
		sql.insertOrUpdate(server);
		servers.add(server);
	}
}
