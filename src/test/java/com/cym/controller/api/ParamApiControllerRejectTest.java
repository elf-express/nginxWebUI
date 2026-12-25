package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Param;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-651：ParamApiController 的拒絕分支：額外參數必須剛好屬於一個對象。 */
class ParamApiControllerRejectTest {
	private InMemorySqlHelper sql;
	private MessageUtils m;
	private ParamApiController controller;

	@BeforeEach
	void setUp() {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		controller = new ParamApiController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
	}

	@Test
	void listWithoutAnyOwnerIsRejected() {
		assertRejected(controller.getList(null, null, null));
		assertRejected(controller.getList("", "", ""));
	}

	@Test
	void saveWithoutOwnerIsRejected() {
		assertSaveRejected(null, null, null);
		assertSaveRejected("", "", "");
	}

	@Test
	void saveWithTwoOwnersIsRejected() {
		assertSaveRejected("s", "l", null);
		assertSaveRejected("s", null, "u");
		assertSaveRejected(null, "l", "u");
	}

	@Test
	void saveWithThreeOwnersIsRejected() {
		assertSaveRejected("s", "l", "u");
	}

	private void assertSaveRejected(String serverId, String locationId, String upstreamId) {
		Param param = new Param();
		param.setName("n");
		param.setValue("v");
		param.setServerId(serverId);
		param.setLocationId(locationId);
		param.setUpstreamId(upstreamId);
		assertRejected(controller.insertOrUpdate(param));
		assertEquals(0L, sql.findAllCount(Param.class));
	}

	private void assertRejected(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("apiStr.paramError"), result.getMsg());
	}
}
