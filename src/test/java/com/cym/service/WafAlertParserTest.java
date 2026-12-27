package com.cym.service;

import static com.cym.testsupport.WafAlertFixtures.*;
import static org.junit.jupiter.api.Assertions.*;

import java.time.Instant;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import cn.hutool.json.JSONObject;

/** LAPI alert → WAF 命中：只取 kind=waf、規則名稱與說明、站台去埠、in-band 判斷、CRS 分類 */
class WafAlertParserTest {
	private static final Instant AT = Instant.parse("2026-10-24T02:50:17Z");

	@Test
	void vpatchAlertIsInBandWithItsRuleAndRequestFields() {
		WafAlertParser.Batch b = WafAlertParser.parseBatch(array(vpatch(1, "198.51.100.9", AT, "Shop.Example.TEST:8443")));
		assertEquals(1, b.size());
		assertEquals(AT, b.oldest());
		WafAlertParser.Hit h = b.hits().get(0);
		assertEquals("1", h.alertId());
		assertEquals(AT, h.time());
		assertEquals("198.51.100.9", h.ip());
		assertEquals("shop.example.test", h.host());
		assertEquals("GET", h.method());
		assertEquals("/.env", h.uri());
		assertEquals(UA, h.userAgent());
		assertTrue(h.inBand());
		assertEquals(List.of(new WafAlertParser.Rule("crowdsecurity/vpatch-env-access", "vpatch", "vpatch", "Detect access to .env files")),
				h.rules());
	}

	@Test
	void crsAlertUsesMetaNamesAndSkipsInternalRules() {
		WafAlertParser.Hit h = WafAlertParser.parseBatch(array(crsSqli(3, "198.51.100.10", AT, "shop.example.test"))).hits().get(0);
		assertFalse(h.inBand());
		assertEquals(SQLI_URI, h.uri());
		assertEquals(List.of("942100", "942190"), h.rules().stream().map(WafAlertParser.Rule::name).toList());
		assertEquals("crs", h.rules().get(0).source());
		assertEquals("crs-sqli", h.rules().get(0).category());
		assertEquals("SQL Injection Attack Detected via libinjection", h.rules().get(0).message());
	}

	@Test
	void withoutMetaNamesFallsBackToEventRulesWithoutCrsInternals() {
		JSONObject a = crsLfi(2, "198.51.100.9", AT, "shop.example.test");
		a.set("meta", meta("method", list("GET")));
		WafAlertParser.Hit h = WafAlertParser.parseBatch(array(a)).hits().get(0);
		assertEquals(List.of("930130"), h.rules().stream().map(WafAlertParser.Rule::name).toList());
		assertEquals("crs-lfi", h.rules().get(0).category());
		// target_uri 不在 meta 時改用 events 的 uri
		assertEquals("/.env", h.uri());
		assertNull(h.userAgent());
	}

	@Test
	void nonWafAlertsAreSkippedButCountedForPagingAndOldest() {
		Instant older = AT.minusSeconds(120);
		WafAlertParser.Batch b = WafAlertParser.parseBatch(array(vpatch(5, "198.51.100.9", AT, "a.test"), scenario(4, "198.51.100.20", older)));
		assertEquals(2, b.size());
		assertEquals(1, b.hits().size());
		assertEquals(older, b.oldest());
	}

	@Test
	void badBodiesGiveEmptyBatches() {
		for (String body : new String[] { null, "", "null", "{}", "[1,\"x\"]" }) {
			WafAlertParser.Batch b = WafAlertParser.parseBatch(body);
			assertTrue(b.hits().isEmpty(), String.valueOf(body));
			assertNull(b.oldest());
		}
	}

	@Test
	void alertsWithoutIdIpTimeOrRulesAreSkipped() {
		JSONObject noIp = vpatch(1, "198.51.100.9", AT, "a.test");
		noIp.set("source", new JSONObject().set("scope", "Ip"));
		JSONObject badTime = vpatch(2, "198.51.100.9", AT, "a.test");
		badTime.set("created_at", "yesterday").set("start_at", "yesterday");
		JSONObject noRules = vpatch(3, "198.51.100.9", AT, "a.test");
		noRules.set("meta", meta("method", list("GET"))).set("events", new cn.hutool.json.JSONArray());
		assertTrue(WafAlertParser.parseBatch(array(noIp, badTime, noRules)).hits().isEmpty());
	}

	@Test
	void longUriIsCut() {
		String uri = "/" + "a".repeat(5000);
		JSONObject a = vpatch(1, "198.51.100.9", AT, "a.test");
		a.set("meta", meta("name", list("crowdsecurity/vpatch-env-access"), "target_uri", list(uri)));
		assertEquals(WafAlertParser.MAX_URI, WafAlertParser.parseBatch(array(a)).hits().get(0).uri().length());
	}

