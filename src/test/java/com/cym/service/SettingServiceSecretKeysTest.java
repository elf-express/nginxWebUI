package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.InputStream;
import java.util.Properties;
import java.util.Set;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;

class SettingServiceSecretKeysTest {
	@Test
	void secretKeysExact() {
		assertEquals(Set.of("mail_pass", "ai.apiKey", "sso_clientSecret", "password", "username",
				"qpsMonitorToken", "remoteCode", "crowdsecWafWebhookUrl"), SettingService.SECRET_KEYS);
	}

	@Test
	void isSecretKeyMatching() {
		assertTrue(SettingService.isSecretKey(" AI.APIKEY "));
		assertTrue(SettingService.isSecretKey("Mail_Pass"));
		assertFalse(SettingService.isSecretKey("nginxPath"));
		assertFalse(SettingService.isSecretKey("sso_clientID"));
		assertFalse(SettingService.isSecretKey(null));
		assertFalse(SettingService.isSecretKey(""));
	}

	@Test
	void i18nKeysPresent() throws Exception {
		Pattern cjk = Pattern.compile("[\u4e00-\u9fff]");
		for (String suffix : new String[]{"", "_zh_TW", "_en_US"}) {
			Properties messages = new Properties();
			try (InputStream in = getClass().getResourceAsStream("/messages" + suffix + ".properties")) {
				assertNotNull(in);
				messages.load(in);
			}
			assertFalse(messages.stringPropertyNames().stream()
					.anyMatch(key -> key.startsWith("confStr.mail") && key.endsWith("KeyBlocked")));
			for (String key : Set.of("confStr.cmdTypeInvalid", "confStr.nginxPathInvalid", "confStr.subNameInvalid")) {
				String value = messages.getProperty(key);
				assertNotNull(value, key + suffix);
				if ("_en_US".equals(suffix)) {
					assertFalse(cjk.matcher(value).find(), key);
				}
			}
		}
	}
}
