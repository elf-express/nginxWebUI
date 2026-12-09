package com.cym.controller;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.controller.adminPage.UpstreamController;
import com.cym.controller.api.UpstreamApiController;
import com.cym.model.Server;
import com.cym.model.Upstream;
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
 * E-529：仍被 TCP/UDP 反向代理引用的 TCP/UDP 負載均衡不可改成 HTTP 類型（API insertOrUpdate、後台 addOver、後台 saveBlock 三個入口），
 * 且負載均衡的 proxyType 只接受 0、1。
 */
class UpstreamTypeGuardTest {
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

	// ---- 1. 被引用時不可改成 HTTP：三個入口 ----

	@Test
	void apiRefusesToTurnAReferencedStreamUpstreamIntoHttp() {
		String id = upstream("ssh", 1, "legacy");
		server(1, "2222", id);
		server(2, "5353", id);

		JsonResult<?> result = api.insertOrUpdate(request(id, "ssh", 0));

		assertInUse(result, "TCP 2222", "UDP 5353");
		assertEquals(1, sql.findById(id, Upstream.class).getProxyType());
	}

	@Test
	void adminAddOverRefusesToTurnAReferencedStreamUpstreamIntoHttp() {
		String id = upstream("ssh", 1, "legacy");
		server(1, "2222", id);

		JsonResult<?> result = admin.addOver(JSONUtil.toJsonStr(request(id, "ssh", 0)), "[]", "[]");

		assertInUse(result, "TCP 2222");
		assertEquals(1, sql.findById(id, Upstream.class).getProxyType());
	}

	@Test
	void adminSaveBlockRefusesToTurnAReferencedStreamUpstreamIntoHttp() {
		String id = upstream("ssh", 1, "block");
		server(2, "5353", id);

		assertInUse(admin.saveBlock(id, "ssh", 0, "server 127.0.0.1:22;", false), "UDP 5353");
		// 區塊編輯沒帶 proxyType 等同 HTTP，一樣要擋
		assertInUse(admin.saveBlock(id, "ssh", null, "server 127.0.0.1:22;", false), "UDP 5353");

		Upstream saved = sql.findById(id, Upstream.class);
		assertEquals(1, saved.getProxyType());
		assertEquals("server 127.0.0.1:1;", saved.getRawContent());
	}

	@Test
	void adminSaveBlockRefusesTheTypeChangeWhenConvertingAReferencedLegacyUpstream() {
		String id = upstream("ssh", 1, "legacy");
		server(1, "2222", id);

		assertInUse(admin.saveBlock(id, "ssh", 0, "server 127.0.0.1:22;", true), "TCP 2222");

		Upstream saved = sql.findById(id, Upstream.class);
		assertEquals(1, saved.getProxyType());
		assertEquals("legacy", saved.getConfigMode());
	}

	// ---- 不帶 proxyType 不擋 ----

	@Test
	void apiUpdateWithoutProxyTypeSucceedsAndKeepsTheType() {
		String id = upstream("ssh", 1, "legacy");
		server(1, "2222", id);
		Upstream update = request(id, "ssh", null);
		update.setDescr("jump hosts");

		JsonResult<?> result = api.insertOrUpdate(update);

		assertTrue(result.isSuccess(), result.getMsg());
		Upstream saved = sql.findById(id, Upstream.class);
		assertEquals(1, saved.getProxyType());
		assertEquals("jump hosts", saved.getDescr());
	}

	// ---- 沒被引用、或類型沒變：照常 ----

	@Test
	void unreferencedStreamUpstreamCanBecomeHttpThroughEveryEntry() {
		String viaApi = upstream("a", 1, "legacy");
		String viaAddOver = upstream("b", 1, "legacy");
		String viaBlock = upstream("c", 1, "block");
		// HTTP server 的 proxyUpstreamId 是表單殘值，不算引用；別的負載均衡被引用也無關
		server(0, "80", viaApi);
		server(1, "2222", upstream("other", 1, "legacy"));

		JsonResult<?> apiResult = api.insertOrUpdate(request(viaApi, "a", 0));
		JsonResult<?> addOverResult = admin.addOver(JSONUtil.toJsonStr(request(viaAddOver, "b", 0)), "[]", "[]");
		JsonResult<?> blockResult = admin.saveBlock(viaBlock, "c", 0, "server 127.0.0.1:80;", false);

		assertTrue(apiResult.isSuccess(), apiResult.getMsg());
		assertTrue(addOverResult.isSuccess(), addOverResult.getMsg());
		assertTrue(blockResult.isSuccess(), blockResult.getMsg());
		for (String id : new String[] { viaApi, viaAddOver, viaBlock }) {
			assertEquals(0, sql.findById(id, Upstream.class).getProxyType());
		}
	}

