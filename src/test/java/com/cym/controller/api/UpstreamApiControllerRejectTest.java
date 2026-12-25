package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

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

/** E-651：UpstreamApiController 的必填與重名檢查，被拒絕時不得寫入。 */
class UpstreamApiControllerRejectTest {
	private InMemorySqlHelper sql;
	private MessageUtils m;
	private UpstreamApiController controller;

	@BeforeEach
	void setUp() {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		UpstreamService upstreams = new UpstreamService();
		ReflectUtil.setFieldValue(upstreams, "sqlHelper", sql);
		controller = new UpstreamApiController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "upstreamService", upstreams);
	}

	@Test
	void upstreamWithoutNameIsRejected() {
		assertRejected("name" + m.get("apiStr.notFill"), controller.insertOrUpdate(new Upstream()));
		assertEquals(0L, sql.findAllCount(Upstream.class));
	}

	@Test
	void newUpstreamWithExistingNameIsRejected() {
		sql.insertOrUpdate(upstream("backend"));

		assertRejected(m.get("upstreamStr.sameName"), controller.insertOrUpdate(upstream("backend")));

		assertEquals(1L, sql.findAllCount(Upstream.class));
	}

	@Test
	void renamingToAnotherUpstreamsNameIsRejected() {
		sql.insertOrUpdate(upstream("backend"));
		String id = sql.insertOrUpdate(upstream("other"));
		Upstream update = upstream("backend");
		update.setId(id);

		assertRejected(m.get("upstreamStr.sameName"), controller.insertOrUpdate(update));

		assertEquals(2L, sql.findAllCount(Upstream.class));
		assertEquals("other", sql.findById(id, Upstream.class).getName());
	}

	@Test
	void serverWithoutRequiredFieldsIsRejected() {
		UpstreamServer server = new UpstreamServer();
		assertServerRejected("upstreamId", server);
		server.setUpstreamId("1");
		assertServerRejected("port", server);
		server.setPort(8080);
		assertServerRejected("server", server);
	}

	private void assertServerRejected(String field, UpstreamServer server) {
		assertRejected(field + m.get("apiStr.notFill"), controller.insertOrUpdateServer(server));
		assertEquals(0L, sql.findAllCount(UpstreamServer.class));
	}

	private void assertRejected(String msg, JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(msg, result.getMsg());
	}

	private Upstream upstream(String name) {
		Upstream upstream = new Upstream();
		upstream.setName(name);
		return upstream;
	}
}
