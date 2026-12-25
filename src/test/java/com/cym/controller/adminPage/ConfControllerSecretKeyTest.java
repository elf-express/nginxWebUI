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
import com.cym.testsupport.TestEnv;

/** E-562／E-577：通用設定讀取已移除，getLastCmd／runCmd 只收 cmdStart／cmdStop */
class ConfControllerSecretKeyTest {
	private static final String MAIL_PASS = TestEnv.fixturePass("mail");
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
					return row("mail_pass", MAIL_PASS);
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
	void getLastCmdHidesMailPassMatchedByCollation() {
		for (String k : new String[] { "ma\u00edl_pass", "\uff4d\uff41\uff49\uff4c_\uff50\uff41\uff53\uff53" }) {
			JsonResult r = controller.getLastCmd(k);
			assertTrue(r.isSuccess());
			assertNull(r.getObj(), k);
			assertFalse(JSONUtil.toJsonStr(r).contains(MAIL_PASS), k);
		}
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
	void runCmdRejectsOtherTypes() {
		JsonResult r = controller.runCmd("e562-not-a-command", "nginxPath");
		assertFalse(r.isSuccess());
		assertEquals(TestMessages.load().getProperties().getProperty("confStr.cmdTypeInvalid"), r.getMsg());
		assertEquals("", setCalls.toString());
	}
}
