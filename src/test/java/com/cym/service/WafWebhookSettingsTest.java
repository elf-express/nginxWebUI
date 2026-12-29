package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import com.cym.model.Setting;
import com.cym.testsupport.InMemorySqlHelper;

/** E-952：WAF Webhook 設定的預設值、儲存檢查、清掉冷卻與失敗紀錄 */
class WafWebhookSettingsTest {
	private static final String URL = "https://hooks.example.test/waf";

	private InMemorySqlHelper sql;
	private SettingService settings;
	private WafWebhookService service;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		settings = new SettingService();
		settings.sqlHelper = sql;
		service = new WafWebhookService();
		service.settingService = settings;
	}

	/** setting 表的全部內容 */
	private Map<String, String> stored() {
		return sql.findAll(Setting.class).stream().collect(Collectors.toMap(Setting::getKey, Setting::getValue));
	}

	/** 總長剛好 length 字的有效網址 */
	private static String urlOfLength(int length) {
		String prefix = "https://hooks.example.test/";
		return prefix + "a".repeat(length - prefix.length());
	}

	@Test
	void defaultsAreOffAndBlank() {
		assertEquals(new WafWebhookService.Settings(false, null, null, null, null, null, null), service.settings());
		assertEquals(Map.of(), stored());
	}

	static Stream<Arguments> invalidSaves() {
		return Stream.of( //
				Arguments.of("true", "ftp://x", "10", "25"), //
				Arguments.of("true", null, "10", "25"), //
				Arguments.of("true", "", "10", "25"), //
				Arguments.of("true", "   ", "10", "25"), //
				Arguments.of("true", urlOfLength(2049), "10", "25"), //
				Arguments.of("true", URL, "0", "25"), //
				Arguments.of("true", URL, "1441", "25"), //
				Arguments.of("true", URL, "1.5", "25"), //
				Arguments.of("true", URL, "abc", "25"), //
				Arguments.of("true", URL, "+5", "25"), //
				Arguments.of("true", URL, " ", "25"), //
				Arguments.of("true", URL, null, "25"), //
				Arguments.of("true", URL, "10", "0"), //
				Arguments.of("true", URL, "10", "1000001"), //
				Arguments.of("true", URL, "10", "99999999999999999999"), //
				Arguments.of("true", URL, "10", ""), //
				// 關閉時可以空白，填了仍要有效
				Arguments.of("false", "ftp://x", "10", "25"), //
				Arguments.of("false", URL, "1441", "25"), //
				Arguments.of("false", URL, "10", "0"), //
				Arguments.of("yes", URL, "10", "25"), //
				Arguments.of(null, URL, "10", "25"));
	}

	@ParameterizedTest
	@MethodSource("invalidSaves")
	void saveRejectsInvalidAndKeepsOldSettings(String enabled, String url, String windowMinutes, String threshold) {
		assertTrue(service.save("true", "https://old.example.test/hook", "30", "50"));
		settings.set(WafWebhookService.KEY_NOTIFIED_AT, "1798531200000");
		settings.set(WafWebhookService.KEY_FAILURE, "timeout");
		Map<String, String> before = stored();

		assertFalse(service.save(enabled, url, windowMinutes, threshold));

		assertEquals(before, stored());
	}

	@Test
	void saveAcceptsBoundaries() {
		String longest = urlOfLength(2048);
		assertTrue(service.save("true", "  " + longest + " ", "1", "1"));
		assertEquals(new WafWebhookService.Settings(true, longest, 1, 1, null, null, null), service.settings());

		assertTrue(service.save("true", URL, " 1440 ", "1000000"));
		assertEquals(new WafWebhookService.Settings(true, URL, 1440, 1_000_000, null, null, null), service.settings());

		assertTrue(service.save("false", URL, "10", "25"));
		assertEquals(new WafWebhookService.Settings(false, URL, 10, 25, null, null, null), service.settings());

		// 關閉且三欄空白：舊值一併移除，不留空字串
		assertTrue(service.save("false", " ", "", null));
		assertEquals(Map.of("crowdsecWafWebhookEnabled", "false"), stored());
	}

	@Test
	void saveClearsCooldownAndFailure() {
		settings.set("crowdsecWafWebhookNotifiedAt", "1798531200000");
		settings.set("crowdsecWafWebhookFailureAt", "1798531260000");
		settings.set("crowdsecWafWebhookFailure", "http");
		settings.set("crowdsecWafWebhookFailureStatus", "500");
		assertEquals(new WafWebhookService.Settings(false, null, null, null, 1798531260000L, "http", 500), service.settings());

		assertTrue(service.save("true", URL, "10", "25"));

		assertEquals(Map.of("crowdsecWafWebhookEnabled", "true", "crowdsecWafWebhookUrl", URL,
				"crowdsecWafWebhookWindowMinutes", "10", "crowdsecWafWebhookThreshold", "25"), stored());
	}

	@Test
	void toStringHidesUrl() {
		assertTrue(service.save("true", "https://hooks.example.test/waf?token=s3cr3t-token", "10", "25"));

		String text = service.settings().toString();

		assertFalse(text.contains("s3cr3t-token"), text);
		assertFalse(text.contains("hooks.example.test"), text);
		assertEquals("Settings[enabled=true, url=set, windowMinutes=10, threshold=25, lastFailureAt=null, lastFailure=null, httpStatus=null]",
				text);
	}
}
