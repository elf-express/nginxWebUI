package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.IOException;
import java.net.ServerSocket;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Server;
import com.cym.service.SettingService;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.TelnetUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-630：測試埠只測啟用的 HTTP／TCP，逗號逐段測，無法解析的列出。P 是本機開著的埠，Q 是沒人用的埠。 */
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

	private void add(Boolean enable, Integer proxyType, String listen) {
		Server server = new Server();
		server.setEnable(enable);
		server.setProxyType(proxyType);
		server.setListen(listen);
		sql.insert(server);
	}

	private String used() {
		return m.get("serverStr.portUserdList");
	}

	private String unparsable() {
		return m.get("serverStr.portUnparsable");
	}

	@Test
	void usedPortListedOnceAndOnlyForEnabledHttpOrTcp() {
		add(true, 0, String.valueOf(p));
		add(true, 1, String.valueOf(p));
		add(false, 0, String.valueOf(p));
		add(true, 2, String.valueOf(p));

		JsonResult result = controller.testPort();

		assertFalse(result.isSuccess());
		assertEquals(used() + ": " + p, result.getMsg());
	}

	@Test
	void disabledUdpAndNullProxyTypeAreSkipped() {
		add(false, 0, String.valueOf(p));
		add(true, 2, String.valueOf(p));
		add(true, null, String.valueOf(p));
		add(null, 0, String.valueOf(p));

		assertTrue(controller.testPort().isSuccess());
	}

	@Test
	void commaListTestsEachSegment() {
		add(true, 0, p + "," + q);
		assertEquals(used() + ": " + p, controller.testPort().getMsg());

		sql.deleteByQuery(new ConditionAndWrapper(), Server.class);
		add(true, 0, q + "," + p);
		assertEquals(used() + ": " + p, controller.testPort().getMsg());
	}

	@Test
	void rangeWithInvalidEndpointIsUnparsable() {
		add(true, 0, p + "-70000");
		JsonResult result = controller.testPort();
		assertEquals(unparsable() + ": " + p + "-70000", result.getMsg());

		sql.deleteByQuery(new ConditionAndWrapper(), Server.class);
		add(true, 0, p + "-" + q);
		assertEquals(used() + ": " + p, controller.testPort().getMsg());

		for (String bad : new String[] { "0-" + p, p + "-", p + "-" + q + "-1" }) {
			sql.deleteByQuery(new ConditionAndWrapper(), Server.class);
			add(true, 0, bad);
			assertEquals(unparsable() + ": " + bad, controller.testPort().getMsg(), bad);
		}
	}

	@Test
	void unparsableListedOnceAndNullListenSkipped() {
		add(true, 0, "80,abc");
		add(true, 0, "80,abc");
		add(true, 0, null);
		add(true, 1, "");

		String msg = controller.testPort().getMsg();

		assertTrue(msg.contains(unparsable() + ": 80,abc"), msg);
		assertEquals(msg.indexOf("80,abc"), msg.lastIndexOf("80,abc"), msg);
	}

	@Test
	void hostSegmentIsReported() {
		add(true, 0, "127.0.0.1:" + p);
		assertEquals(used() + ": 127.0.0.1:" + p, controller.testPort().getMsg());

		add(true, 0, String.valueOf(p));
		assertEquals(used() + ": 127.0.0.1:" + p, controller.testPort().getMsg());
	}

	/** E-666：「*」不能解析成位址，改測本機的 127.0.0.1；回報仍是原本的寫法 */
	@Test
	void wildcardHostListenUsesLoopbackAndReportsOriginal() {
		add(true, 0, "*:" + p);
		JsonResult result = controller.testPort();
		assertFalse(result.isSuccess());
		assertEquals(used() + ": *:" + p, result.getMsg());
	}

	@Test
	void wildcardHostWithFreePortIsNotReported() {
		add(true, 0, "*:" + q);
		assertTrue(controller.testPort().isSuccess());
	}

	@Test
	void ipv6HostIsReported() {
		assumeTrue(TelnetUtils.isRunning("::1", p), "這個環境沒有 IPv6 loopback");
		add(true, 0, "[::1]:" + p);
		JsonResult result = controller.testPort();
		assertFalse(result.isSuccess());
		assertEquals(used() + ": [::1]:" + p, result.getMsg());
	}

	@Test
	void bothSectionsJoinedBySemicolon() {
		add(true, 0, String.valueOf(p));
		add(true, 0, q + ",abc");

		assertEquals(used() + ": " + p + " ; " + unparsable() + ": " + q + ",abc", controller.testPort().getMsg());
	}

	@Test
	void emptySegmentIsUnparsable() {
		add(true, 0, "127.0.0.1:");
		add(true, 0, q + ",");
		add(true, 0, "," + q);

		String msg = controller.testPort().getMsg();

		assertNotNull(msg, "all three listens should be reported as unparsable");
		assertTrue(msg.startsWith(unparsable() + ": "), msg);
		for (String listen : new String[] { "127.0.0.1:", q + ",", "," + q }) {
			assertTrue(msg.contains(listen), listen + " in " + msg);
		}
		assertFalse(msg.contains(used()), msg);
	}
}
