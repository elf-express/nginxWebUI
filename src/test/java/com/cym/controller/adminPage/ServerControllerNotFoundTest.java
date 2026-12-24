package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.function.Supplier;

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
		assertNotExist(() -> controller.detail(MISSING));
	}

	@Test
	void getDescrOfMissingIdReturnsNotExist() {
		assertNotExist(() -> controller.getDescr(MISSING));
	}

	@Test
	void getLocationDescrOfMissingIdReturnsNotExist() {
		assertNotExist(() -> controller.getLocationDescr(MISSING));
	}

	@Test
	void setEnableOfMissingIdReturnsNotExist() {
		assertNotExist(() -> controller.setEnable(enable(MISSING)));
	}

	@Test
	void editDescrOfMissingIdReturnsNotExist() {
		assertNotExist(() -> controller.editDescr(MISSING, "new"));
	}

	@Test
	void setLocationDescrOfMissingIdReturnsNotExist() {
		assertNotExist(() -> controller.setLocationDescr(MISSING, "new"));
	}

	@Test
	void setOrderOfMissingIdReturnsNotExist() {
		assertNotExist(() -> controller.setOrder(MISSING, 1));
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

		for (JsonResult<?> result : List.of(controller.editDescr(MISSING, "a\u0000b"),
				controller.setLocationDescr(MISSING, "a\u0000b"))) {
			assertFalse(result.isSuccess());
			assertEquals(m.get("serverStr.invalidField") + " descr", result.getMsg());
		}
		assertEquals(before, snapshot());
	}

	@Test
	void deleteOfMissingIdStillSucceeds() {
		String before = snapshot();

		assertTrue(controller.del(MISSING).isSuccess());

		assertEquals(before, snapshot());
	}

	private void assertNotExist(Supplier<JsonResult<?>> call) {
		String before = snapshot();

		JsonResult<?> result = call.get();

		// 先看資料有沒有被動到：找不到時寫入會多出一筆
		assertEquals(before, snapshot());
		assertFalse(result.isSuccess());
		assertEquals(m.get("serverStr.notExist"), result.getMsg());
	}

	/** Server 與 Location 的全部內容 */
	private String snapshot() {
		return JSONUtil.toJsonStr(sql.findAll(Server.class)) + JSONUtil.toJsonStr(sql.findAll(Location.class));
	}

	private static Server enable(String id) {
		Server server = new Server();
		server.setId(id);
		server.setEnable(false);
		return server;
	}
}
