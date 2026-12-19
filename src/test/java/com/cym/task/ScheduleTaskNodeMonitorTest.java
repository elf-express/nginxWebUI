package com.cym.task;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.SendMailUtils;

import cn.hutool.core.bean.BeanUtil;

/** E-612：節點連不上時，父 upstream 不存在（孤兒節點）或 monitor 為 null 都不可讓整輪監控中斷。 */
class ScheduleTaskNodeMonitorTest {
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final List<String> mails = new ArrayList<>();
	private final ScheduleTask task = new ScheduleTask();

	@BeforeEach
	void setUp() {
		SettingService settings = new SettingService() {
			@Override
			public String get(String key) {
				return switch (key) {
					case "upstreamMonitor" -> "true";
					case "mail" -> "a@b.c";
					default -> null;
				};
			}

			@Override
			public void set(String key, String value) {
			}
		};
		task.settingService = settings;
		task.upstreamService = new UpstreamService() {
			@Override
			public List<UpstreamServer> getAllServer() {
				// 回傳副本：只有真的寫回（updateById）才會改到存著的那一筆
				return sql.findAll(UpstreamServer.class).stream().map(node -> BeanUtil.copyProperties(node, UpstreamServer.class)).toList();
			}
		};
		task.sqlHelper = sql;
		task.m = TestMessages.load();
		task.m.setSettingService(settings);
		task.sendMailUtils = new SendMailUtils() {
			@Override
			public void sendMailSmtp(String to, String title, String msg) {
				mails.add(msg);
			}
		};
	}

	@Test
	void orphanNodeDoesNotStopTheRoundOrTheMail() throws IOException {
		int[] ports = closedPorts();
		UpstreamServer orphan = node("no-such-upstream", ports[0]);
		UpstreamServer monitored = node(upstream(1), ports[1]);

		task.nodeTasks();

		assertEquals(0, storedStatus(orphan));
		assertEquals(0, storedStatus(monitored));
		assertEquals(1, mails.size());
		assertTrue(mails.get(0).contains("127.0.0.1:" + ports[1]), mails.get(0));
		assertFalse(mails.get(0).contains("127.0.0.1:" + ports[0]), mails.get(0));
	}

	@Test
	void upstreamWithoutMonitorValueIsNotReported() throws IOException {
		UpstreamServer node = node(upstream(null), closedPorts()[0]);

		task.nodeTasks();

		assertEquals(0, storedStatus(node));
		assertTrue(mails.isEmpty(), mails.toString());
	}

	/** 同時開兩個再一起關，確保拿到兩個不同、連不上的埠。 */
	private static int[] closedPorts() throws IOException {
		InetAddress loopback = InetAddress.getByName("127.0.0.1");
		try (ServerSocket a = new ServerSocket(0, 1, loopback); ServerSocket b = new ServerSocket(0, 1, loopback)) {
			return new int[] { a.getLocalPort(), b.getLocalPort() };
		}
	}

	private String upstream(Integer monitor) {
		Upstream upstream = new Upstream();
		upstream.setName("web");
		upstream.setConfigMode("legacy");
		upstream.setMonitor(monitor);
		return sql.insertOrUpdate(upstream);
	}

	private UpstreamServer node(String upstreamId, int port) {
		UpstreamServer node = new UpstreamServer();
		node.setUpstreamId(upstreamId);
		node.setServer("127.0.0.1");
		node.setPort(port);
		node.setMonitorStatus(-1);
		sql.insertOrUpdate(node);
		return node;
	}

	private int storedStatus(UpstreamServer node) {
		return sql.findById(node.getId(), UpstreamServer.class).getMonitorStatus();
	}
}
