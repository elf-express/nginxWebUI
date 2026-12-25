package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.InputStream;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Properties;

import org.junit.jupiter.api.Test;

/** E-617：憑證端點的新字串三語同步、CJK 以 Unicode 跳脫序列轉義、英文不含 CJK。 */
class CertPemI18nKeysTest {
	private static final String KEY = "certStr.invalidPemKey";

	private static String rawFile(String file) throws IOException {
		try (InputStream in = CertPemI18nKeysTest.class.getClassLoader().getResourceAsStream(file)) {
			assertNotNull(in, file);
			return new String(in.readAllBytes(), StandardCharsets.ISO_8859_1);
		}
	}

	private static String value(String file, String key) throws IOException {
		Properties properties = new Properties();
		properties.load(new StringReader(rawFile(file)));
		return properties.getProperty(key);
	}

	@Test
	void invalidPemKeyInAllLocales() throws IOException {
		for (String file : List.of("messages.properties", "messages_zh_TW.properties")) {
			String value = value(file, KEY);
			assertNotNull(value, file);
			assertTrue(value.contains("PEM") && value.contains("1 MiB"), file + ": " + value);
			String line = rawFile(file).lines().filter(l -> l.matches("\\Q" + KEY + "\\E\\s*=.*")).findFirst().orElse(null);
			assertNotNull(line, file);
			assertTrue(line.contains("\\u"), line);
			assertTrue(line.chars().allMatch(c -> c < 128), line);
			assertFalse(line.endsWith("\\"), line);
		}
		String english = value("messages_en_US.properties", KEY);
		assertNotNull(english);
		assertTrue(english.contains("PEM") && english.contains("1 MiB"), english);
		assertTrue(english.chars().allMatch(c -> c < 128), english);
	}

	/** 網域提示的例子是 domain.com；簡中原本寫成 domain.con */
	@Test
	void supportTypoFixed() throws IOException {
		for (String file : List.of("messages.properties", "messages_zh_TW.properties", "messages_en_US.properties")) {
			String value = value(file, "certStr.support");
			assertNotNull(value, file);
			assertFalse(value.contains("domain.con"), file + ": " + value);
		}
		assertTrue(value("messages.properties", "certStr.support").contains("*.domain.com"));
	}
}
