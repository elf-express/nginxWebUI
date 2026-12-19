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

/** E-629：監聽埠上限與匯入結果的新字串，三語同步、CJK 以 Unicode 跳脫序列轉義、英文不含 CJK。 */
public class ServerListenImportI18nKeysTest {

	private static final String ZH = "messages.properties";
	private static final String TW = "messages_zh_TW.properties";
	private static final String EN = "messages_en_US.properties";
	private static final String[] FILES = { ZH, TW, EN };

	private static final String[] KEYS = { "serverStr.listenTooMany", "serverStr.importResult" };

	// 順序對應 KEYS，逐字照 Plan 的 i18n 表。
	private static final String[][] EXPECTED = {
			{ "监听端口展开后超过 4096 个，请缩小范围", "导入 {0} 个，跳过 {1} 个（重复 {2}、字段不合格 {3}），未导入的 listen {4} 个" },
			{ "監聽埠展開後超過 4096 個，請縮小範圍", "匯入 {0} 個，略過 {1} 個（重複 {2}、欄位不合格 {3}），未匯入的 listen {4} 個" },
			{ "The listen ports expand to more than 4096 ports. Use a smaller range.",
					"Imported {0}, skipped {1} ({2} duplicate, {3} invalid); {4} listen directive(s) not imported" },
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
				String actual = properties.getProperty(KEYS[j]);
				assertEquals(EXPECTED[i][j], actual, FILES[i] + " -> " + KEYS[j]);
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
