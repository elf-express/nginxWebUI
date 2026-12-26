package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;

import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;

/** E-769：登入加固新增的訊息鍵三份字典都要有。 */
class LoginSecurityMessagesTest {
	private static final List<String> NEW_KEYS = List.of("adminStr.nameInvalid");
	private static final Pattern CJK = Pattern.compile("[\\p{IsHan}\\u3000-\\u303F\\uFF00-\\uFFEF]");

	private final MessageUtils messages = TestMessages.load();

	@Test
	void newKeysInAllLocales() throws IOException {
		Map<String, Properties> dicts = Map.of("zh", messages.getProperties(), "zh_TW", messages.getPropertiesTW(),
				"en_US", messages.getPropertiesEN());
		for (String key : NEW_KEYS) {
			dicts.forEach((lang, dict) -> {
				String value = dict.getProperty(key);
				assertNotNull(value, lang + " 缺 " + key);
				assertFalse(value.isBlank(), lang + " 空值 " + key);
			});
			assertFalse(CJK.matcher(dicts.get("en_US").getProperty(key)).find(), "en 含 CJK：" + key);
		}

		// 直接看原始檔：Properties 讀進來後分不出 CJK 有沒有寫成跳脫
		List<String> raw = Files.readAllLines(Path.of("src/main/resources/messages_zh_TW.properties"), StandardCharsets.ISO_8859_1);
		for (String key : NEW_KEYS) {
			String line = raw.stream().filter(l -> l.startsWith(key + " ")).findFirst().orElseThrow();
			assertTrue(line.contains("\\u"), "zh_TW 沒有用 \\u 跳脫：" + key);
			assertTrue(line.chars().allMatch(c -> c < 128), "zh_TW 含非 ASCII：" + key);
		}
	}

	@Test
	void lockedKeyInAllLocales() throws IOException {
		String key = "loginStr.locked";
		Map.of("zh", messages.getProperties(), "zh_TW", messages.getPropertiesTW(), "en_US", messages.getPropertiesEN())
				.forEach((lang, dict) -> {
					String value = dict.getProperty(key);
					assertNotNull(value, lang + " 缺 " + key);
					assertTrue(value.contains("{0}"), lang + " 沒有分鐘數的位置：" + value);
				});
		assertFalse(CJK.matcher(messages.getPropertiesEN().getProperty(key)).find(), "en 含 CJK");

		String line = Files.readAllLines(Path.of("src/main/resources/messages_zh_TW.properties"), StandardCharsets.ISO_8859_1).stream()
				.filter(l -> l.startsWith(key + " ")).findFirst().orElseThrow();
		assertTrue(line.contains("\\u"), "zh_TW 沒有用 \\u 跳脫");
		assertTrue(line.chars().allMatch(c -> c < 128), "zh_TW 含非 ASCII");
	}
}
