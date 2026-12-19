package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import com.cym.model.Setting;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** E-656：語言快取屬於各自的 SettingService，set／remove 後立即反映。 */
class SettingServiceLangCacheTest {

	private static Setting langRow(String lang) {
		Setting row = new Setting();
		row.setKey("lang");
		row.setValue(lang);
		return row;
	}

	private static SettingService serviceWith(InMemorySqlHelper sql) {
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		return settings;
	}

	/** 直接寫資料列，不經 set，快取只會由 get 建立。 */
	private static SettingService serviceWithLang(String lang) {
		InMemorySqlHelper sql = new InMemorySqlHelper();
		sql.insertOrUpdate(langRow(lang));
		return serviceWith(sql);
	}

	@Test
	void separateServicesReadTheirOwnLang() {
		SettingService english = serviceWithLang("en_US");
		SettingService taiwan = serviceWithLang("zh_TW");
		assertEquals("en_US", english.get("lang"));
		assertEquals("zh_TW", taiwan.get("lang"));
		assertEquals("en_US", english.get("lang"));
	}

	@Test
	void setAfterGetTakesEffectImmediately() {
		SettingService settings = serviceWithLang("");
		assertEquals("", settings.get("lang"));
		settings.set("lang", "zh_TW");
		assertEquals("zh_TW", settings.get("lang"));
	}

	@Test
	void removeClearsTheCachedLang() {
		SettingService settings = serviceWithLang("en_US");
		assertEquals("en_US", settings.get("lang"));
		settings.remove("lang");
		assertNull(settings.get("lang"));
	}

	@Test
	void langIsServedFromCacheAfterFirstRead() {
		InMemorySqlHelper sql = new InMemorySqlHelper();
		Setting row = langRow("en_US");
		sql.insertOrUpdate(row);
		SettingService settings = serviceWith(sql);
		assertEquals("en_US", settings.get("lang"));
		row.setValue("zh_TW");
		assertEquals("en_US", settings.get("lang"));
	}

	@Test
	void otherKeysAreNotCachedAndDoNotTouchLang() {
		SettingService settings = serviceWithLang("en_US");
		assertEquals("en_US", settings.get("lang"));
		settings.set("nginxExe", "nginx");
		assertEquals("nginx", settings.get("nginxExe"));
		settings.remove("nginxExe");
		assertNull(settings.get("nginxExe"));
		assertEquals("en_US", settings.get("lang"));
	}
}
