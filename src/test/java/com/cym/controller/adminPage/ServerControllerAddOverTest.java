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

/** E-527：TCP/UDP 反向代理存檔時必須指向存在且類型為 TCP/UDP 的負載均衡。 */
class ServerControllerAddOverTest {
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
	void tcpWithoutUpstreamIsRejectedAndNothingIsSaved() {
		JsonResult result = controller.addOver(serverJson(1, ""), "[]", "[]");

		assertRejected(result);
	}

	@Test
	void udpWithoutUpstreamIsRejectedToo() {
		assertRejected(controller.addOver(serverJson(2, null), "[]", "[]"));
	}

	@Test
	void tcpPointingAtMissingUpstreamIsRejected() {
		assertRejected(controller.addOver(serverJson(1, "no-such-id"), "[]", "[]"));
	}

	@Test
	void tcpPointingAtHttpUpstreamIsRejected() {
		String httpUpstream = upstream("web", 0);

		assertRejected(controller.addOver(serverJson(1, httpUpstream), "[]", "[]"));
	}

	@Test
	void tcpPointingAtStreamUpstreamIsSaved() {
		String streamUpstream = upstream("ssh", 1);

		JsonResult result = controller.addOver(serverJson(1, streamUpstream), "[]", "[]");

		assertTrue(result.isSuccess());
		assertEquals(1, tcpSaves);
	}

	@Test
	void httpServerIsNotAffectedByTheUpstreamCheck() {
		JsonResult result = controller.addOver(serverJson(0, ""), "[]", "[]");

		assertTrue(result.isSuccess());
		assertEquals(1, httpSaves);
	}

	@Test
	void invalidOrMissingProxyTypeIsRejectedEvenWithAStreamUpstream() {
		// E-529：只接受 0、1、2
		String streamUpstream = upstream("ssh", 1);

		for (Integer proxyType : new Integer[] { 3, -1, null }) {
			Server server = new Server();
			server.setProxyType(proxyType);
			server.setProxyUpstreamId(streamUpstream);
			server.setListen("2222");

			JsonResult result = controller.addOver(JSONUtil.toJsonStr(server), "[]", "[]");

			assertFalse(result.isSuccess());
			assertEquals(m.get("serverStr.invalidProxyType"), result.getMsg());
		}
		assertEquals(0, tcpSaves);
		assertEquals(0, httpSaves);
	}

	private void assertRejected(JsonResult result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("serverStr.noTcpUpstream"), result.getMsg());
		assertTrue(result.getMsg().contains("TCP/UDP"), result.getMsg());
		assertEquals(0, tcpSaves);
		assertEquals(0, httpSaves);
		assertEquals(0L, sql.findAllCount(Server.class));
	}

	private String upstream(String name, int proxyType) {
		Upstream upstream = new Upstream();
		upstream.setName(name);
		upstream.setProxyType(proxyType);
		return sql.insertOrUpdate(upstream);
	}

	private static String serverJson(int proxyType, String proxyUpstreamId) {
		Server server = new Server();
		server.setProxyType(proxyType);
		server.setProxyUpstreamId(proxyUpstreamId);
		server.setListen("2222");
		return JSONUtil.toJsonStr(server);
	}
}
