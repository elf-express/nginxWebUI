package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

class ServerControllerListenTest {
	private InMemorySqlHelper sql;
	private ServerController controller;
	private MessageUtils m;
	private int httpSaves;
	private int tcpSaves;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		httpSaves = 0;
		tcpSaves = 0;
		controller = new ServerController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ServerService servers = new ServerService() {
			@Override public void addOver(Server server, String serverParamJson, List<Location> locations) { httpSaves++; }
			@Override public void addOverTcp(Server server, String serverParamJson) { tcpSaves++; }
		};
		ReflectUtil.setFieldValue(servers, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "serverService", servers);
	}

	@Test
	void rejectsInvalidListen() {
		for (String value : new String[] { "abc", "0", "65536", "80 ", "80,", "+80", "127.0.0.1", "" }) {
			assertInvalid(save(value, 0, 0, 0, null));
		}
		assertEquals(0, httpSaves);
	}

	@Test
	void acceptsValidListen() {
		for (String value : new String[] { "80", "80-90", "90-80", "80,81", "[::1]:8443" }) {
			assertTrue(save(value, 0, 0, 0, null).isSuccess(), value);
		}
		assertEquals(5, httpSaves);
	}

	@Test
	void tcpListenChecked() {
		assertInvalid(save("abc", 1, 0, 0, null));
		assertEquals(0, tcpSaves);
	}

	@Test
	void rewriteListenCheckedOnlyWhenEmitted() {
		assertInvalid(save("443", 0, 1, 1, "abc"));
		assertEquals(0, httpSaves);
		assertTrue(save("443", 0, 1, 1, "").isSuccess());
		assertTrue(save("443", 0, 0, 1, "abc").isSuccess());
		assertTrue(save("443", 0, 1, 0, "abc").isSuccess());
		assertTrue(save("443", 1, 1, 1, "abc").isSuccess());
		assertTrue(save("443", 0, 1, null, "abc").isSuccess());
	}

	@Test
	void rejectsListenOverPortCap() {
		assertTrue(save("1-4096", 0, 0, 0, null).isSuccess());
		for (String value : new String[] { "1-4097", "4097-1", "1-2000,3000-5096", "127.0.0.1:1-4097" }) {
			JsonResult<?> result = save(value, 0, 0, 0, null);
			assertFalse(result.isSuccess(), value);
			assertEquals(m.get("serverStr.listenTooMany"), result.getMsg(), value);
		}
		assertEquals(1, httpSaves);
		JsonResult<?> tcp = save("1-4097", 1, 0, 0, null);
		assertFalse(tcp.isSuccess());
		assertEquals(m.get("serverStr.listenTooMany"), tcp.getMsg());
		assertEquals(0, tcpSaves);
		assertInvalid(save("abc", 0, 0, 0, null));
	}

	@Test
	void portCapCheckedBeforeFieldRules() {
		JsonResult<?> result = save("a b:1-4097", 0, 0, 0, null);
		assertFalse(result.isSuccess());
		assertEquals(m.get("serverStr.listenTooMany"), result.getMsg());
		assertEquals(0, httpSaves);
	}

	private void assertInvalid(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("serverStr.listenInvalid"), result.getMsg());
	}

	private JsonResult<?> save(String listen, int proxyType, int ssl, Integer rewrite, String rewriteListen) {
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
		return controller.addOver(JSONUtil.toJsonStr(server), "[]", "[]");
	}
}
