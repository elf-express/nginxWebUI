package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;
import com.cym.testsupport.TestEnv;

/** E-561：SMTP 密碼遮罩，留空保留原值（空白視同留空） */
class AdminControllerMailTest {
	private static final String MAIL_PASS = TestEnv.fixturePass("mail");
	AdminController controller;
	SettingService settings;

	@BeforeEach
	void setUp() {
		settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		controller = new AdminController();
		ReflectUtil.setFieldValue(controller, "settingService", settings);
	}

	private void update(String port, String pass) {
		assertTrue(controller.updateMailSetting(null, "user", "smtp.local", port, "a@b.c", pass, "true", "5").isSuccess());
	}

	@Test
	void getMailSettingHidesPassword() {
		settings.set("mail_pass", MAIL_PASS);
		settings.set("mail_host", "smtp.local");
		JsonResult r = controller.getMailSetting();
		Map<?, ?> obj = (Map<?, ?>) r.getObj();
		assertFalse(obj.containsKey("mail_pass"));
		assertFalse(JSONUtil.toJsonStr(r).contains(MAIL_PASS));
		assertEquals(Boolean.TRUE, obj.get("mail_passSet"));
		assertEquals("smtp.local", obj.get("mail_host"));
	}

	@Test
	void getMailSettingReportsUnset() {
		Map<?, ?> obj = (Map<?, ?>) controller.getMailSetting().getObj();
		assertEquals(Boolean.FALSE, obj.get("mail_passSet"));
		assertFalse(obj.containsKey("mail_pass"));
	}

	@Test
	void updateKeepsPasswordWhenBlank() {
		settings.set("mail_pass", MAIL_PASS);
		update("25", "");
		assertEquals(MAIL_PASS, settings.get("mail_pass"));
		assertEquals("25", settings.get("mail_port"));
		update("587", "   ");
		assertEquals(MAIL_PASS, settings.get("mail_pass"));
		assertEquals("587", settings.get("mail_port"));
		update("465", null);
		assertEquals(MAIL_PASS, settings.get("mail_pass"));
		assertEquals("465", settings.get("mail_port"));
	}

	@Test
	void updateChangesPasswordWhenGiven() {
		settings.set("mail_pass", TestEnv.fixturePass("mail-old"));
		String changed = TestEnv.fixturePass("mail-new");
		update("25", changed);
		assertEquals(changed, settings.get("mail_pass"));
	}
}
