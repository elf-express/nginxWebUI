package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertAll;
import static org.junit.jupiter.api.Assertions.assertEquals;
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

/** E-627：登入頁的台灣用語、英文文案，以及三份字典都要有的新鍵。 */
class LoginMessagesTest {
	private static final List<String> NEW_KEYS = List.of("loginStr.showPass", "loginStr.ssoLogin", "loginStr.step2");
	private static final Pattern CJK = Pattern.compile("[\\p{IsHan}\\u3000-\\u303F\\uFF00-\\uFFEF]");
	/** 01-login.spec.js 判斷「帳密錯誤」提示用的同一條正規式 */
	private static final Pattern E2E_BAD_LOGIN = Pattern.compile("密碼錯誤|密码错误|用戶名密碼錯誤|用户名密码错误");

	private final MessageUtils messages = TestMessages.load();

	private static void assertWording(Properties dict, Map<String, String> expected) {
		assertAll(expected.entrySet().stream()
				.map(e -> () -> assertEquals(e.getValue(), dict.getProperty("loginStr." + e.getKey()), e.getKey())));
	}

	@Test
	void zhTwLoginWording() {
		Properties tw = messages.getPropertiesTW();
		assertWording(tw, Map.ofEntries(
				Map.entry("name", "帳號"),
				Map.entry("error1", "帳號未填寫"),
				Map.entry("backError2", "帳號或密碼錯誤"),
				Map.entry("backError5", "帳號不存在"),
				Map.entry("remember", "記住我"),
				Map.entry("authCode", "兩步驟驗證碼"),
				Map.entry("backError6", "兩步驟驗證碼不正確"),
				Map.entry("googleAuth", "Google 兩步驟驗證"),
				Map.entry("remoteError", "無法連線到遠端服務"),
				Map.entry("repeatPass", "再次輸入密碼"),
				Map.entry("error4", "密碼複雜度太低")));
		assertTrue(E2E_BAD_LOGIN.matcher(tw.getProperty("loginStr.backError2")).find(), "01-login 的正規式比得到");
	}

	@Test
	void enLoginWording() {
		assertWording(messages.getPropertiesEN(), Map.of(
				"backError2", "Incorrect username or password.",
				"remember", "Remember me",
				"repeatPass", "Confirm password",
				"error4", "The password is not complex enough.",
				"tips", "The password must be at least 8 characters and include uppercase letters, lowercase letters, and numbers."));
	}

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
}
