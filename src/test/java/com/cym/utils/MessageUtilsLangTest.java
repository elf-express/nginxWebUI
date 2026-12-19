package com.cym.utils;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.config.ViewConfig;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;

import cn.hutool.core.util.ReflectUtil;

/** E-656：setting.lang 是未知值時，後端訊息回退預設語系，不可回空字串。 */
class MessageUtilsLangTest {
	private static final String KEY = "confStr.subNameInvalid";

	private MessageUtils messages;

	@BeforeEach
	void setUp() {
		messages = TestMessages.load();
	}

	@AfterEach
	void clearLang() {
		ViewConfig.lang = null;
	}

	/** 每次都用新的 SettingService 與資料庫，語言只來自這裡寫入的值。 */
	private String messageFor(String lang) {
		ViewConfig.lang = null;
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		settings.set("lang", lang);
		messages.setSettingService(settings);
		return messages.get(KEY);
	}

	@Test
	void unknownLangFallsBackToDefaultMessage() {
		String expected = messages.getProperties().getProperty(KEY);
		assertFalse(expected.isBlank());
		for (String lang : new String[] { "xx", "zh_CN", "en", "fr_FR" }) {
			assertEquals(expected, messageFor(lang), "lang=" + lang);
		}
	}

	@Test
	void emptyLangUsesDefaultMessage() {
		assertEquals(messages.getProperties().getProperty(KEY), messageFor(""));
	}

	@Test
	void supportedLangsKeepTheirOwnMessage() {
		String en = messages.getPropertiesEN().getProperty(KEY);
		String tw = messages.getPropertiesTW().getProperty(KEY);
		assertNotEquals(en, tw);
		assertEquals(en, messageFor("en_US"));
		assertEquals(tw, messageFor("zh_TW"));
	}
}
