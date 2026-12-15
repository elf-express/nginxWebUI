package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Setting;
import com.cym.service.SettingService;
import com.cym.utils.JsonResult;

import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** E-562：通用設定讀取端點（getKey／getLastCmd）不得回傳 SMTP 密碼 */
class ConfControllerSecretKeyTest {
	ConfController controller;
	/** 記錄 set 被呼叫的 key；setKey 拒絕時應保持空白 */
	StringBuilder setCalls;

	@BeforeEach
	void setUp() {
		setCalls = new StringBuilder();
		SettingService settings = new SettingService() {
			@Override
			public void set(String key, String value) {
				setCalls.append(key).append('=').append(value).append(';');
			}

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
				// 模擬 collation：帶重音的 maíl_host 命中 mail_host 那一列
				if ("mail_host".equals(k) || "ma\u00edl_host".equals(k)) {
					return row("mail_host", "127.0.0.1");
				}
				if ("nginxPath".equals(k)) {
					return row("nginxPath", "/etc/nginx/nginx.conf");
				}
				return null;
			}
		};
		controller = new ConfController();
		ReflectUtil.setFieldValue(controller, "settingService", settings);
		MessageUtils m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "m", m);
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

	@Test
	void setKeyRejectsMailHost() {
		JsonResult r = controller.setKey("mail_host", "evil.example");
		assertFalse(r.isSuccess());
		assertNotNull(r.getMsg());
		assertEquals("", setCalls.toString());
	}

	@Test
	void setKeyRejectsMailPassIgnoringCaseAndSpaces() {
		JsonResult r = controller.setKey(" MAIL_PASS ", "x");
		assertFalse(r.isSuccess());
		assertEquals("", setCalls.toString());
	}

	@Test
	void setKeyRejectsMailKeyMatchedByCollation() {
		JsonResult r = controller.setKey("ma\u00edl_host", "evil.example");
		assertFalse(r.isSuccess());
		assertEquals("", setCalls.toString());
	}

	@Test
	void setKeyStillWritesOtherKeys() {
		JsonResult r = controller.setKey("nginxPath", "/tmp/nginx.conf");
		assertTrue(r.isSuccess());
		assertEquals("nginxPath=/tmp/nginx.conf;", setCalls.toString());
	}

	@Test
	void isMailKeyMatchesMailPrefixOnly() {
		assertFalse(SettingService.isMailKey(null));
		assertFalse(SettingService.isMailKey(""));
		assertTrue(SettingService.isMailKey("mail_host"));
		assertTrue(SettingService.isMailKey("mail_pass"));
		assertTrue(SettingService.isMailKey("MAIL_SSL"));
		assertTrue(SettingService.isMailKey("  Mail_Port "));
		assertFalse(SettingService.isMailKey("mailbox"));
		assertFalse(SettingService.isMailKey("mail"));
		assertFalse(SettingService.isMailKey("nginxPath"));
		assertFalse(SettingService.isMailKey("xmail_host"));
	}

	@Test
	void runCmdRejectsMailType() {
		JsonResult r = controller.runCmd("evil.example", "mail_host");
		assertFalse(r.isSuccess());
		assertEquals("", setCalls.toString());
	}

	@Test
	void runCmdRejectsMailTypeMatchedByCollation() {
		JsonResult r = controller.runCmd("evil.example", "ma\u00edl_host");
		assertFalse(r.isSuccess());
		assertEquals("", setCalls.toString());
	}

	@Test
	void runCmdStillSavesOtherTypes() {
		// 指令本身不在允許清單，回 notAvailableCmd；重點是 type 仍照舊寫入
		controller.runCmd("e562-not-a-command", "nginxPath");
		assertEquals("nginxPath=e562-not-a-command;", setCalls.toString());
	}
}
