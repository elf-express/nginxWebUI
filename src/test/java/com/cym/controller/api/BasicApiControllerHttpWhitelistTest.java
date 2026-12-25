package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Http;
import com.cym.service.SettingService;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-635：/api/basic/insertOrUpdateHttp 只收 name、value、unit、enable，分組與排序不由請求決定。 */
class BasicApiControllerHttpWhitelistTest {
	private final BasicApiController controller = new BasicApiController();
	private final MessageUtils m = TestMessages.load();
	private final PartialUpdateSqlHelper sql = new PartialUpdateSqlHelper();

	@BeforeEach
	void setUp() {
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(m, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "m", m);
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
	void newRowTakesUnitAndEnableOnly() {
		Http req = new Http("t2", "1", 1L);
		req.setUnit("k");
		req.setEnable(false);
		req.setGroupName("base");

		JsonResult<Http> result = controller.insertOrUpdateHttp(req);

		assertTrue(result.isSuccess());
		assertEquals(1, sql.findAll(Http.class).size());
		Http saved = sql.findAll(Http.class).get(0);
		assertEquals("k", saved.getUnit());
		assertEquals(Boolean.FALSE, saved.getEnable());
		assertNull(saved.getGroupName());
		assertNotNull(saved.getSeq());
		assertNotEquals(1L, saved.getSeq());
		Http obj = result.getObj();
		assertEquals(saved.getId(), obj.getId());
		assertEquals("k", obj.getUnit());
		assertEquals(Boolean.FALSE, obj.getEnable());
		assertNull(obj.getGroupName());
	}

	@Test
	void newRowDefaultsEnableTrue() {
		Http req = new Http("t3", "1", null);

		JsonResult<Http> result = controller.insertOrUpdateHttp(req);

		assertTrue(result.isSuccess());
		assertEquals(Boolean.TRUE, sql.findAll(Http.class).get(0).getEnable());
		assertEquals(Boolean.TRUE, result.getObj().getEnable());
	}

	@Test
	void editWithoutUnitEnableKeepsThem() {
		String id = existing("n", "old", "g", 77L, false, "k", null).getId();

		Http req = new Http("n2", "new", 1L);
		req.setId(id);
		req.setGroupName("base");

		JsonResult<Http> result = controller.insertOrUpdateHttp(req);

		assertTrue(result.isSuccess());
		assertEquals(1, sql.findAll(Http.class).size());
		Http saved = sql.findById(id, Http.class);
		assertEquals("n2", saved.getName());
		assertEquals("new", saved.getValue());
		assertEquals("k", saved.getUnit());
		assertEquals(Boolean.FALSE, saved.getEnable());
		assertEquals("g", saved.getGroupName());
		assertEquals(Long.valueOf(77L), saved.getSeq());
		Http obj = result.getObj();
		assertEquals(id, obj.getId());
		assertEquals("k", obj.getUnit());
		assertEquals(Boolean.FALSE, obj.getEnable());
		assertEquals("g", obj.getGroupName());
	}

	@Test
	void editUpdatesUnitAndEnableWhenSent() {
		String id = existing("n", "old", "g", 77L, false, "k", null).getId();

		Http req = new Http("n", "new", null);
		req.setId(id);
		req.setUnit("z");
		req.setEnable(true);

		assertTrue(controller.insertOrUpdateHttp(req).isSuccess());

		Http saved = sql.findById(id, Http.class);
		assertEquals("z", saved.getUnit());
		assertEquals(Boolean.TRUE, saved.getEnable());
		assertEquals("g", saved.getGroupName());
		assertEquals(Long.valueOf(77L), saved.getSeq());
	}

	@Test
	void unknownIdRejectedWithoutInsert() {
		Http req = new Http("n", "v", null);
		req.setId("nope");

		JsonResult<Http> result = controller.insertOrUpdateHttp(req);

		assertFalse(result.isSuccess());
		assertNotNull(m.get("httpStr.paramNotExist"));
		assertEquals(m.get("httpStr.paramNotExist"), result.getMsg());
		assertEquals(0, sql.findAll(Http.class).size());
	}

	@Test
	void blockRowStillRefused() {
		String id = existing("map $a $b", "x", null, 5L, true, null, "block").getId();

		Http req = new Http("n", "v", null);
		req.setId(id);

		JsonResult<Http> result = controller.insertOrUpdateHttp(req);

		assertFalse(result.isSuccess());
		assertEquals(m.get("blockEditorStr.legacyOverwriteBlocked"), result.getMsg());
		assertEquals("map $a $b", sql.findById(id, Http.class).getName());
		assertEquals(1, sql.findAll(Http.class).size());
	}

	@Test
	void emptyNameOrValueStillNoContent() {
		assertEquals(m.get("apiStr.noContent"), controller.insertOrUpdateHttp(new Http("", "v", null)).getMsg());
		assertEquals(m.get("apiStr.noContent"), controller.insertOrUpdateHttp(new Http("n", "", null)).getMsg());
		assertEquals(0, sql.findAll(Http.class).size());
	}
}