	@Test
	void hostDropsPortAndTrailingDot() {
		assertEquals("shop.example.test", WafAlertParser.hostOf("Shop.Example.Test.:8443"));
		assertEquals("2001:db8::1", WafAlertParser.hostOf("[2001:db8::1]:8443"));
		assertEquals("2001:db8::1", WafAlertParser.hostOf("2001:db8::1"));
		assertEquals("203.0.113.5", WafAlertParser.hostOf("203.0.113.5:80"));
		assertNull(WafAlertParser.hostOf(null));
		assertNull(WafAlertParser.hostOf("  "));
		assertNull(WafAlertParser.hostOf(":80"));
	}

	@Test
	void malformedAlertIsSkippedWithoutLosingTheRestOfThePage() {
		JSONObject sourceArray = vpatch(1, "198.51.100.9", AT, "a.test");
		sourceArray.set("source", new cn.hutool.json.JSONArray().put("x"));
		JSONObject metaString = vpatch(2, "198.51.100.9", AT, "a.test");
		metaString.set("meta", "oops");
		JSONObject badMetaValue = vpatch(3, "198.51.100.9", AT, "a.test");
		badMetaValue.set("meta", meta("name", "[}]"));
		JSONObject good = vpatch(4, "198.51.100.9", AT, "a.test");
		WafAlertParser.Batch b = WafAlertParser.parseBatch(array(sourceArray, metaString, badMetaValue, good));
		assertEquals(4, b.size());
		assertEquals(AT, b.oldest());
		assertEquals(List.of("4"), b.hits().stream().map(WafAlertParser.Hit::alertId).toList());
	}

	@Test
	void blankMetaNamesFallBackToEventRules() {
		JSONObject a = crsLfi(1, "198.51.100.9", AT, "a.test");
		a.set("meta", meta("name", list("")));
		a.set("events", new cn.hutool.json.JSONArray().put(event("native_rule:942100", "SQL Injection", "/x", "a.test")));
		WafAlertParser.Hit h = WafAlertParser.parseBatch(array(a)).hits().get(0);
		assertEquals(List.of("942100"), h.rules().stream().map(WafAlertParser.Rule::name).toList());
	}

	@Test
	void hostAndMethodAreCut() {
		JSONObject a = vpatch(1, "198.51.100.9", AT, "a".repeat(300) + ".test");
		a.set("meta", meta("name", list("crowdsecurity/vpatch-env-access"), "method", list("x".repeat(50))));
		WafAlertParser.Hit h = WafAlertParser.parseBatch(array(a)).hits().get(0);
		assertEquals(WafAlertParser.MAX_HOST, h.host().length());
		assertEquals(WafAlertParser.MAX_METHOD, h.method().length());
	}

	@Test
	void cutNeverSplitsSurrogatePairs() {
		JSONObject a = vpatch(1, "198.51.100.9", AT, "a.test");
		String head = "a".repeat(WafAlertParser.MAX_USER_AGENT - 1);
		a.set("meta", meta("name", list("crowdsecurity/vpatch-env-access"), "user_agent", list(head + "\uD83D\uDE00")));
		assertEquals(head, parseOne(a).userAgent());
		// emoji 剛好放得下時照留
		String fits = "a".repeat(WafAlertParser.MAX_USER_AGENT - 2) + "\uD83D\uDE00";
		a.set("meta", meta("name", list("crowdsecurity/vpatch-env-access"), "user_agent", list(fits + "tail")));
		assertEquals(fits, parseOne(a).userAgent());
	}

	@Test
	void cutHostDropsTrailingDot() {
		String label = "a".repeat(WafAlertParser.MAX_HOST - 1);
		assertEquals(label, parseOne(vpatch(1, "198.51.100.9", AT, label + "." + "b".repeat(10))).host());
		// 截完只剩點就當沒有 host
		assertNull(parseOne(vpatch(1, "198.51.100.9", AT, ".".repeat(WafAlertParser.MAX_HOST) + "b")).host());
	}

	@Test
	void hostOfOnlyDotsIsNull() {
		assertNull(WafAlertParser.hostOf("."));
		assertNull(WafAlertParser.hostOf(".."));
		assertNull(parseOne(vpatch(1, "198.51.100.9", AT, ".")).host());
	}

