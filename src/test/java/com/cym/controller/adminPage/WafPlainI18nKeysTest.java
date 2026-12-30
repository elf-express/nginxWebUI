package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertAll;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;

/**
 * E-949 Task 2：WAF 白話文案（E-863 文案表 A 組）的 82 個新鍵，三份 properties 都要有。
 * 鍵名逐一列出，選錯一個鍵時即使總數相同也會失敗。
 */
public class WafPlainI18nKeysTest {

	private static final String ZH = "messages.properties";
	private static final String TW = "messages_zh_TW.properties";
	private static final String EN = "messages_en_US.properties";
	private static final String[] FILES = { ZH, EN, TW };

	private static final Pattern PLACEHOLDER = Pattern.compile("\\{(\\d+)\\}");

	private static final String[] KEYS = {
			"commonStr.wafRetry",
			"crowdsecGuardStr.wafAlreadyBanned",
			"crowdsecGuardStr.wafAlreadyBannedHint",
			"crowdsecGuardStr.wafBanStatusUnknown",
			"crowdsecGuardStr.wafCollapseEvent",
			"crowdsecGuardStr.wafExpandEvent",
			"crowdsecGuardStr.wafExplanation",
			"crowdsecGuardStr.wafFalsePositive",
			"crowdsecGuardStr.wafFalsePositiveHint",
			"crowdsecGuardStr.wafHandling",
			"crowdsecGuardStr.wafHandlingUnknown",
			"crowdsecGuardStr.wafListEmpty",
			"crowdsecGuardStr.wafListError",
			"crowdsecGuardStr.wafListLoading",
			"crowdsecGuardStr.wafListRecovered",
			"crowdsecGuardStr.wafLogged",
			"crowdsecGuardStr.wafLoggedHint",
			"crowdsecGuardStr.wafLookupIp",
			"crowdsecGuardStr.wafMoreRuleOne",
			"crowdsecGuardStr.wafMoreRules",
			"crowdsecGuardStr.wafNoAction",
			"crowdsecGuardStr.wafNoActionHint",
			"crowdsecGuardStr.wafSuggestBan",
			"crowdsecGuardStr.wafSuggestBanHint",
			"crowdsecWafStr.collapseCategory",
			"crowdsecWafStr.expandCategory",
			"crowdsecWafStr.originalDescription",
			"crowdsecWafStr.originalEnglish",
			"crowdsecWafStr.originalEnglishRule",
			"crowdsecWafStr.originalMessage",
			"crowdsecWafStr.originalMissing",
			"crowdsecWafStr.originalName",
			"crowdsecWafStr.plainCatCrsGeneric",
			"crowdsecWafStr.plainCatCrsGenericHelp",
			"crowdsecWafStr.plainCatCrsGenericRule",
			"crowdsecWafStr.plainCatCrsJava",
			"crowdsecWafStr.plainCatCrsJavaHelp",
			"crowdsecWafStr.plainCatCrsJavaRule",
			"crowdsecWafStr.plainCatCrsLfi",
			"crowdsecWafStr.plainCatCrsLfiHelp",
			"crowdsecWafStr.plainCatCrsLfiRule",
			"crowdsecWafStr.plainCatCrsOther",
			"crowdsecWafStr.plainCatCrsOtherHelp",
			"crowdsecWafStr.plainCatCrsOtherRule",
			"crowdsecWafStr.plainCatCrsPhp",
			"crowdsecWafStr.plainCatCrsPhpHelp",
			"crowdsecWafStr.plainCatCrsPhpRule",
			"crowdsecWafStr.plainCatCrsProtocol",
			"crowdsecWafStr.plainCatCrsProtocolHelp",
			"crowdsecWafStr.plainCatCrsProtocolRule",
			"crowdsecWafStr.plainCatCrsRce",
			"crowdsecWafStr.plainCatCrsRceHelp",
			"crowdsecWafStr.plainCatCrsRceRule",
			"crowdsecWafStr.plainCatCrsRfi",
			"crowdsecWafStr.plainCatCrsRfiHelp",
			"crowdsecWafStr.plainCatCrsRfiRule",
			"crowdsecWafStr.plainCatCrsScanner",
			"crowdsecWafStr.plainCatCrsScannerHelp",
			"crowdsecWafStr.plainCatCrsScannerRule",
			"crowdsecWafStr.plainCatCrsSession",
			"crowdsecWafStr.plainCatCrsSessionHelp",
			"crowdsecWafStr.plainCatCrsSessionRule",
			"crowdsecWafStr.plainCatCrsSqli",
			"crowdsecWafStr.plainCatCrsSqliHelp",
			"crowdsecWafStr.plainCatCrsSqliRule",
			"crowdsecWafStr.plainCatCrsXss",
			"crowdsecWafStr.plainCatCrsXssHelp",
			"crowdsecWafStr.plainCatCrsXssRule",
			"crowdsecWafStr.plainCatVpatch",
			"crowdsecWafStr.plainCatVpatchHelp",
			"crowdsecWafStr.plainFamilyTitle",
			"crowdsecWafStr.plainListEmpty",
			"crowdsecWafStr.plainListError",
			"crowdsecWafStr.plainListLoading",
			"crowdsecWafStr.plainListRecovered",
			"crowdsecWafStr.plainNoRule",
			"crowdsecWafStr.plainTextWithCve",
			"crowdsecWafStr.plainTextWithProduct",
			"crowdsecWafStr.plainTextWithProductCve",
			"crowdsecWafStr.plainTitleWithProduct",
			"crowdsecWafStr.plainUnknown",
			"crowdsecWafStr.plainUnknownTitle" };

