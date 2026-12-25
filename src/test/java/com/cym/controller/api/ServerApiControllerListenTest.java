package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

class ServerApiControllerListenTest {
	private InMemorySqlHelper sql;
	private ServerApiController controller;
	private MessageUtils m;

	@BeforeEach
	void setUp() {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		ServerService servers = new ServerService();
		ReflectUtil.setFieldValue(servers, "sqlHelper", sql);
		controller = new ServerApiController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "serverService", servers);
	}

	@Test
	void rejectsInvalidListenInRequest() {
		Server server = new Server();
		server.setListen("abc");
		assertInvalid(controller.insertOrUpdate(server));
		assertEquals(0L, sql.findAllCount(Server.class));
	}

	@Test
	void rejectsListenOverPortCapInRequest() {
		for (String value : new String[] { "1-4097", "4097-1", "1-2000,3000-5096", "127.0.0.1:1-4097" }) {
			Server server = new Server();
			server.setListen(value);
			JsonResult<?> result = controller.insertOrUpdate(server);
			assertFalse(result.isSuccess(), value);
			assertEquals(m.get("serverStr.listenTooMany"), result.getMsg(), value);
			assertEquals(0L, sql.findAllCount(Server.class), value);
		}
		Server ok = new Server();
		ok.setListen("1-4096");
		assertTrue(controller.insertOrUpdate(ok).isSuccess());
		assertEquals(1L, sql.findAllCount(Server.class));
	}

	@Test
	void partialUpdateKeepsLegacyOverCapListen() {
		String id = insert("1-65535", 0, 0, 0, null);
		Server update = new Server();
		update.setId(id);
		update.setDescr("x");
		assertTrue(controller.insertOrUpdate(update).isSuccess());
		Server saved = sql.findById(id, Server.class);
		assertEquals("1-65535", saved.getListen());
		assertEquals("x", saved.getDescr());
	}

	@Test
	void newWithoutListenStillNotFill() {
		JsonResult<?> result = controller.insertOrUpdate(new Server());
		assertFalse(result.isSuccess());
		assertEquals("listen" + m.get("apiStr.notFill"), result.getMsg());
	}

	@Test
	void partialUpdateKeepsLegacyListen() {
		String id = insert("80,", 0, 0, 0, null);
		Server update = new Server();
		update.setId(id);
		update.setDescr("x");
		assertTrue(controller.insertOrUpdate(update).isSuccess());
		Server saved = sql.findById(id, Server.class);
		assertEquals("80,", saved.getListen());
		assertEquals("x", saved.getDescr());
	}

	@Test
	void newWithoutProxyTypeChecksRewriteListenAsHttp() {
		Server server = new Server();
		server.setListen("443");
		server.setSsl(1);
		server.setRewrite(1);
		server.setRewriteListen("abc");

		assertInvalid(controller.insertOrUpdate(server));
		assertEquals(0L, sql.findAllCount(Server.class));

		server.setRewriteListen("80");
		assertTrue(controller.insertOrUpdate(server).isSuccess());
	}

	@Test
	void rewriteListenUsesMergedFlags() {
		String id = insert("443", 0, 1, 1, "80");
		assertInvalid(controller.insertOrUpdate(rewriteRequest(id)));
		assertEquals("80", sql.findById(id, Server.class).getRewriteListen());
		for (String inactive : new String[] { insert("443", 0, 0, 1, "80"), insert("443", 0, 1, 0, "80"),
				insert("443", 1, 1, 1, "80") }) {
			assertTrue(controller.insertOrUpdate(rewriteRequest(inactive)).isSuccess());
		}
		Server activate = rewriteRequest(insert("443", 0, 0, 0, "80"));
		activate.setSsl(1);
		activate.setRewrite(1);
		assertInvalid(controller.insertOrUpdate(activate));
	}

	@Test
	void partialUpdateKeepsLegacyRewriteListen() {
		String id = insert("443", 0, 1, 1, "80:");
		Server update = new Server();
		update.setId(id);
		update.setDescr("x");
		assertTrue(controller.insertOrUpdate(update).isSuccess());
		Server saved = sql.findById(id, Server.class);
		assertEquals("80:", saved.getRewriteListen());
		assertEquals("x", saved.getDescr());
	}

	private void assertInvalid(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("serverStr.listenInvalid"), result.getMsg());
	}

	private Server rewriteRequest(String id) {
		Server request = new Server();
		request.setId(id);
		request.setRewriteListen("abc");
		return request;
	}

	private String insert(String listen, int proxyType, int ssl, int rewrite, String rewriteListen) {
		Server server = new Server();
		server.setListen(listen);
		server.setProxyType(proxyType);
		server.setSsl(ssl);
		server.setRewrite(rewrite);
		server.setRewriteListen(rewriteListen);
		if (proxyType == 1) {
			Upstream upstream = new Upstream();
			upstream.setProxyType(1);
			server.setProxyUpstreamId(sql.insertOrUpdate(upstream));
		}
		return sql.insertOrUpdate(server);
	}
}
