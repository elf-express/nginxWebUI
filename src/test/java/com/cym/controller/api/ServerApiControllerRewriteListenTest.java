package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Server;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-846：對外 API 套用後台的轉址埠檢查，旗標與 ipv6 用合併後的值。 */
class ServerApiControllerRewriteListenTest {
	private static final String KEY = "serverStr.rewriteListenInvalid";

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
	void rejectsUngeneratableRewriteListen() {
		String id = stored(1, "80", 0);
		for (String value : new String[] { "80,81", "90-80" }) {
			assertRejected(KEY, controller.insertOrUpdate(request(id, value, null)));
			assertEquals("80", find(id).getRewriteListen(), value);
		}
	}

	@Test
	void acceptsAscendingRange() {
		String id = stored(1, "80", 0);
		assertUpdated(id, "80-90", null);
	}

	@Test
	void unixPrefixFollowsStoredIpv6() {
		String on = stored(1, "80", 1);
		assertRejected(KEY, controller.insertOrUpdate(request(on, "unix:80", null)));
		assertEquals("80", find(on).getRewriteListen());
		assertUpdated(stored(1, "80", 0), "unix:80", null);
	}

	@Test
	void descrOnlyUpdateKeepsOldValue() {
		String id = stored(1, "80,81", 0);
		Server update = new Server();
		update.setId(id);
		update.setDescr("x");
		assertSuccess(controller.insertOrUpdate(update));
		assertEquals("80,81", find(id).getRewriteListen());
		assertEquals("x", find(id).getDescr());
	}

	@Test
	void sslOffIsNotChecked() {
		assertUpdated(stored(0, "80", 0), "80,81", null);
	}

	@Test
	void formatErrorComesFirst() {
		String id = stored(1, "80", 0);
		assertRejected("serverStr.listenInvalid", controller.insertOrUpdate(request(id, "abc", null)));
		assertEquals("80", find(id).getRewriteListen());
	}

	@Test
	void requestIpv6OnOverridesStoredOff() {
		String id = stored(1, "80", 0);
		assertRejected(KEY, controller.insertOrUpdate(request(id, "unix:80", 1)));
		assertEquals("80", find(id).getRewriteListen());
		assertEquals(0, find(id).getIpv6());
	}

	@Test
	void requestIpv6OffOverridesStoredOn() {
		String id = stored(1, "80", 1);
		assertUpdated(id, "unix:80", 0);
		assertEquals(0, find(id).getIpv6());
	}

	@Test
	void newServerWithoutIpv6CountsAsOff() {
		Server server = new Server();
		server.setListen("443");
		server.setSsl(1);
		server.setRewrite(1);
		server.setRewriteListen("unix:80");
		assertSuccess(controller.insertOrUpdate(server));
		assertEquals(1L, sql.findAllCount(Server.class));
	}

	private String stored(int ssl, String rewriteListen, int ipv6) {
		Server server = new Server();
		server.setProxyType(0);
		server.setListen("443");
		server.setSsl(ssl);
		server.setRewrite(1);
		server.setRewriteListen(rewriteListen);
		server.setIpv6(ipv6);
		return sql.insertOrUpdate(server);
	}

	private static Server request(String id, String rewriteListen, Integer ipv6) {
		Server request = new Server();
		request.setId(id);
		request.setRewriteListen(rewriteListen);
		request.setIpv6(ipv6);
		return request;
	}

	private Server find(String id) {
		return sql.findById(id, Server.class);
	}

	private void assertUpdated(String id, String rewriteListen, Integer ipv6) {
		assertSuccess(controller.insertOrUpdate(request(id, rewriteListen, ipv6)));
		assertEquals(rewriteListen, find(id).getRewriteListen());
	}

	private static void assertSuccess(JsonResult<?> result) {
		assertTrue(result.isSuccess(), result.getMsg());
	}

	private void assertRejected(String key, JsonResult<?> result) {
		assertFalse(result.isSuccess(), key);
		assertEquals(m.get(key), result.getMsg());
	}
}
