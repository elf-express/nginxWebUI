package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.IOException;
import java.net.ServerSocket;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Server;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.TelnetUtils;

import cn.hutool.core.util.ReflectUtil;

/** 測試埠依 listen 的主機段探測，回報時照 listen 原本的寫法。P 是本機開著的埠，Q 是沒人用的埠。 */
class ServerControllerTestPortTest {
	private InMemorySqlHelper sql;
	private ServerController controller;
	private MessageUtils m;
	private ServerSocket open;
	private int p;
	private int q;

	@BeforeEach
	void setUp() throws IOException {
		sql = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		controller = new ServerController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);

		open = new ServerSocket(0);
		p = open.getLocalPort();
		try (ServerSocket closed = new ServerSocket(0)) {
			q = closed.getLocalPort();
		}
	}

	@AfterEach
	void tearDown() throws IOException {
		open.close();
	}

	private void add(String listen) {
		Server server = new Server();
		server.setEnable(true);
		server.setProxyType(0);
		server.setListen(listen);
		sql.insert(server);
	}

	private void assertUsed(String listen) {
		add(listen);
		JsonResult result = controller.testPort();
		assertFalse(result.isSuccess(), listen);
		assertEquals(m.get("serverStr.portUserdList") + ": " + listen, result.getMsg());
	}

	/** E-666：「*」不能解析成位址，改測本機的 127.0.0.1 */
	@Test
	void wildcardHostListenUsesLoopbackAndReportsOriginal() {
		assertUsed("*:" + p);
	}

	@Test
	void wildcardHostWithFreePortIsNotReported() {
		add("*:" + q);
		assertTrue(controller.testPort().isSuccess());
	}

	@Test
	void portWithoutHostIsReported() {
		assertUsed(String.valueOf(p));
	}

	@Test
	void ipv4HostIsReported() {
		assertUsed("127.0.0.1:" + p);
	}

	@Test
	void ipv6HostIsReported() {
		assumeTrue(TelnetUtils.isRunning("::1", p), "這個環境沒有 IPv6 loopback");
		assertUsed("[::1]:" + p);
	}
}
