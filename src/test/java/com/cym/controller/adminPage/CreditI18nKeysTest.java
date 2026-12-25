package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.InputStream;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Properties;

import org.junit.jupiter.api.Test;

/** E-603：loginStr.creditInvalid 三語都有，CJK 以 Unicode 跳脫序列轉義。 */
class CreditI18nKeysTest {
	private static final String KEY = "loginStr.creditInvalid";

	@Test
	void creditInvalidInThreeLocales() throws IOException {
		Map<String, String> expected = Map.of("messages.properties", "凭证无效或已过期", "messages_zh_TW.properties", "憑證無效或已過期",
				"messages_en_US.properties", "The credential is invalid or has expired");
		for (Map.Entry<String, String> entry : expected.entrySet()) {
			String file = entry.getKey();
			String raw;
			try (InputStream in = CreditI18nKeysTest.class.getClassLoader().getResourceAsStream(file)) {
				assertNotNull(in, file);
				raw = new String(in.readAllBytes(), StandardCharsets.ISO_8859_1);
			}
			Properties properties = new Properties();
			properties.load(new StringReader(raw));
			assertEquals(entry.getValue(), properties.getProperty(KEY), file);

			List<String> lines = raw.lines().filter(line -> line.matches("\\Q" + KEY + "\\E\\s*=.*")).toList();
			assertEquals(1, lines.size(), file);
			assertTrue(lines.get(0).chars().allMatch(c -> c < 128), file);
		}
	}
}
