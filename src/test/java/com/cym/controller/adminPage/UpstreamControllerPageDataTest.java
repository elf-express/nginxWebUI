package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.model.Setting;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.service.AdminService;
import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.sqlhelper.bean.Page;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** E-561：upstream pageData（結構化 server、不回 HTML、保留 null 欄位、監控旗標）。 */
class UpstreamControllerPageDataTest {
	private InMemorySqlHelper sql;
	private UpstreamController controller;
	private SettingService settings;
	private final List<Upstream> stored = new ArrayList<>();
	private final List<UpstreamServer> servers = new ArrayList<>();
	private Integer seenLimit;
	private String seenKeywords;

	@BeforeEach
	@SuppressWarnings({ "unchecked", "rawtypes" })
	void setUp() {
		Admin admin = new Admin();
		admin.setType(0);
		ContextHolder.currentSet(new FakeContext("/adminPage/upstream/pageData").session("limit", "10").session("admin", admin));
		stored.clear();
		servers.clear();
		seenLimit = null;
		seenKeywords = null;
		sql = new InMemorySqlHelper();
		settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		MessageUtils m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		UpstreamService upstreams = new UpstreamService() {
			@Override
			public Page search(Page page, String word) {
				seenLimit = page.getLimit();
				seenKeywords = word;
				page.setRecords(new ArrayList<>(stored));
				page.setCount((long) stored.size());
				return page;
			}

			@Override
			public List<UpstreamServer> getUpstreamServers(String upstreamId) {
				return new ArrayList<>(servers);
			}
		};
		controller = new UpstreamController();
		AdminService admins = new AdminService();
		ReflectUtil.setFieldValue(admins, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "adminService", admins);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "upstreamService", upstreams);
		ReflectUtil.setFieldValue(controller, "settingService", settings);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	@SuppressWarnings("unchecked")
	private Map<String, Object> obj(String keywords) {
		JsonResult<?> r = controller.pageData(new Page<>(), keywords);
		assertTrue(r.isSuccess());
		return (Map<String, Object>) r.getObj();
	}

	@SuppressWarnings("unchecked")
	private List<Map<String, Object>> records(Map<String, Object> obj) {
		return (List<Map<String, Object>>) obj.get("records");
	}

	private Upstream upstream(String id, String name, String descr) {
		Upstream u = new Upstream();
		u.setId(id);
		u.setName(name);
		u.setDescr(descr);
		u.setProxyType(0);
		u.setMonitor(0);
		stored.add(u);
		return u;
	}

	private UpstreamServer server(String host, Integer port) {
		UpstreamServer s = new UpstreamServer();
		s.setServer(host);
		s.setPort(port);
		s.setStatus("none");
		s.setMonitorStatus(-1);
		servers.add(s);
		return s;
	}

	@Test
	void pageDataPassesKeywordsAndSessionLimit() {
		Map<String, Object> obj = obj("web");

		assertEquals("web", seenKeywords);
		assertEquals(10, seenLimit);
		assertEquals(10, ((Number) obj.get("limit")).intValue());
	}

	@Test
	@SuppressWarnings("unchecked")
	void pageDataReturnsStructuredServersWithoutHtml() {
		upstream("u1", "<b>x</b>", "a\nb");
		UpstreamServer s1 = server("1.2.3.4", 80);
		s1.setWeight(2);
		server("::1", 80);

		Map<String, Object> obj = obj(null);
		Map<String, Object> row = records(obj).get(0);
		List<Map<String, Object>> rowServers = (List<Map<String, Object>>) row.get("servers");

		assertEquals("<b>x</b>", row.get("name"));
		assertEquals("a\nb", row.get("descr"));
		assertEquals("1.2.3.4", rowServers.get(0).get("server"));
		assertEquals(2, ((Number) rowServers.get(0).get("weight")).intValue());
		assertEquals("::1", rowServers.get(1).get("server"));
		String json = JSONUtil.toJsonStr(obj);
		assertFalse(json.contains("serverStr"), json);
		assertFalse(json.contains("<td"), json);
		assertFalse(json.contains("<br>"), json);
		assertEquals(1, ((Number) obj.get("count")).intValue());
	}

	@Test
	void pageDataReportsMonitorFlag() {
		settings.set("upstreamMonitor", "true");
		assertEquals(Boolean.TRUE, obj(null).get("upstreamMonitor"));

		sql.deleteByQuery(new com.cym.sqlhelper.utils.ConditionAndWrapper().eq("key", "upstreamMonitor"), Setting.class);
		assertEquals(Boolean.FALSE, obj(null).get("upstreamMonitor"));
	}

	@Test
	@SuppressWarnings("unchecked")
	void pageDataIncludesMonitorStatus() {
		upstream("u1", "n", null);
		server("1.1.1.1", 80).setMonitorStatus(1);

		List<Map<String, Object>> rowServers = (List<Map<String, Object>>) records(obj(null)).get(0).get("servers");

		assertEquals(1, ((Number) rowServers.get(0).get("monitorStatus")).intValue());
	}

	@Test
	@SuppressWarnings("unchecked")
	void pageDataKeepsNullServerFields() {
		upstream("u1", "n", null);
		UpstreamServer s = new UpstreamServer();
		s.setServer("1.1.1.1");
		s.setPort(80);
		servers.add(s);

		Map<String, Object> row = records(obj(null)).get(0);
		Map<String, Object> rowServer = ((List<Map<String, Object>>) row.get("servers")).get(0);

		assertTrue(row.containsKey("descr"));
		assertNull(row.get("descr"));
		for (String key : List.of("weight", "failTimeout", "maxFails", "maxConns", "param")) {
			assertTrue(rowServer.containsKey(key), key);
			assertNull(rowServer.get(key), key);
		}
	}
}
