package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.lang.reflect.Field;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.GeoRule;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageArgs;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.core.util.StrUtil;

/** E-554：geo/addOver 只接受合法的國家代碼與模式，只綁 id／mode／countries／enable 四個欄位。 */
class GeoControllerAddOverTest {
	/**
	 * 照 SqlHelper.insertOrUpdate 的語意：id 空白或查不到 → 新增（補 @InitValue 預設值、給新 id）；
	 * 查得到 → 只更新非 null 欄位。InMemorySqlHelper 是整筆覆蓋，測不出「編輯沿用 serverId」。
	 */
	static class MergingSqlHelper extends InMemorySqlHelper {
		private long seq = 1000;

		@Override
		public String insertOrUpdate(Object object) {
			String id = (String) ReflectUtil.getFieldValue(object, "id");
			Object org = StrUtil.isNotEmpty(id) ? findById(id, object.getClass()) : null;
			if (org == null) {
				if (object instanceof GeoRule rule) {
					if (rule.getMode() == null) rule.setMode(0);
					if (rule.getEnable() == null) rule.setEnable(true);
				}
				ReflectUtil.setFieldValue(object, "id", "g" + (seq++));
				return super.insertOrUpdate(object);
			}
			for (Field field : ReflectUtil.getFields(object.getClass())) {
				if (java.lang.reflect.Modifier.isStatic(field.getModifiers())) continue;
				Object value = ReflectUtil.getFieldValue(object, field);
				if (value != null) {
					ReflectUtil.setFieldValue(org, field, value);
				}
			}
			return id;
		}
	}

	private MergingSqlHelper sql;
	private MessageUtils m;
	private GeoController controller;

	@BeforeEach
	void setUp() {
		sql = new MergingSqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		controller = new GeoController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
	}

	private GeoRule existing(String countries, String serverId) {
		GeoRule rule = new GeoRule();
		rule.setMode(0);
		rule.setCountries(countries);
		rule.setServerId(serverId);
		rule.setEnable(true);
		sql.insertOrUpdate(rule);
		return rule;
	}

	private GeoRule only() {
		List<GeoRule> all = sql.findAll(GeoRule.class);
		assertEquals(1, all.size(), all.toString());
		return all.get(0);
	}

	private String invalidMsg(String list) {
		return MessageArgs.fillArgs(m.get("geoStr.invalidCountries"), list);
	}

	private void assertRejected(JsonResult result, String msg) {
		assertFalse(result.isSuccess());
		assertEquals(msg, result.getMsg());
	}

	@Test
	void invalidCodesRejectedWithList() {
		GeoRule rule = existing("TW", null);

		JsonResult result = controller.addOver(rule.getId(), "0", "TW,xx,A;}", true);

		assertRejected(result, invalidMsg("xx,A;}"));
		assertEquals("TW", only().getCountries());
	}

	@Test
	void validCodesSaved() {
		GeoRule rule = existing("TW", null);

		assertTrue(controller.addOver(rule.getId(), "0", "TW,JP", true).isSuccess());

		assertEquals("TW,JP", only().getCountries());
	}

	@Test
	void emptyCountriesAllowed() {
		GeoRule rule = existing("TW", null);

		assertTrue(controller.addOver(rule.getId(), "0", "", true).isSuccess());

		assertEquals("", only().getCountries());
	}

	@Test
	void modeMustBeZeroOrOne() {
		GeoRule rule = existing("TW", null);
		String error = m.get("commonStr.errorInfo");
		assertNotNull(error);

		for (String mode : new String[] { "2", "", null, "abc" }) {
			assertRejected(controller.addOver(rule.getId(), mode, "JP", false), error);
			GeoRule now = only();
			assertEquals(0, now.getMode(), String.valueOf(mode));
			assertEquals("TW", now.getCountries(), String.valueOf(mode));
			assertTrue(now.getEnable(), String.valueOf(mode));
		}
	}

	@Test
	void serverIdIsEmptyOnInsert() {
		assertTrue(controller.addOver("", "0", "TW", true).isSuccess());

		GeoRule saved = only();
		assertNull(saved.getServerId());
		assertEquals("TW", saved.getCountries());
		assertEquals(0, saved.getMode());
		assertTrue(saved.getEnable());
	}

	@Test
	void serverIdKeptOnEdit() {
		GeoRule rule = existing("TW", "s1");

		assertTrue(controller.addOver(rule.getId(), "1", "TW", true).isSuccess());

		GeoRule saved = only();
		assertEquals("s1", saved.getServerId());
		assertEquals(1, saved.getMode());
	}

	@Test
	void codeEdgeCases() {
		GeoRule rule = existing("TW", null);

		assertRejected(controller.addOver(rule.getId(), "0", "tw", true), invalidMsg("tw"));
		assertRejected(controller.addOver(rule.getId(), "0", "ZZ", true), invalidMsg("ZZ"));
		assertEquals("TW", only().getCountries());

		assertTrue(controller.addOver(rule.getId(), "0", " TW , JP ", true).isSuccess());

		assertRejected(controller.addOver(rule.getId(), "0", "a1,b2,c3,d4,e5,f6,g7", true), invalidMsg("a1,b2,c3,d4,e5"));
		assertTrue(invalidMsg("a1,b2,c3,d4,e5").contains("a1,b2,c3,d4,e5"));
		assertFalse(invalidMsg("a1,b2,c3,d4,e5").contains("f6"));
	}
}
