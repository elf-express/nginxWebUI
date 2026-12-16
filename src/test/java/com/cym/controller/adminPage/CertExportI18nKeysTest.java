package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.Properties;

import org.junit.jupiter.api.Test;

/**
 * E-606 Task 5：新字串三語同步、CJK 以 Unicode 跳脫序列轉義、英文不含 CJK。
 * 同時守住 Task 2 / Task 3 加的兩把 key，避免後續改動把它們弄丟。
 */
public class CertExportI18nKeysTest {

	private static final String ZH = "messages.properties";
	private static final String TW = "messages_zh_TW.properties";
	private static final String EN = "messages_en_US.properties";
	private static final String[] FILES = { ZH, TW, EN };

	private static final String SECRET_SET = "certStr.secretSet";
	private static final String CLONE_INVALID = "certStr.cloneSourceInvalid";
	private static final String NO_PERMISSION = "exportStr.noPermission";
	private static final String[] KEYS = { SECRET_SET, CLONE_INVALID, NO_PERMISSION };

	// 順序對應 KEYS，逐字照 Spec「i18n」表。
	private static final String[][] EXPECTED = {
			{ "已设定，留空表示不变", "要复制的证书不存在", "只有超级管理员可以导出或导入配置数据" },
			{ "已設定，留空表示不變", "要複製的憑證不存在", "只有超級管理員可以匯出或匯入配置數據" },
			{ "Set; leave blank to keep", "The certificate to clone no longer exists.",
					"Only super administrators can export or import configuration data." },
	};

	private Properties load(String file) throws IOException {
		Properties properties = new Properties();
		try (InputStream in = getClass().getClassLoader().getResourceAsStream(file)) {
			assertNotNull(in, file);
			properties.load(new InputStreamReader(in, StandardCharsets.ISO_8859_1));
		}
		return properties;
	}

	private String rawFile(String file) throws IOException {
		try (InputStream in = getClass().getClassLoader().getResourceAsStream(file)) {
			assertNotNull(in, file);
			return new String(in.readAllBytes(), StandardCharsets.ISO_8859_1);
		}
	}

	@Test
	void newKeysExistInAllLocales() throws IOException {
		for (int i = 0; i < FILES.length; i++) {
			Properties properties = load(FILES[i]);
			for (int j = 0; j < KEYS.length; j++) {
				assertEquals(EXPECTED[i][j], properties.getProperty(KEYS[j]), FILES[i] + " -> " + KEYS[j]);
			}
		}
	}

	@Test
	void englishValuesHaveNoCjk() throws IOException {
		Properties en = load(EN);
		for (String key : KEYS) {
			String value = en.getProperty(key);
			assertNotNull(value, key);
			assertTrue(value.chars().noneMatch(c -> c >= 0x4E00 && c <= 0x9FFF), key + ": " + value);
		}
	}

	@Test
	void cjkValuesAreEscaped() throws IOException {
		for (String file : Arrays.asList(ZH, TW)) {
			List<String> lines = Arrays.asList(rawFile(file).split("\\R"));
			for (String key : KEYS) {
				String line = lines.stream()
						.filter(l -> l.startsWith(key + "=") || l.startsWith(key + " "))
						.findFirst().orElse(null);
				assertNotNull(line, file + " -> " + key);
				assertTrue(line.chars().allMatch(c -> c < 128), file + " -> " + key + " raw: " + line);
				assertTrue(line.contains("\\u"), file + " -> " + key + " raw: " + line);
				assertFalse(line.endsWith("\\"), file + " -> " + key + " raw: " + line);
			}
		}
	}
}
