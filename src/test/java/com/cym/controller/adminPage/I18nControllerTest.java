package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.InputStream;
import java.util.Map;
import java.util.Properties;

import org.junit.jupiter.api.Test;

/**
 * SPA 用 i18n 字典（純函式）。
 */
public class I18nControllerTest {

	private static final String[] FILES = { "messages.properties", "messages_zh_TW.properties", "messages_en_US.properties" };

	private Properties load(String name) throws IOException {
		Properties properties = new Properties();
		try (InputStream in = getClass().getClassLoader().getResourceAsStream(name)) {
			properties.load(in);
		}
		return properties;
	}

	@Test
	void resolveLang_unknownFallsBackToZh() {
		assertEquals("zh", I18nController.resolveLang(null));
		assertEquals("zh", I18nController.resolveLang(""));
		assertEquals("zh", I18nController.resolveLang("ja"));
		assertEquals("zh_TW", I18nController.resolveLang("zh_TW"));
		assertEquals("en_US", I18nController.resolveLang("en_US"));
	}

	@Test
	void toMessages_keepsEveryKey() throws IOException {
		for (String file : FILES) {
			Properties properties = load(file);
			Map<String, String> messages = I18nController.toMessages(properties);
			assertEquals(properties.stringPropertyNames().size(), messages.size(), file);
			assertEquals(properties.getProperty("basicStr.add"), messages.get("basicStr.add"), file);
		}
	}

	/**
	 * common.html 把每個 key 輸出成 JS 的「前綴.名稱 = 值」；key 多一個點（a.b.c）會在執行時丟 TypeError，
	 * 後面所有 *Str 全域變數都不見，頁面上的 JS 文案整批變成 undefined。
	 */
	@Test
	void everyKeyIsPrefixDotName() throws IOException {
		for (String file : FILES) {
			for (String key : load(file).stringPropertyNames()) {
				assertTrue(key.matches("[A-Za-z_][A-Za-z0-9_]*\\.[A-Za-z_][A-Za-z0-9_]*"), file + ": " + key);
			}
		}
	}

	@Test
	void allLanguagesHaveSameKeys() throws IOException {
		Map<String, String> zh = I18nController.toMessages(load(FILES[0]));
		for (String file : FILES) {
			assertEquals(zh.keySet(), I18nController.toMessages(load(file)).keySet(), file);
		}
	}

	/** E-895: keys only the removed legacy pages used are gone; look-alike keys still in use stay. */
	@Test
	void legacyOnlyKeysAreGone() throws IOException {
		for (String file : FILES) {
			Properties properties = load(file);
			for (String key : new String[] { "commonStr.moduleList", "commonStr.selectTemplate", "loginStr.continue",
					"loginStr.error4", "loginStr.pause", "templateStr.noSelect", "upstreamStr.edit" }) {
				assertNull(properties.getProperty(key), file + ": " + key);
			}
			for (String key : new String[] { "certStr.error4", "remoteStr.noSelect", "upstreamStr.selectTemplateAsParam" }) {
				assertNotNull(properties.getProperty(key), file + ": " + key);
			}
		}
	}

	@Test
	void packFileInvalidMatchesSpec() throws IOException {
		assertEquals("\u6587\u4EF6\u8DEF\u5F84\u6570\u636E\u4E0D\u5408\u683C\uFF0C\u5DF2\u6574\u5305\u62D2\u7EDD\uFF0C\u6CA1\u6709\u5199\u5165\u4EFB\u4F55\u6570\u636E\uFF1A{0} \u7B2C {1} \u7B14\uFF0C\u5B57\u6BB5 {2}",
				load(FILES[0]).getProperty("exportStr.packFileInvalid"));
		assertEquals("\u6A94\u6848\u8DEF\u5F91\u8CC7\u6599\u4E0D\u5408\u683C\uFF0C\u5DF2\u6574\u5305\u62D2\u7D55\uFF0C\u6C92\u6709\u5BEB\u5165\u4EFB\u4F55\u8CC7\u6599\uFF1A{0} \u7B2C {1} \u7B46\uFF0C\u6B04\u4F4D {2}",
				load(FILES[1]).getProperty("exportStr.packFileInvalid"));
		String en = load(FILES[2]).getProperty("exportStr.packFileInvalid");
		assertEquals("Invalid file path data. The whole package was rejected and nothing was written: {0} item {1}, field {2}", en);
		assertTrue(en.chars().allMatch(c -> c < 0x2E80));
	}

