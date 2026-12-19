package com.cym.controller;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.controller.adminPage.UpstreamController;
import com.cym.controller.api.UpstreamApiController;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/**
 * E-581：負載節點的數值欄位在後台 addOver 與 API insertOrUpdateServer 兩個入口都要被明確拒絕，
 * 不可被 hutool 靜默改值（"80abc" → 80）或存成 null（"abc"）。
 */
class UpstreamNumericGuardTest {
	private InMemorySqlHelper sql;
	private UpstreamApiController api;
	private UpstreamController admin;
	private MessageUtils m;

	@BeforeEach
	void setUp() {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		UpstreamService upstreams = new UpstreamService();
		ReflectUtil.setFieldValue(upstreams, "sqlHelper", sql);
		api = new UpstreamApiController();
		admin = new UpstreamController();
		for (Object controller : new Object[] { api, admin }) {
			ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
			ReflectUtil.setFieldValue(controller, "m", m);
			ReflectUtil.setFieldValue(controller, "upstreamService", upstreams);
		}
	}

	// ---- 後台 addOver ----

	@Test
	void addOverRejectsAPortWithATrailingGarbageSuffix() {
		JsonResult<?> result = admin.addOver(upstreamJson(null, "web"), "[]", serversJson("\"80abc\""));

		assertInvalidField(result, "port");
		assertEquals(0L, sql.findAllCount(UpstreamServer.class));
		assertEquals(0L, sql.findAllCount(Upstream.class));
	}

	@Test
	void addOverRejectsAPortWithNoParsablePrefix() {
		JsonResult<?> result = admin.addOver(upstreamJson(null, "web"), "[]", serversJson("\"abc\""));

		assertInvalidField(result, "port");
		assertEquals(0L, sql.findAllCount(UpstreamServer.class));
		assertEquals(0L, sql.findAllCount(Upstream.class));
	}

	@Test
	void addOverKeepsTheExistingNodesWhenAnEditCarriesAnInvalidPort() {
		String id = existingUpstream("web");
		existingNode(id, 8080);

		JsonResult<?> result = admin.addOver(upstreamJson(id, "web-renamed"), "[]", serversJson("\"80abc\""));

		assertInvalidField(result, "port");
		assertEquals("web", sql.findById(id, Upstream.class).getName());
		List<UpstreamServer> nodes = sql.findAll(UpstreamServer.class);
		assertEquals(1, nodes.size());
		assertEquals(8080, nodes.get(0).getPort());
	}

	@Test
	void addOverAcceptsAValidPortWithEmptyOptionalFields() {
		String servers = "[{\"server\":\"10.0.0.1\",\"port\":\"8080\",\"weight\":\"\",\"maxFails\":\"\",\"maxConns\":\"\",\"failTimeout\":\"\",\"status\":\"none\",\"param\":\"\"}]";

		JsonResult<?> result = admin.addOver(upstreamJson(null, "web"), "[]", servers);

		assertTrue(result.isSuccess(), result.getMsg());
		List<UpstreamServer> nodes = sql.findAll(UpstreamServer.class);
		assertEquals(1, nodes.size());
		assertEquals(8080, nodes.get(0).getPort());
	}

	@Test
	void addOverAcceptsAnEmptyServerList() {
		JsonResult<?> result = admin.addOver(upstreamJson(null, "web"), "[]", "[]");

		assertTrue(result.isSuccess(), result.getMsg());
	}

	// ---- API insertOrUpdateServer（非數字在 Solon 綁定階段就回 400，控制器只查範圍） ----

	@Test
	void apiRejectsAnOutOfRangePort() {
		String id = existingUpstream("web");

		JsonResult<?> result = api.insertOrUpdateServer(node(id, 70000));

		assertInvalidField(result, "port");
		assertEquals(0L, sql.findAllCount(UpstreamServer.class));
	}

	@Test
	void apiAcceptsAValidPort() {
		String id = existingUpstream("web");

		JsonResult<?> result = api.insertOrUpdateServer(node(id, 8080));

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(1L, sql.findAllCount(UpstreamServer.class));
	}

	/** E-612：upstreamId 指向不存在的 upstream 時不可存成孤兒節點。 */
	@Test
	void apiRejectsANodeWhoseUpstreamDoesNotExist() {
		JsonResult<?> result = api.insertOrUpdateServer(node("no-such-upstream", 8080));

		assertInvalidField(result, "upstreamId");
		assertEquals(0L, sql.findAllCount(UpstreamServer.class));
	}

	private void assertInvalidField(JsonResult<?> result, String field) {
		assertFalse(result.isSuccess(), "expected failure");
		assertEquals(m.get("upstreamStr.invalidServerField") + " " + field, result.getMsg());
		assertTrue(result.getMsg().endsWith(" " + field), result.getMsg());
	}

	private String existingUpstream(String name) {
		Upstream upstream = new Upstream();
		upstream.setName(name);
		upstream.setProxyType(0);
		upstream.setConfigMode("legacy");
		return sql.insertOrUpdate(upstream);
	}

	private void existingNode(String upstreamId, int port) {
		sql.insertOrUpdate(node(upstreamId, port));
	}

	private static UpstreamServer node(String upstreamId, Integer port) {
		UpstreamServer server = new UpstreamServer();
		server.setUpstreamId(upstreamId);
		server.setServer("10.0.0.1");
		server.setPort(port);
		return server;
	}

	private static String upstreamJson(String id, String name) {
		Upstream upstream = new Upstream();
		upstream.setId(id);
		upstream.setName(name);
		upstream.setProxyType(0);
		return JSONUtil.toJsonStr(upstream);
	}

	private static String serversJson(String rawPort) {
		return "[{\"server\":\"10.0.0.1\",\"port\":" + rawPort + ",\"status\":\"none\"}]";
	}
}