	@Test
	void referencedStreamUpstreamCanStillBeEditedWhileItStaysStream() {
		String legacy = upstream("ssh", 1, "legacy");
		String block = upstream("dns", 1, "block");
		server(1, "2222", legacy);
		server(2, "5353", block);

		JsonResult<?> apiResult = api.insertOrUpdate(request(legacy, "ssh2", 1));
		JsonResult<?> addOverResult = admin.addOver(JSONUtil.toJsonStr(request(legacy, "ssh3", 1)), "[]", "[]");
		JsonResult<?> blockResult = admin.saveBlock(block, "dns2", 1, "server 127.0.0.1:53;", false);

		assertTrue(apiResult.isSuccess(), apiResult.getMsg());
		assertTrue(addOverResult.isSuccess(), addOverResult.getMsg());
		assertTrue(blockResult.isSuccess(), blockResult.getMsg());
		assertEquals("ssh3", sql.findById(legacy, Upstream.class).getName());
		assertEquals("dns2", sql.findById(block, Upstream.class).getName());
	}

	@Test
	void httpUpstreamCanBecomeStreamAndNewUpstreamsAreUnaffected() {
		String http = upstream("web", 0, "legacy");

		JsonResult<?> switched = api.insertOrUpdate(request(http, "web", 1));
		JsonResult<?> created = api.insertOrUpdate(request(null, "fresh", 0));
		JsonResult<?> createdWithoutType = api.insertOrUpdate(request(null, "fresh2", null));

		assertTrue(switched.isSuccess(), switched.getMsg());
		assertTrue(created.isSuccess(), created.getMsg());
		assertTrue(createdWithoutType.isSuccess(), createdWithoutType.getMsg());
		assertEquals(1, sql.findById(http, Upstream.class).getProxyType());
	}

	// ---- 2. 負載均衡 proxyType 只接受 0、1 ----

	@Test
	void apiRejectsAnInvalidUpstreamProxyType() {
		for (int proxyType : new int[] { 2, 3, -1 }) {
			JsonResult<?> result = api.insertOrUpdate(request(null, "bad" + proxyType, proxyType));

			assertInvalidProxyType(result);
		}
		assertEquals(0L, sql.findAllCount(Upstream.class));

		String id = upstream("ssh", 1, "legacy");
		assertInvalidProxyType(api.insertOrUpdate(request(id, "ssh", 2)));
		assertEquals(1, sql.findById(id, Upstream.class).getProxyType());
	}

	@Test
	void adminAddOverRejectsAnInvalidOrMissingUpstreamProxyType() {
		for (Integer proxyType : new Integer[] { 2, 3, -1, null }) {
			JsonResult<?> result = admin.addOver(JSONUtil.toJsonStr(request(null, "bad", proxyType)), "[]", "[]");

			assertInvalidProxyType(result);
		}
		assertEquals(0L, sql.findAllCount(Upstream.class));
	}

	private void assertInUse(JsonResult<?> result, String... names) {
		assertFalse(result.isSuccess());
		// E-530：改類型用專用訊息，不再沿用刪除的「無法刪除」
		assertTrue(result.getMsg().startsWith(m.get("upstreamStr.inUseTypeChange") + " "), result.getMsg());
		assertFalse(result.getMsg().startsWith(m.get("upstreamStr.inUse") + " "), result.getMsg());
		for (String name : names) {
			assertTrue(result.getMsg().contains(name), result.getMsg());
		}
	}

	private void assertInvalidProxyType(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("upstreamStr.invalidProxyType"), result.getMsg());
	}

	private String upstream(String name, int proxyType, String configMode) {
		Upstream upstream = new Upstream();
		upstream.setName(name);
		upstream.setProxyType(proxyType);
		upstream.setConfigMode(configMode);
		if ("block".equals(configMode)) {
			upstream.setRawContent("server 127.0.0.1:1;");
		}
		return sql.insertOrUpdate(upstream);
	}

	private void server(int proxyType, String listen, String upstreamId) {
		Server server = new Server();
		server.setProxyType(proxyType);
		server.setListen(listen);
		server.setProxyUpstreamId(upstreamId);
		sql.insertOrUpdate(server);
	}

	private static Upstream request(String id, String name, Integer proxyType) {
		Upstream upstream = new Upstream();
		upstream.setId(id);
		upstream.setName(name);
		upstream.setProxyType(proxyType);
		return upstream;
	}
}