	// 順序對應 FILES（簡中、en_US、zh_TW），值取自 dff1e58a；短版另用 wafLookupIp，這個鍵不改。
	private static final String[] LOOKUP_THIS_EXPECTED = { "查这个 IP", "Look up", "查這個 IP" };

	private Properties load(String file) throws IOException {
		Properties properties = new Properties();
		try (InputStreamReader reader = open(file)) {
			properties.load(reader);
		}
		return properties;
	}

	private InputStreamReader open(String file) {
		InputStream in = getClass().getClassLoader().getResourceAsStream(file);
		assertNotNull(in, file);
		return new InputStreamReader(in, StandardCharsets.ISO_8859_1);
	}

	// Properties 會吃掉重複的鍵，所以另外看實體行
	private Map<String, List<String>> linesByKey(String file) throws IOException {
		Map<String, List<String>> lines = new TreeMap<>();
		try (BufferedReader reader = new BufferedReader(open(file))) {
			String line;
			while ((line = reader.readLine()) != null) {
				int separator = line.indexOf('=');
				if (separator > 0) {
					lines.computeIfAbsent(line.substring(0, separator).trim(), key -> new ArrayList<>()).add(line);
				}
			}
		}
		return lines;
	}

	@Test
	void allKeysExistInThreeLocales() throws IOException {
		List<Executable> checks = new ArrayList<>();
		for (String file : FILES) {
			Properties properties = load(file);
			Map<String, List<String>> lines = linesByKey(file);
			for (String key : KEYS) {
				String name = file + " -> " + key;
				checks.add(() -> {
					assertNotNull(properties.getProperty(key), name);
					assertFalse(properties.getProperty(key).isBlank(), name);
					assertEquals(1, lines.get(key).size(), name + " 行數");
					assertTrue(lines.get(key).get(0).chars().allMatch(c -> c < 128), name + " 含非 ASCII 字元");
				});
			}
		}
		// 一次列出所有缺漏，不停在第一個
		assertAll(checks);
	}

	@Test
	void placeholdersMatchAcrossLocales() throws IOException {
		Properties reference = load(EN);
		List<Executable> checks = new ArrayList<>();
		for (String file : FILES) {
			Properties properties = load(file);
			for (String key : KEYS) {
				checks.add(() -> assertEquals(placeholders(reference, EN, key), placeholders(properties, file, key),
						file + " -> " + key));
			}
		}
		assertAll(checks);
	}

	@Test
	void legacyKeysUnchanged() throws IOException {
		for (int i = 0; i < FILES.length; i++) {
			assertEquals(LOOKUP_THIS_EXPECTED[i], load(FILES[i]).getProperty("crowdsecGuardStr.lookupThis"), FILES[i]);
		}
	}

	// 參數索引 -> 出現次數
	private static Map<String, Integer> placeholders(Properties properties, String file, String key) {
		String value = properties.getProperty(key);
		assertNotNull(value, file + " -> " + key);
		Map<String, Integer> counts = new TreeMap<>();
		Matcher matcher = PLACEHOLDER.matcher(value);
		while (matcher.find()) {
			counts.merge(matcher.group(1), 1, Integer::sum);
		}
		return counts;
	}
}
