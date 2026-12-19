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

/** E-635：還原校驗新字串三語同步、CJK 以 Unicode 跳脫序列轉義、英文不含 CJK。 */
public class RestoreCheckI18nKeysTest {

	private static final String ZH = "messages.properties";
	private static final String TW = "messages_zh_TW.properties";
	private static final String EN = "messages_en_US.properties";
	private static final String[] FILES = { ZH, TW, EN };

	private static final String[] KEYS = { "bakStr.restoreCheckFail", "bakStr.restoreCheckSkipped" };

	// 順序對應 KEYS，逐字照 Spec。
	private static final String[][] EXPECTED = {
			{ "这份备份没有通过 nginx -t 校验，未还原：", "未设置 nginx 执行文件，这次还原没有做语法校验。" },
			{ "這份備份沒有通過 nginx -t 校驗，未還原：", "未設定 nginx 執行檔，這次還原沒有做語法校驗。" },
			{ "This backup did not pass nginx -t. Nothing was restored:",
					"The nginx executable is not set, so this restore was not syntax-checked." },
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
	void restoreCheckKeysMatchSpec() throws IOException {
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
				assertTrue(line.chars().noneMatch(c -> c >= 0x4E00 && c <= 0x9FFF), file + " -> " + key + " raw: " + line);
				assertTrue(line.contains("\\u"), file + " -> " + key + " raw: " + line);
				assertFalse(line.endsWith("\\"), file + " -> " + key + " raw: " + line);
			}
		}
	}
}