	/** E-644: both keys exist in the three files with the exact texts of the spec. */
	@Test
	void packServerKeysMatchSpec() throws IOException {
		assertEquals("\u53CD\u5411\u4EE3\u7406\u6570\u636E\u4E0D\u5408\u683C\uFF0C\u5DF2\u6574\u5305\u62D2\u7EDD\uFF0C\u6CA1\u6709\u5199\u5165\u4EFB\u4F55\u6570\u636E\uFF1A{0} \u7B2C {1} \u7B14\uFF0C\u5B57\u6BB5 {2}",
				load(FILES[0]).getProperty("exportStr.packServerInvalid"));
		assertEquals("\u53CD\u5411\u4EE3\u7406\u6570\u636E\u4E0D\u5408\u683C\uFF0C\u5DF2\u6574\u5305\u62D2\u7EDD\uFF0C\u6CA1\u6709\u5199\u5165\u4EFB\u4F55\u6570\u636E\uFF1A{0} \u7F3A\u5C11\u3001\u4E0D\u662F\u6570\u7EC4\uFF0C\u6216\u4F7F\u7528\u4E86\u975E\u6807\u51C6\u7684\u952E\u540D",
				load(FILES[0]).getProperty("exportStr.packServerListInvalid"));
		assertEquals("\u53CD\u5411\u4EE3\u7406\u8CC7\u6599\u4E0D\u5408\u683C\uFF0C\u5DF2\u6574\u5305\u62D2\u7D55\uFF0C\u6C92\u6709\u5BEB\u5165\u4EFB\u4F55\u8CC7\u6599\uFF1A{0} \u7B2C {1} \u7B46\uFF0C\u6B04\u4F4D {2}",
				load(FILES[1]).getProperty("exportStr.packServerInvalid"));
		assertEquals("\u53CD\u5411\u4EE3\u7406\u8CC7\u6599\u4E0D\u5408\u683C\uFF0C\u5DF2\u6574\u5305\u62D2\u7D55\uFF0C\u6C92\u6709\u5BEB\u5165\u4EFB\u4F55\u8CC7\u6599\uFF1A{0} \u7F3A\u5C11\u3001\u4E0D\u662F\u9663\u5217\uFF0C\u6216\u4F7F\u7528\u4E86\u975E\u6A19\u6E96\u7684\u9375\u540D",
				load(FILES[1]).getProperty("exportStr.packServerListInvalid"));
		assertEquals("Invalid reverse proxy data. The whole package was rejected and nothing was written: {0} item {1}, field {2}",
				load(FILES[2]).getProperty("exportStr.packServerInvalid"));
		assertEquals("Invalid reverse proxy data. The whole package was rejected and nothing was written: {0} is missing, is not an array, or uses a non-standard key name",
				load(FILES[2]).getProperty("exportStr.packServerListInvalid"));
		for (String key : new String[] { "exportStr.packServerInvalid", "exportStr.packServerListInvalid" }) {
			assertTrue(load(FILES[2]).getProperty(key).chars().allMatch(c -> c < 0x2E80), key);
		}
	}

	@Test
	void configPagesReadOnlyMatchesSpec() throws IOException {
		assertEquals("\u67E5\u770B\u53C2\u6570\u6A21\u677F", load(FILES[0]).getProperty("templateStr.view"));
		assertEquals("\u4EC5\u53EF\u67E5\u770B\uFF1B\u65B0\u589E\u3001\u4FEE\u6539\u4E0E\u5220\u9664\u4EC5\u9650\u8D85\u7EA7\u7BA1\u7406\u5458", load(FILES[0]).getProperty("spaStr.readOnlyConfigPages"));
		assertEquals("\u6AA2\u8996\u53C3\u6578\u6A21\u677F", load(FILES[1]).getProperty("templateStr.view"));
		assertEquals("\u50C5\u53EF\u6AA2\u8996\uFF1B\u65B0\u589E\u3001\u4FEE\u6539\u8207\u522A\u9664\u9650\u8D85\u7D1A\u7BA1\u7406\u54E1", load(FILES[1]).getProperty("spaStr.readOnlyConfigPages"));
		assertEquals("View parameter template", load(FILES[2]).getProperty("templateStr.view"));
		assertEquals("View only. Adding, editing and deleting are limited to super administrators.", load(FILES[2]).getProperty("spaStr.readOnlyConfigPages"));
	}

	/** E-636: the read-only banner of the conf and http pages, exact texts of the spec. */
	@Test
	void readOnlyConfMatchesSpec() throws IOException {
		assertEquals("\u4EC5\u53EF\u67E5\u770B\uFF1B\u4FEE\u6539\u3001\u6267\u884C\u547D\u4EE4\u3001\u66FF\u6362\u3001\u91CD\u8F7D\u4E0E\u8FD8\u539F\u9650\u8D85\u7EA7\u7BA1\u7406\u5458", load(FILES[0]).getProperty("spaStr.readOnlyConf"));
		assertEquals("\u50C5\u53EF\u6AA2\u8996\uFF1B\u4FEE\u6539\u3001\u57F7\u884C\u6307\u4EE4\u3001\u66FF\u63DB\u3001\u91CD\u8F09\u8207\u9084\u539F\u9650\u8D85\u7D1A\u7BA1\u7406\u54E1", load(FILES[1]).getProperty("spaStr.readOnlyConf"));
		String en = load(FILES[2]).getProperty("spaStr.readOnlyConf");
		assertEquals("View only. Editing, running commands, replace, reload and restore are limited to super admins.", en);
		assertTrue(en.chars().allMatch(c -> c < 0x2E80));
	}
}
