package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.AsnRule;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-616（D-DA18）：舊版 ASN 規則編輯時也檢查重複；setEnable 找不到 id 時回錯誤。 */
class AsnControllerLegacyRuleTest {
	private InMemorySqlHelper sql;
	private MessageUtils m;
	private AsnController controller;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		controller = new AsnController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		sql.insert(rule("A", "100", "org A"));
		sql.insert(rule("B", "200", "org B"));
	}

	private static AsnRule rule(String id, String asn, String orgName) {
		AsnRule rule = new AsnRule();
		rule.setId(id);
		rule.setAsn(asn);
		rule.setOrgName(orgName);
		rule.setEnable(true);
		return rule;
	}

	private AsnRule stored(String id) {
		return sql.findById(id, AsnRule.class);
	}

	private void assertDuplicate(JsonResult result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("asnStr.duplicate"), result.getMsg());
		assertEquals(2L, sql.findAllCount(AsnRule.class));
		assertEquals("100", stored("A").getAsn());
		assertEquals("200", stored("B").getAsn());
	}

	@Test
	void editToOtherRulesAsnRejected() {
		assertDuplicate(controller.addOver(rule("B", " 100 ", "org B")));
	}

	@Test
	void editKeepingOwnAsnSaves() {
		JsonResult result = controller.addOver(rule("B", "200", "renamed"));

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals("renamed", stored("B").getOrgName());
		assertEquals("200", stored("B").getAsn());
		assertEquals(2L, sql.findAllCount(AsnRule.class));
	}

	@Test
	void newDuplicateStillRejected() {
		assertDuplicate(controller.addOver(rule(null, "100", "new")));
		// 舊頁新增時送空字串 id
		assertDuplicate(controller.addOver(rule("", "100", "new")));
	}

	@Test
	void setEnableUnknownIdFails() {
		for (String id : new String[] { "e616-none", null }) {
			JsonResult result = controller.setEnable(id, false);

			assertFalse(result.isSuccess(), id);
			assertEquals(m.get("commonStr.errorInfo"), result.getMsg(), id);
		}
		assertTrue(stored("A").getEnable());
		assertTrue(stored("B").getEnable());
	}

	@Test
	void setEnableKnownIdUpdates() {
		JsonResult result = controller.setEnable("B", false);

		assertTrue(result.isSuccess(), result.getMsg());
		assertFalse(stored("B").getEnable());
		assertTrue(stored("A").getEnable());
	}
}
