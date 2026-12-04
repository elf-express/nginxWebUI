package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.ext.ConfExt;
import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.model.Template;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** E-483：額外參數結尾分號不得產生 ";;"，server_name 前後空白不得讓拆分檔名多出底線。 */
class ParamSemicolonServerNameConfTest {
	private InMemorySqlHelper sql;
	private ConfService conf;
	private Server server;
	private final List<Server> httpServers = new ArrayList<>();
	private final Map<String, List<Param>> paramsByTypeId = new LinkedHashMap<>();

	@BeforeEach
	void setUp() {
		httpServers.clear();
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
				return httpServers.stream().filter(s -> List.of(types).contains(String.valueOf(s.getProxyType()))).toList();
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

		server = new Server();
		server.setProxyType(0);
		server.setListen("443");
		server.setServerName("vault.8591.cc.cd");
		server.setEnable(true);
		server.setIpv6(0);
		server.setSsl(0);
		server.setDef(0);
		server.setProxyProtocol(0);
		sql.insertOrUpdate(server);
		httpServers.add(server);
	}

	@Test
	void trailingSemicolonsInParamValueProduceExactlyOne() {
		serverParams(
				param("add_header", "Strict-Transport-Security \"max-age=31536000\" always;"),
				param("client_max_body_size", "525M;;"),
				param("proxy_http_version", "1.1 ;"));

		String output = conf.buildConf(false, false).getConf();

		assertTrue(output.contains("add_header Strict-Transport-Security \"max-age=31536000\" always;"), output);
		assertTrue(output.contains("client_max_body_size 525M;"), output);
		assertTrue(output.contains("proxy_http_version 1.1;"), output);
		assertFalse(output.contains(";;"), output);
		assertFalse(output.contains(" ;"), output);
	}

	@Test
	void multiLineValueKeepsInnerSemicolonsAndFixesOnlyTheLastOne() {
		serverParams(param("client_max_body_size",
				"525M;\nproxy_http_version 1.1;\nadd_header Strict-Transport-Security \"max-age=31536000\" always;"));

		String output = conf.buildConf(false, false).getConf();

		assertTrue(output.contains("client_max_body_size 525M;"), output);
		assertTrue(output.contains("proxy_http_version 1.1;"), output);
		assertTrue(output.contains("add_header Strict-Transport-Security \"max-age=31536000\" always;"), output);
		assertFalse(output.contains(";;"), output);
	}

	@Test
	void templateParamValuesAreStrippedToo() {
		Template template = new Template();
		template.setName("e483-template");
		sql.insertOrUpdate(template);
		Param entry = param("proxy_read_timeout", "60s;");
		entry.setTemplateId(template.getId());
		sql.insertOrUpdate(entry);
		Param ref = param("", "");
		ref.setTemplateValue(template.getId());
		serverParams(ref);

		String output = conf.buildConf(false, false).getConf();

		assertTrue(output.contains("proxy_read_timeout 60s;"), output);
		assertFalse(output.contains(";;"), output);
	}

	@Test
	void serverNameWhitespaceIsNormalizedInDirectiveAndSplitFileName() {
		// 直接改既有資料列，模擬修正前已存進資料庫、帶空白的舊資料
		server.setServerName(" vault.8591.cc.cd ");

		ConfExt ext = conf.buildConf(true, false);

		assertTrue(ext.getConf().contains("include conf.d/vault.8591.cc.cd.conf;"), ext.getConf());
		assertFalse(ext.getConf().contains("_vault"), ext.getConf());
		String file = ext.getFileList().stream().filter(f -> f.getName().equals("vault.8591.cc.cd.conf"))
				.map(f -> f.getConf()).findFirst().orElseThrow();
		assertTrue(file.contains("server_name vault.8591.cc.cd;"), file);
	}

	@Test
	void blankServerNameFallsBackToAllAndEmitsNoDirective() {
		server.setServerName("   ");

		ConfExt ext = conf.buildConf(true, false);

		assertTrue(ext.getConf().contains("include conf.d/all.conf;"), ext.getConf());
		assertTrue(ext.getFileList().stream().noneMatch(f -> f.getConf().contains("server_name")));
	}

	@Test
	void savingServerNormalizesServerName() {
		ServerService servers = new ServerService();
		ReflectUtil.setFieldValue(servers, "sqlHelper", new InMemorySqlHelper() {
			@Override public List<String> findIdsByQuery(ConditionWrapper conditions, Class<?> type) { return List.of(); }
		});
		Server draft = new Server();
		draft.setProxyType(0);
		draft.setListen("80");
		draft.setServerName("  a.test \t b.test ");

		servers.addOver(draft, "[]", new ArrayList<>());

		assertEquals("a.test b.test", draft.getServerName());
	}

	private void serverParams(Param... params) {
		paramsByTypeId.put(server.getId() + "|server", List.of(params));
	}

	private static Param param(String name, String value) {
		Param param = new Param();
		param.setName(name);
		param.setValue(value);
		return param;
	}
}
