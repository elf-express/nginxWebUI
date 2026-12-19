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
import java.util.stream.Stream;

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

	// Task 3 新增與修改的鍵，逐字照 Spec；順序簡中、繁中、英文。
	private static final String[] TASK3_KEYS = { "bakStr.noPrevious", "httpStr.paramNotExist", "confStr.replaceSuccess" };
	private static final String[][] TASK3_EXPECTED = {
			{ "没有更早的备份文件", "找不到这条参数，可能已被删除。", "替换成功，已将本次写入的内容存成备份" },
			{ "沒有更早的備份檔案", "找不到這筆參數，可能已被刪除。", "替換成功，已將本次寫入的內容存成備份" },
			{ "There is no earlier backup.", "This parameter no longer exists.",
					"Replaced. The content just written was saved as a backup." },
	};
	private static final String[] ALL_KEYS = Stream.concat(Arrays.stream(KEYS), Arrays.stream(TASK3_KEYS)).toArray(String[]::new);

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
	void noPreviousParamNotExistReplaceSuccessMatchSpec() throws IOException {
		for (int i = 0; i < FILES.length; i++) {
			Properties properties = load(FILES[i]);
			for (int j = 0; j < TASK3_KEYS.length; j++) {
				assertEquals(TASK3_EXPECTED[i][j], properties.getProperty(TASK3_KEYS[j]), FILES[i] + " -> " + TASK3_KEYS[j]);
			}
		}
	}

	@Test
	void englishValuesHaveNoCjk() throws IOException {
		Properties en = load(EN);
		for (String key : ALL_KEYS) {
			String value = en.getProperty(key);
			assertNotNull(value, key);
			assertTrue(value.chars().noneMatch(c -> c >= 0x4E00 && c <= 0x9FFF), key + ": " + value);
		}
	}

	@Test
	void cjkValuesAreEscaped() throws IOException {
		for (String file : Arrays.asList(ZH, TW)) {
			List<String> lines = Arrays.asList(rawFile(file).split("\\R"));
			for (String key : ALL_KEYS) {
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
