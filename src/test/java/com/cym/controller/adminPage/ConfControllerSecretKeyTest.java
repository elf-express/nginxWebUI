package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Setting;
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
				Setting s = findSetting(key);
				return s == null ? null : s.getValue();
			}

			@Override
			public Setting findSetting(String key) {
				// 模擬 MySQL ai_ci collation：帶重音或全形的寫法也命中 mail_pass 那一列
				String k = key == null ? "" : key.trim();
				if ("mail_pass".equalsIgnoreCase(k) || "ma\u00edl_pass".equals(k) || "\uff4d\uff41\uff49\uff4c_\uff50\uff41\uff53\uff53".equals(k)) {
					return row("mail_pass", "e562-secret");
				}
				if ("nginxPath".equals(k)) {
					return row("nginxPath", "/etc/nginx/nginx.conf");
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

	private static Setting row(String key, String value) {
		Setting s = new Setting();
		s.setKey(key);
		s.setValue(value);
		return s;
	}

	@Test
	void getKeyHidesMailPassMatchedByCollation() {
		for (String k : new String[] { "ma\u00edl_pass", "\uff4d\uff41\uff49\uff4c_\uff50\uff41\uff53\uff53" }) {
			JsonResult r = controller.getKey(k);
			assertTrue(r.isSuccess());
			assertNull(r.getObj(), k);
			assertFalse(JSONUtil.toJsonStr(r).contains("e562-secret"), k);
		}
	}

	@Test
	void getLastCmdHidesMailPassMatchedByCollation() {
		for (String k : new String[] { "ma\u00edl_pass", "\uff4d\uff41\uff49\uff4c_\uff50\uff41\uff53\uff53" }) {
			JsonResult r = controller.getLastCmd(k);
			assertTrue(r.isSuccess());
			assertNull(r.getObj(), k);
			assertFalse(JSONUtil.toJsonStr(r).contains("e562-secret"), k);
		}
	}

	@Test
	void getKeyStillReturnsOtherKeys() {
		assertEquals("/etc/nginx/nginx.conf", controller.getKey("nginxPath").getObj());
		assertEquals("/etc/nginx/nginx.conf", controller.getLastCmd("nginxPath").getObj());
	}
}
