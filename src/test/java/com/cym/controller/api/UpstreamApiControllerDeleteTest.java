package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-528：對外 API 刪除負載均衡時，仍被 TCP/UDP 反向代理引用就拒絕（與後台相同）。 */
class UpstreamApiControllerDeleteTest {
	private InMemorySqlHelper sql;
	private UpstreamApiController controller;
	private MessageUtils m;
	private final List<String> deleted = new ArrayList<>();

	@BeforeEach
	void setUp() {
		deleted.clear();
		sql = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		UpstreamService upstreams = new UpstreamService() {
			@Override public void deleteById(String id) { deleted.add(id); }
		};
		ReflectUtil.setFieldValue(upstreams, "sqlHelper", sql);
		controller = new UpstreamApiController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "upstreamService", upstreams);
	}

	@Test
	void referencedUpstreamIsNotDeletedAndTheMessageListsTheServers() {
		String id = upstream("ssh");
		server(1, "2222", id);
		server(2, "5353", id);

		JsonResult<?> result = controller.delete(id);

		assertFalse(result.isSuccess());
		assertTrue(result.getMsg().startsWith(m.get("upstreamStr.inUse")), result.getMsg());
		assertTrue(result.getMsg().contains("TCP 2222"), result.getMsg());
		assertTrue(result.getMsg().contains("UDP 5353"), result.getMsg());
		assertTrue(deleted.isEmpty());
	}

	@Test
	void batchDeleteIsRejectedWhenAnyUpstreamIsReferenced() {
		String used = upstream("ssh");
		String free = upstream("spare");
		server(1, "2222", used);

		JsonResult<?> result = controller.delete(free + "," + used);

		assertFalse(result.isSuccess());
		assertTrue(deleted.isEmpty());
	}

	@Test
	void unreferencedUpstreamIsDeleted() {
		String id = upstream("ssh");
		server(1, "2222", upstream("other"));

		JsonResult<?> result = controller.delete(id);

		assertTrue(result.isSuccess());
		assertEquals(List.of(id), deleted);
	}

	@Test
	void httpServerCarryingAStaleProxyUpstreamIdDoesNotBlockDeletion() {
		String id = upstream("ssh");
		server(0, "80", id);

		JsonResult<?> result = controller.delete(id);

		assertTrue(result.isSuccess());
		assertEquals(List.of(id), deleted);
	}

	private String upstream(String name) {
		Upstream upstream = new Upstream();
		upstream.setName(name);
		upstream.setProxyType(1);
		return sql.insertOrUpdate(upstream);
	}

	private void server(int proxyType, String listen, String upstreamId) {
		Server server = new Server();
		server.setProxyType(proxyType);
		server.setListen(listen);
		server.setProxyUpstreamId(upstreamId);
		sql.insertOrUpdate(server);
	}
}
