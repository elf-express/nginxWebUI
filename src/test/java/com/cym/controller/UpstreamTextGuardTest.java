package com.cym.controller;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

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
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/**
 * E-586：upstream 的字串欄位（name、tactics、descr、server、status、param）會原樣寫進 nginx.conf，
 * 後台 addOver／editDescr 與 API insertOrUpdate／insertOrUpdateServer 四個入口都要先正規化再以白名單檢查。
 */
class UpstreamTextGuardTest {
	private static final String INJECTED_PARAM = "down;\nproxy_pass http://evil;#";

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
	void addOverRejectsAParamThatInjectsANewDirective() {
		JsonResult<?> result = admin.addOver(upstreamJson("web", null, 0), "[]", serversJson(server("10.0.0.1", "none", INJECTED_PARAM)));

		assertInvalidField(result, "param");
		assertEquals(0L, sql.findAllCount(Upstream.class));
		assertEquals(0L, sql.findAllCount(UpstreamServer.class));
	}

	@Test
	void addOverRejectsInvalidUpstreamFields() {
		assertInvalidField(admin.addOver(upstreamJson("../x", null, 0), "[]", "[]"), "name");
		assertInvalidField(admin.addOver(upstreamJson("a b", null, 0), "[]", "[]"), "name");
		assertInvalidField(admin.addOver(upstreamJson("a;b", null, 0), "[]", "[]"), "name");
		assertInvalidField(admin.addOver(upstreamJson("\tweb", null, 0), "[]", "[]"), "name");
		assertInvalidField(admin.addOver(upstreamJson("web", "ip_hash;\nserver evil", 0), "[]", "[]"), "tactics");
		assertEquals(0L, sql.findAllCount(Upstream.class));
	}

	@Test
	void addOverRejectsInvalidNodeFields() {
		assertInvalidField(admin.addOver(upstreamJson("web", null, 0), "[]", serversJson(server("10.0.0.1", "down; x", null))), "status");
		assertInvalidField(admin.addOver(upstreamJson("web", null, 0), "[]", serversJson(server("1.1.1.1;", "none", null))), "server");
		assertEquals(0L, sql.findAllCount(Upstream.class));
		assertEquals(0L, sql.findAllCount(UpstreamServer.class));
	}

	@Test
	void addOverRejectsInvalidTacticsEvenForTcpUpstreams() {
		// UpstreamService.addOver 會把 TCP/UDP 的 tactics 清成空字串，驗證必須排在它之前
		JsonResult<?> result = admin.addOver(upstreamJson("web", "x;y", 1), "[]", "[]");

		assertInvalidField(result, "tactics");
		assertEquals(0L, sql.findAllCount(Upstream.class));
	}

	@Test
	void addOverAcceptsValidValues() {
		JsonResult<?> result = admin.addOver(upstreamJson("web-1", "ip_hash", 0), "[]",
				serversJson(server("::1", "backup", "slow_start=30s resolve")));

		assertTrue(result.isSuccess(), result.getMsg());
		Upstream saved = sql.findAll(Upstream.class).get(0);
		assertEquals("web-1", saved.getName());
		JsonResult<?> descr = admin.editDescr(saved.getId(), "first; line {\nsecond");
		assertTrue(descr.isSuccess(), descr.getMsg());
		assertEquals("first; line {\nsecond", sql.findById(saved.getId(), Upstream.class).getDescr());
		UpstreamServer node = sql.findAll(UpstreamServer.class).get(0);
		assertEquals("slow_start=30s resolve", node.getParam());
		assertEquals("backup", node.getStatus());
	}

	@Test
	void addOverAcceptsAChineseName() {
		JsonResult<?> result = admin.addOver(upstreamJson("後端一", null, 0), "[]", "[]");

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals("後端一", sql.findAll(Upstream.class).get(0).getName());
	}

	@Test
	void addOverStoresNormalizedNodeValues() {
		JsonResult<?> result = admin.addOver(upstreamJson("web", null, 0), "[]", serversJson(server("10.0.0.1", "", "   ")));

		assertTrue(result.isSuccess(), result.getMsg());
		UpstreamServer node = sql.findAll(UpstreamServer.class).get(0);
		assertEquals("", node.getParam());
		assertEquals("none", node.getStatus());
	}

	@Test
	void addOverRejectsAnInvalidDescrInTheUpstreamJson() {
		JSONObject upstream = JSONUtil.parseObj(upstreamJson("web", null, 0));
		upstream.set("descr", "a\rb");

		assertInvalidField(admin.addOver(upstream.toString(), "[]", "[]"), "descr");
		assertEquals(0L, sql.findAllCount(Upstream.class));
	}

	// ---- 後台 editDescr ----

	@Test
	void editDescrRejectsControlCharactersAndKeepsTheOldValue() {
		String id = existingUpstream("web", "orig");

		JsonResult<?> result = admin.editDescr(id, "a\rb");

		assertInvalidField(result, "descr");
		assertEquals("orig", sql.findById(id, Upstream.class).getDescr());
	}

