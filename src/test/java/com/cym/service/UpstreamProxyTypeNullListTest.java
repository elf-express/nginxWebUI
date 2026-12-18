package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Arrays;
import java.util.List;
import java.util.stream.Collectors;

import org.junit.jupiter.api.AfterEach;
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
 * E-615: once startup stops backfilling upstream.proxy_type, legacy rows with NULL stay NULL.
 * They must still count as HTTP upstreams (getListByProxyType(0) and the generated http block),
 * exactly as they did when the backfill turned them into 0; the TCP/UDP list is unchanged.
 * Upstream queries run against a real SQLite file.
 */
class UpstreamProxyTypeNullListTest {
	private WafDatabaseFixture db;
	private UpstreamService upstreams;

	@BeforeEach
	void setUp() throws Exception {
		db = WafDatabaseFixture.open();
		db.tableUtils.initTable(Upstream.class);
		db.tableUtils.initTable(UpstreamServer.class);
		db.execute("INSERT INTO upstream(id,name,proxy_type,monitor,config_mode,seq) VALUES"
				+ "('h0','web-zero','0','0','legacy','3'),"
				+ "('hn','web-legacy',NULL,'0','legacy','2'),"
				+ "('t1','tcp-one','1','0','legacy','1')");
		db.execute("INSERT INTO upstream_server(id,upstream_id,server,port,status,monitor_status,enable) VALUES"
				+ "('n0','h0','10.0.0.1','80','none','-1','1'),"
				+ "('nn','hn','10.0.0.2','8080','none','-1','1'),"
				+ "('n1','t1','10.0.0.3','3306','none','-1','1')");
		upstreams = new UpstreamService();
		ReflectUtil.setFieldValue(upstreams, "sqlHelper", db.sqlHelper);
	}

	@AfterEach
	void close() {
		db.close();
	}

	private static List<String> ids(List<Upstream> list) {
		return list.stream().map(Upstream::getId).collect(Collectors.toList());
	}

	@Test
	void httpListIncludesNullProxyTypeAndStreamListDoesNot() {
		assertEquals(List.of("h0", "hn"), ids(upstreams.getListByProxyType(0)));
		assertEquals(List.of("t1"), ids(upstreams.getListByProxyType(1)));
	}

	@Test
	void httpConfStillContainsLegacyNullUpstream() {
		InMemorySqlHelper other = new InMemorySqlHelper();
		ConfService conf = new ConfService();
		ReflectUtil.setFieldValue(conf, "sqlHelper", other);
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
		ReflectUtil.setFieldValue(templates, "sqlHelper", other);
		ReflectUtil.setFieldValue(conf, "templateService", templates);
		DenyAllowService denyAllow = new DenyAllowService();
		ReflectUtil.setFieldValue(denyAllow, "sqlHelper", other);
		ReflectUtil.setFieldValue(conf, "denyAllowService", denyAllow);

		String text = conf.buildConf(false, false).getConf();
		List<String> lines = Arrays.stream(text.split("\n")).map(String::trim).collect(Collectors.toList());

		int http = lines.indexOf("http {");
		int stream = lines.indexOf("stream {");
		assertTrue(http >= 0, text);
		assertTrue(stream > http, text);
		int legacy = lines.indexOf("upstream web-legacy {");
		assertTrue(legacy > http && legacy < stream, text);
		assertTrue(lines.contains("server 10.0.0.2:8080;"), text);
		int zero = lines.indexOf("upstream web-zero {");
		assertTrue(zero > http && zero < stream, text);
		int tcp = lines.indexOf("upstream tcp-one {");
		assertTrue(tcp > stream, text);
	}
}
