package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.SettingService;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** E-562：通用設定讀取端點（getKey／getLastCmd）不得回傳 SMTP 密碼 */
class ConfControllerSecretKeyTest {
	ConfController controller;

	@BeforeEach
	void setUp() {
		SettingService settings = new SettingService() {
			@Override
			public String get(String key) {
				if ("mail_pass".equalsIgnoreCase(key == null ? null : key.trim())) {
					return "e562-secret";
				}
				if ("nginxPath".equals(key)) {
					return "/etc/nginx/nginx.conf";
				}
				return null;
			}
		};
		controller = new ConfController();
		ReflectUtil.setFieldValue(controller, "settingService", settings);
	}

	@Test
	void getKeyHidesMailPass() {
		JsonResult r = controller.getKey("mail_pass");
		assertTrue(r.isSuccess());
		assertNull(r.getObj());
		assertFalse(JSONUtil.toJsonStr(r).contains("e562-secret"));
	}

	@Test
	void getKeyHidesMailPassIgnoringCaseAndSpaces() {
		JsonResult r = controller.getKey(" MAIL_PASS ");
		assertTrue(r.isSuccess());
		assertNull(r.getObj());
	}

	@Test
	void getLastCmdHidesMailPass() {
		JsonResult r = controller.getLastCmd("mail_pass");
		assertTrue(r.isSuccess());
		assertNull(r.getObj());
	}

	@Test
	void getKeyStillReturnsOtherKeys() {
		assertEquals("/etc/nginx/nginx.conf", controller.getKey("nginxPath").getObj());
		assertEquals("/etc/nginx/nginx.conf", controller.getLastCmd("nginxPath").getObj());
	}
}
