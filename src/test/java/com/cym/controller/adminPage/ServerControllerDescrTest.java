package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-628：editDescr、setLocationDescr 寫入前檢查描述；每一例都先建好目標資料列（E-631 之後對不存在的 id 會回 notExist）。 */
class ServerControllerDescrTest {
	private InMemorySqlHelper sql;
	private ServerController controller;
	private MessageUtils m;

	@BeforeEach
	void setUp() {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		controller = new ServerController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
	}

	@Test
	void editDescrRejectsOversizedAndKeepsOldValue() {
		String id = server("old");

		JsonResult<?> rejected = controller.editDescr(id, "a".repeat(1001));

		assertRejected(rejected, "descr");
		assertEquals("old", serverDescr(id));
		assertEquals(1L, sql.findAllCount(Server.class));

		JsonResult<?> accepted = controller.editDescr(id, "a".repeat(1000));

		assertTrue(accepted.isSuccess(), accepted.getMsg());
		assertEquals("a".repeat(1000), serverDescr(id));
	}

	@Test
	void editDescrRejectsControlCharacters() {
		String id = server("old");

		assertRejected(controller.editDescr(id, "a\u0000b"), "descr");
		assertEquals("old", serverDescr(id));
		assertRejected(controller.editDescr(id, "a\rb"), "descr");
		assertEquals("old", serverDescr(id));
	}

	@Test
	void editDescrStoresCrlfAsLf() {
		String id = server("old");

		JsonResult<?> result = controller.editDescr(id, "第一行\r\n第二行");

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals("第一行\n第二行", serverDescr(id));
	}

	@Test
	void setLocationDescrRejectsInvalidAndKeepsOldValue() {
		String id = location("old");

		assertRejected(controller.setLocationDescr(id, "a\u0000b"), "descr");
		assertEquals("old", locationDescr(id));
		assertRejected(controller.setLocationDescr(id, "a".repeat(1001)), "descr");
		assertEquals("old", locationDescr(id));
		assertEquals(1L, sql.findAllCount(Location.class));
	}

	@Test
	void setLocationDescrStoresCrlfAsLf() {
		String id = location("old");

		JsonResult<?> result = controller.setLocationDescr(id, "第一行\r\n第二行");

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals("第一行\n第二行", locationDescr(id));
	}

	@Test
	void emptyDescrIsAcceptedAndSpacesOnlyIsRejected() {
		String serverId = server("old");
		JsonResult<?> emptied = controller.editDescr(serverId, "");
		assertTrue(emptied.isSuccess(), emptied.getMsg());
		assertEquals("", serverDescr(serverId));
		controller.editDescr(serverId, "keep");
		assertRejected(controller.editDescr(serverId, "  "), "descr");
		assertEquals("keep", serverDescr(serverId));

		String locationId = location("old");
		JsonResult<?> locationEmptied = controller.setLocationDescr(locationId, "");
		assertTrue(locationEmptied.isSuccess(), locationEmptied.getMsg());
		assertEquals("", locationDescr(locationId));
		controller.setLocationDescr(locationId, "keep");
		assertRejected(controller.setLocationDescr(locationId, "  "), "descr");
		assertEquals("keep", locationDescr(locationId));
	}

	private void assertRejected(JsonResult<?> result, String field) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("serverStr.invalidField") + " " + field, result.getMsg());
	}

	private String server(String descr) {
		Server server = new Server();
		server.setListen("80");
		server.setDescr(descr);
		return sql.insertOrUpdate(server);
	}

	private String location(String descr) {
		Location location = new Location();
		location.setServerId("s1");
		location.setPath("/");
		location.setDescr(descr);
		return sql.insertOrUpdate(location);
	}

	private String serverDescr(String id) {
		return sql.findById(id, Server.class).getDescr();
	}

	private String locationDescr(String id) {
		return sql.findById(id, Location.class).getDescr();
	}
}
