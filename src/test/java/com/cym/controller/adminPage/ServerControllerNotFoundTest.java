package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Arrays;
import java.util.List;
import java.util.function.Function;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.service.ParamService;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/**
 * E-746：反向代理 7 個端點遇到不存在的 id 回 serverStr.notExist，而且不寫入任何資料
 * （SqlHelper.updateById 走 insertOrUpdate，找不到時會新增一筆）；刪除不存在的 id 仍回成功。
 */
class ServerControllerNotFoundTest {
	private static final String MISSING = "nope";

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
		controller.serverService = new ServerService();
		controller.paramService = new ParamService();
		ReflectUtil.setFieldValue(controller, "m", m);
		for (Object target : List.of(controller, controller.serverService, controller.paramService)) {
			ReflectUtil.setFieldValue(target, "sqlHelper", sql);
		}

		// 表裡有別的資料，才看得出有沒有被動到；setOrder 也要有別的 server 才會走到交換順序那段
		for (int i = 1; i <= 2; i++) {
			Server server = new Server();
			server.setId("s" + i);
			server.setProxyType(0);
			server.setListen("8" + i);
			server.setEnable(true);
			server.setSeq((long) i);
			server.setDescr("server " + i);
			sql.insert(server);
		}
		Location location = new Location();
		location.setId("l1");
		location.setServerId("s1");
		location.setPath("/");
		location.setDescr("location 1");
		sql.insert(location);
	}

	@Test
	void detailOfMissingIdReturnsNotExist() {
		assertServerNotExist(controller::detail);
	}

	@Test
	void getDescrOfMissingIdReturnsNotExist() {
		assertServerNotExist(controller::getDescr);
	}

	@Test
	void getLocationDescrOfMissingIdReturnsNotExist() {
		assertLocationNotExist(controller::getLocationDescr);
	}

	@Test
	void setEnableOfMissingIdReturnsNotExist() {
		assertServerNotExist(id -> controller.setEnable(disable(id)));
	}

	@Test
	void editDescrOfMissingIdReturnsNotExist() {
		assertServerNotExist(id -> controller.editDescr(id, "new"));
	}

	@Test
	void setLocationDescrOfMissingIdReturnsNotExist() {
		assertLocationNotExist(id -> controller.setLocationDescr(id, "new"));
	}

	@Test
	void setOrderOfMissingIdReturnsNotExist() {
		assertServerNotExist(id -> controller.setOrder(id, 1));

		// 表是空的時候也一樣
		sql.deleteById("s1", Server.class);
		sql.deleteById("s2", Server.class);
		assertEquals(0L, sql.findAllCount(Server.class));
		assertServerNotExist(id -> controller.setOrder(id, 1));
	}

	@Test
	void setOrderWithoutCountReturnsNotFill() {
		String before = snapshot();

		for (String id : List.of("s1", MISSING)) {
			JsonResult<?> result = controller.setOrder(id, null);

			assertFalse(result.isSuccess(), id);
			assertEquals("count" + m.get("apiStr.notFill"), result.getMsg(), id);
		}
		assertEquals(before, snapshot());
	}

	@Test
	void descrValidationRunsBeforeExistenceCheck() {
		String before = snapshot();

		for (String descr : List.of("a\u0000b", "字".repeat(1001))) {
			for (JsonResult<?> result : List.of(controller.editDescr(MISSING, descr),
					controller.setLocationDescr(MISSING, descr))) {
				assertFalse(result.isSuccess());
				assertEquals(m.get("serverStr.invalidField") + " descr", result.getMsg());
			}
		}
		assertEquals(before, snapshot());
	}

	@Test
	void deleteOfMissingIdStillSucceeds() {
		String before = snapshot();

		assertTrue(controller.del(MISSING).isSuccess());

		assertEquals(before, snapshot());
	}

	@Test
	void existingIdsStillWork() {
		assertTrue(controller.detail("s1").isSuccess());
		assertEquals("server 1", controller.getDescr("s1").getObj());
		assertEquals("location 1", controller.getLocationDescr("l1").getObj());

		assertTrue(controller.setEnable(disable("s1")).isSuccess());
		assertTrue(controller.editDescr("s1", "new server").isSuccess());
		assertTrue(controller.setLocationDescr("l1", "new location").isSuccess());
		assertTrue(controller.setOrder("s1", 1).isSuccess());

		// s1 上移：和 s2 交換 seq，其他欄位不變
		Server moved = sql.findById("s1", Server.class);
		assertEquals(false, moved.getEnable());
		assertEquals("new server", moved.getDescr());
		assertEquals("81", moved.getListen());
		assertEquals(2L, moved.getSeq());
		assertEquals(1L, sql.findById("s2", Server.class).getSeq());
		assertEquals("new location", sql.findById("l1", Location.class).getDescr());
		assertEquals(2L, sql.findAllCount(Server.class));
		assertEquals(1L, sql.findAllCount(Location.class));
	}

	/** 查的是 Server：location 的 id 也算不存在 */
	private void assertServerNotExist(Function<String, JsonResult<?>> call) {
		assertNotExist(call, "l1");
	}

	/** 查的是 Location：server 的 id 也算不存在 */
	private void assertLocationNotExist(Function<String, JsonResult<?>> call) {
		assertNotExist(call, "s1");
	}

	private void assertNotExist(Function<String, JsonResult<?>> call, String idOfOtherTable) {
		String before = snapshot();
		for (String id : Arrays.asList(MISSING, idOfOtherTable, null, "")) {
			JsonResult<?> result = call.apply(id);

			// 先看資料有沒有被動到：找不到時寫入會多出一筆
			assertEquals(before, snapshot(), "id " + id);
			assertFalse(result.isSuccess(), "id " + id);
			assertEquals(m.get("serverStr.notExist"), result.getMsg(), "id " + id);
		}
	}

	/** Server 與 Location 的全部內容 */
	private String snapshot() {
		return JSONUtil.toJsonStr(sql.findAll(Server.class)) + JSONUtil.toJsonStr(sql.findAll(Location.class));
	}

	private static Server disable(String id) {
		Server server = new Server();
		server.setId(id);
		server.setEnable(false);
		return server;
	}
}