	@Test
	void editDescrStoresCrlfAsLf() {
		String id = existingUpstream("web", "orig");

		JsonResult<?> result = admin.editDescr(id, "a\r\nb");

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals("a\nb", sql.findById(id, Upstream.class).getDescr());
	}

	// ---- API insertOrUpdate ----

	@Test
	void apiRejectsANameWithASpace() {
		JsonResult<?> result = api.insertOrUpdate(apiUpstream(null, "a b"));

		assertInvalidField(result, "name");
		assertEquals(0L, sql.findAllCount(Upstream.class));
	}

	@Test
	void apiStoresTheNameWithoutSurroundingSpaces() {
		JsonResult<?> result = api.insertOrUpdate(apiUpstream(null, " web_1 "));

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals("web_1", sql.findAll(Upstream.class).get(0).getName());
		JsonResult<?> duplicate = api.insertOrUpdate(apiUpstream(null, "web_1"));
		assertFalse(duplicate.isSuccess());
		assertEquals(m.get("upstreamStr.sameName"), duplicate.getMsg());
	}

	@Test
	void apiPartialUpdateWithOnlyIdAndNameKeepsTheOtherFields() {
		String id = existingUpstream("web", "orig");

		JsonResult<?> result = api.insertOrUpdate(apiUpstream(id, "web-2"));

		assertTrue(result.isSuccess(), result.getMsg());
		Upstream saved = sql.findById(id, Upstream.class);
		assertEquals("web-2", saved.getName());
		assertEquals("ip_hash", saved.getTactics());
		assertEquals("orig", saved.getDescr());
	}

	@Test
	void apiRejectsUnknownTactics() {
		Upstream upstream = apiUpstream(null, "web");
		upstream.setTactics("hash");

		assertInvalidField(api.insertOrUpdate(upstream), "tactics");
		assertEquals(0L, sql.findAllCount(Upstream.class));
	}

	@Test
	void apiRejectsAnInvalidDescrAndKeepsTheOldValue() {
		String id = existingUpstream("web", "orig");
		Upstream upstream = apiUpstream(id, "web");
		upstream.setDescr("a\u0000b");

		assertInvalidField(api.insertOrUpdate(upstream), "descr");
		assertEquals("orig", sql.findById(id, Upstream.class).getDescr());
	}

	// ---- API insertOrUpdateServer ----

	@Test
	void apiServerRejectsInvalidTextFields() {
		String id = existingUpstream("web", null);

		assertInvalidField(api.insertOrUpdateServer(apiNode(id, "10.0.0.1", null, "x;y")), "param");
		assertInvalidField(api.insertOrUpdateServer(apiNode(id, "10.0.0.1", "up", null)), "status");
		assertInvalidField(api.insertOrUpdateServer(apiNode(id, "a;b", null, null)), "server");
		assertEquals(0L, sql.findAllCount(UpstreamServer.class));
	}

	@Test
	void apiServerStoresNormalizedValues() {
		String id = existingUpstream("web", null);

		JsonResult<?> result = api.insertOrUpdateServer(apiNode(id, "10.0.0.1", "", " weight=5   resolve "));

		assertTrue(result.isSuccess(), result.getMsg());
		UpstreamServer node = sql.findAll(UpstreamServer.class).get(0);
		assertEquals("weight=5 resolve", node.getParam());
		assertEquals("none", node.getStatus());
	}

	// ---- helpers ----

	private void assertInvalidField(JsonResult<?> result, String field) {
		assertFalse(result.isSuccess(), "expected failure for " + field);
		assertEquals(m.get("upstreamStr.invalidServerField") + " " + field, result.getMsg());
	}

	private String existingUpstream(String name, String descr) {
		Upstream upstream = new Upstream();
		upstream.setName(name);
		upstream.setDescr(descr);
		upstream.setTactics("ip_hash");
		upstream.setProxyType(0);
		upstream.setConfigMode("legacy");
		return sql.insertOrUpdate(upstream);
	}

	private static Upstream apiUpstream(String id, String name) {
		Upstream upstream = new Upstream();
		upstream.setId(id);
		upstream.setName(name);
		return upstream;
	}

	private static UpstreamServer apiNode(String upstreamId, String host, String status, String param) {
		UpstreamServer node = new UpstreamServer();
		node.setUpstreamId(upstreamId);
		node.setServer(host);
		node.setPort(8080);
		node.setStatus(status);
		node.setParam(param);
		return node;
	}

	private static String upstreamJson(String name, String tactics, int proxyType) {
		JSONObject upstream = new JSONObject();
		upstream.set("name", name);
		upstream.set("tactics", tactics);
		upstream.set("proxyType", proxyType);
		return upstream.toString();
	}

	private static JSONObject server(String host, String status, String param) {
		JSONObject node = new JSONObject();
		node.set("server", host);
		node.set("port", 8080);
		node.set("status", status);
		node.set("param", param);
		return node;
	}

	private static String serversJson(JSONObject... nodes) {
		JSONArray array = JSONUtil.createArray();
		for (JSONObject node : nodes) {
			array.add(node);
		}
		return array.toString();
	}
}
