package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Http;
import com.cym.service.HttpService;
import com.cym.service.SettingService;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-635：http/addOver 只收 name、value，分組、排序、啟用狀態、單位與區塊欄位不由請求決定。 */
class HttpControllerWhitelistTest {
	private final HttpController controller = new HttpController();
	private final MessageUtils m = TestMessages.load();
	private final PartialUpdateSqlHelper sql = new PartialUpdateSqlHelper();

	@BeforeEach
	void setUp() {
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(m, "settingService", settings);
		controller.m = m;
		controller.httpService = new HttpService();
		ReflectUtil.setFieldValue(controller.httpService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
	}

	private Http existing(String name, String value, String groupName, long seq, boolean enable, String unit, String mode) {
		Http http = new Http(name, value, seq);
		http.setGroupName(groupName);
		http.setEnable(enable);
		http.setUnit(unit);
		http.setConfigMode(mode);
		sql.insertOrUpdate(http);
		return http;
	}

	@Test
	void newRowIgnoresGroupSeqEnableUnit() {
		Http req = new Http("t1", "1", 1L);
		req.setGroupName("base");
		req.setEnable(false);
		req.setUnit("k");
		req.setConfigMode("block");
		req.setRawContent("x");

		JsonResult<?> result = controller.addOver(req);

		assertTrue(result.isSuccess());
		assertEquals(1, sql.findAll(Http.class).size());
		Http saved = sql.findAll(Http.class).get(0);
		assertEquals("t1", saved.getName());
		assertEquals("1", saved.getValue());
		assertNull(saved.getGroupName());
		assertEquals(Boolean.TRUE, saved.getEnable());
		assertNotNull(saved.getSeq());
		assertNotEquals(1L, saved.getSeq());
		assertNull(saved.getUnit());
		assertFalse(saved.isBlockMode());
		assertNull(saved.getRawContent());
	}

	@Test
	void editKeepsGroupSeqEnableUnit() {
		Http row = existing("n", "old", "g", 77L, false, "k", null);
		String id = row.getId();

		Http req = new Http("n", "new", 1L);
		req.setId(id);
		req.setGroupName("base");
		req.setEnable(true);
		req.setUnit("z");

		assertTrue(controller.addOver(req).isSuccess());

		assertEquals(1, sql.findAll(Http.class).size());
		Http saved = sql.findById(id, Http.class);
		assertEquals("new", saved.getValue());
		assertEquals("g", saved.getGroupName());
		assertEquals(Long.valueOf(77L), saved.getSeq());
		assertEquals(Boolean.FALSE, saved.getEnable());
		assertEquals("k", saved.getUnit());
	}

	@Test
	void unknownIdRejectedWithoutInsert() {
		Http req = new Http("n", "v", null);
		req.setId("nope");

		JsonResult<?> result = controller.addOver(req);

		assertFalse(result.isSuccess());
		assertNotNull(m.get("httpStr.paramNotExist"));
		assertEquals(m.get("httpStr.paramNotExist"), result.getMsg());
		assertEquals(0, sql.findAll(Http.class).size());
	}

	@Test
	void blockRowStillRefused() {
		Http row = existing("map $a $b", "", null, 5L, true, null, "block");
		String id = row.getId();

		Http req = new Http("n", "v", null);
		req.setId(id);

		JsonResult<?> result = controller.addOver(req);

		assertFalse(result.isSuccess());
		assertEquals(m.get("blockEditorStr.legacyOverwriteBlocked"), result.getMsg());
		assertEquals("map $a $b", sql.findById(id, Http.class).getName());
		assertEquals(1, sql.findAll(Http.class).size());
	}
}