	@Test
	void malformedAlertLogsIdAndExceptionClassOnly() {
		JSONObject broken = vpatch(7702, "198.51.100.9", AT, "a.test");
		broken.set("meta", meta("name", "[}secret-meta]"));
		String page = array(vpatch(1, "198.51.100.9", AT, "a.test"), broken, vpatch(3, "198.51.100.9", AT, "a.test"));
		Logger logger = (Logger) LoggerFactory.getLogger(WafAlertParser.class);
		Level before = logger.getLevel();
		ListAppender<ILoggingEvent> appender = new ListAppender<>();
		appender.start();
		logger.addAppender(appender);
		logger.setLevel(Level.DEBUG);
		try {
			assertEquals(List.of("1", "3"),
					WafAlertParser.parseBatch(page).hits().stream().map(WafAlertParser.Hit::alertId).toList());
		} finally {
			logger.setLevel(before);
			logger.detachAppender(appender);
			appender.stop();
		}
		assertEquals(1, appender.list.size());
		ILoggingEvent e = appender.list.get(0);
		assertEquals(Level.DEBUG, e.getLevel());
		assertEquals("waf alert skipped: id=7702 (JSONException)", e.getFormattedMessage());
		// 例外本身的訊息會帶 meta 內容，不能一起記
		assertNull(e.getThrowableProxy());
	}

	@Test
	void userAgentAndMessageAreCut() {
		JSONObject a = alert(1, "waf", "WAF block: crowdsecurity/vpatch-env-access", "198.51.100.9", AT,
				meta("name", list("crowdsecurity/vpatch-env-access"), "user_agent", list("u".repeat(600))),
				event("crowdsecurity/vpatch-env-access", "m".repeat(600), "/.env", "a.test"));
		WafAlertParser.Hit h = parseOne(a);
		assertEquals("u".repeat(512), h.userAgent());
		assertEquals("m".repeat(500), h.rules().get(0).message());
	}

	@Test
	void ipv6SourceIsKept() {
		assertEquals("2001:db8::5", parseOne(vpatch(1, "2001:db8::5", AT, "a.test")).ip());
	}

	@Test
	void bracketedIpv6WithoutPort() {
		assertEquals("2001:db8::1", WafAlertParser.hostOf("[2001:db8::1]"));
		assertEquals("2001:db8::1", parseOne(vpatch(1, "198.51.100.9", AT, "[2001:db8::1]")).host());
	}

	@Test
	void firstEventWithTargetFqdnWins() {
		assertEquals("a.example.test", parseOne(twoEvents(
				event("native_rule:942100", "SQL Injection", "/x", "a.example.test"))).host());
	}

	@Test
	void laterEventFqdnUsedWhenFirstHasNone() {
		JSONObject noFqdn = new JSONObject().set("meta", meta("rule_name", "native_rule:942100", "uri", "/x"));
		assertEquals("b.example.test", parseOne(twoEvents(noFqdn)).host());
	}

	@Test
	void crsInternalRulesAreThoseOutsideTheAttackRange() {
		assertTrue(WafAlertParser.isCrsInternal("910999"));
		assertFalse(WafAlertParser.isCrsInternal("911000"));
		assertFalse(WafAlertParser.isCrsInternal("948999"));
		assertTrue(WafAlertParser.isCrsInternal("949000"));
		assertFalse(WafAlertParser.isCrsInternal("crowdsecurity/vpatch-env-access"));
	}

	@Test
	void crsCategoriesFollowTheFirstThreeDigits() {
		Map<String, String> expected = new java.util.LinkedHashMap<>();
		String[] pairs = { "911100", "crs-protocol", "913100", "crs-scanner", "920440", "crs-protocol", "921100",
				"crs-protocol", "922100", "crs-protocol", "930130", "crs-lfi", "931100", "crs-rfi", "932100", "crs-rce",
				"933100", "crs-php", "934100", "crs-generic", "941100", "crs-xss", "942100", "crs-sqli", "943100",
				"crs-session", "944100", "crs-java", "950100", "crs-other" };
		for (int i = 0; i < pairs.length; i += 2) {
			expected.put(pairs[i], pairs[i + 1]);
		}
		expected.forEach((rule, cat) -> assertEquals(cat, WafCategories.categoryOf(rule), rule));
		assertEquals("vpatch", WafCategories.categoryOf("crowdsecurity/vpatch-env-access"));
		assertEquals("crs", WafCategories.sourceOf("942100"));
		assertEquals("vpatch", WafCategories.sourceOf("crowdsecurity/vpatch-env-access"));
		assertTrue(WafCategories.ALL.containsAll(expected.values()));
		assertTrue(WafCategories.ALL.contains("vpatch"));
		assertEquals(WafCategories.ALL.size(), WafCategories.ALL.stream().distinct().count());
	}

	/** 兩個 events，第二個的 target_fqdn 固定是 b.example.test */
	private static JSONObject twoEvents(JSONObject first) {
		return alert(1, "waf", "WAF out-of-band match", "198.51.100.9", AT, meta("name", list("native_rule:942100")), first,
				event("native_rule:942190", "MSSQL", "/x", "b.example.test"));
	}

	private static WafAlertParser.Hit parseOne(JSONObject alert) {
		return WafAlertParser.parseBatch(array(alert)).hits().get(0);
	}
}
