package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.controller.adminPage.DenyAllowController;
import com.cym.model.DenyAllow;
import com.cym.service.DenyAllowService;
import com.cym.service.DenyAllowServiceFetchTest.FakeSource;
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

	// ───────────── 沒帶 type 或明傳空字串 ─────────────

	private static final String[] BLANK_TYPES = { null, "" };

	private DenyAllow edit(String id, String name, String type, String ip, String sourceUrl) {
		DenyAllow da = form(name, type, ip);
		da.setId(id);
		da.setSourceUrl(sourceUrl);
		return da;
	}

	private void assertConflict(JsonResult<?> result, String ip) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("denyAllowStr.typeConflict").replace("{ips}", ip), result.getMsg());
	}

	@Test
	void blankTypeOnAddSavedAsDeny() {
		for (String type : BLANK_TYPES) {
			JsonResult<?> result = api.insertOrUpdate(form("e616-black", type, "1.1.1.1"));
			assertTrue(result.isSuccess(), type + " " + result.getMsg());
		}
		assertEquals(List.of("deny", "deny"), sql.findAll(DenyAllow.class).stream().map(DenyAllow::getType).toList());
	}

	@Test
	void blankTypeOnEditKeepsAllow() {
		String id = sql.insertOrUpdate(form("e616-white", "allow", "10.0.0.1"));
		for (String type : BLANK_TYPES) {
			JsonResult<?> result = api.insertOrUpdate(edit(id, "e616-renamed-" + type, type, "10.0.0.1", null));
			assertTrue(result.isSuccess(), type + " " + result.getMsg());
			DenyAllow saved = sql.findById(id, DenyAllow.class);
			assertEquals("e616-renamed-" + type, saved.getName());
			assertEquals("allow", saved.getType());
		}
		assertEquals(1, sql.findAll(DenyAllow.class).size());
	}

	@Test
	void blankTypeConflictsNotSaved() throws IOException {
		String white = sql.insertOrUpdate(form("e616-white", "allow", "10.0.0.1"));
		sql.insertOrUpdate(form("e616-black", "deny", "1.1.1.1"));
		try (FakeSource source = new FakeSource()) {
			source.body("/white", "10.0.0.1\n").body("/black", "1.1.1.1\n");
			for (String type : BLANK_TYPES) {
				// 新增當成黑名單：表單 IP、來源抓回的 IP
				assertConflict(api.insertOrUpdate(form("e616-new", type, "10.0.0.1")), "10.0.0.1");
				assertConflict(api.insertOrUpdate(edit(null, "e616-new", type, "", source.url("/white"))), "10.0.0.1");
				// 編輯白名單：對照黑名單
				assertConflict(api.insertOrUpdate(edit(white, "e616-new", type, "1.1.1.1", null)), "1.1.1.1");
				assertConflict(api.insertOrUpdate(edit(white, "e616-new", type, "", source.url("/black"))), "1.1.1.1");
			}
			assertEquals(List.of("/white", "/black", "/white", "/black"), source.hits);
		}
		assertEquals(List.of("e616-white allow 10.0.0.1", "e616-black deny 1.1.1.1"), sql.findAll(DenyAllow.class).stream()
				.map(r -> r.getName() + " " + r.getType() + " " + r.getIp()).toList());
	}
}
