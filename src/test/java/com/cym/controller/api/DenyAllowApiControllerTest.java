package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.controller.adminPage.DenyAllowController;
import com.cym.model.DenyAllow;
import com.cym.service.DenyAllowService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-616（D-DA28）：/api/denyAllow/insertOrUpdate 直接回 addOver 的結果，衝突時外層就是 success:false。 */
class DenyAllowApiControllerTest {
	private InMemorySqlHelper sql;
	private MessageUtils m;
	private DenyAllowApiController api;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);

		DenyAllowService service = new DenyAllowService();
		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
		DenyAllowController controller = new DenyAllowController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "denyAllowService", service);
		ReflectUtil.setFieldValue(controller, "settingService", settingService);

		api = new DenyAllowApiController();
		ReflectUtil.setFieldValue(api, "sqlHelper", sql);
		ReflectUtil.setFieldValue(api, "m", m);
		ReflectUtil.setFieldValue(api, "denyAllowService", service);
		ReflectUtil.setFieldValue(api, "denyAllowController", controller);
	}

	private DenyAllow form(String name, String type, String ip) {
		DenyAllow da = new DenyAllow();
		da.setName(name);
		da.setType(type);
		da.setIp(ip);
		return da;
	}

	@Test
	void insertOrUpdateConflictIsOuterFailure() {
		sql.insertOrUpdate(form("e616-white", "allow", "10.0.0.1"));

		JsonResult<?> result = api.insertOrUpdate(form("e616-black", "deny", "10.0.0.1"));
		assertFalse(result.isSuccess());
		assertEquals(m.get("denyAllowStr.typeConflict").replace("{ips}", "10.0.0.1"), result.getMsg());
		assertNull(result.getObj());
		assertEquals(1, sql.findAll(DenyAllow.class).size());
	}

	@Test
	void insertOrUpdateSuccessPassesThrough() {
		JsonResult<?> result = api.insertOrUpdate(form("e616-black", "deny", "1.1.1.1"));
		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals("200", result.getStatus());
		assertNull(result.getObj());
		assertEquals(1, sql.findAll(DenyAllow.class).size());
	}
}
