package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import com.cym.model.Admin;
import com.cym.model.Server;
import com.cym.service.CrowdSecClient;
import com.cym.service.OperateLogService;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.service.WafAutoBanService;
import com.cym.service.WafEventSyncService;
import com.cym.sqlhelper.utils.WafSiteQuery;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.CrowdSecCredentials;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import cn.hutool.core.util.ReflectUtil;
import com.cym.model.WafEvent;
import com.cym.model.WafEventRule;
import com.cym.service.WafEventService;

/** 給畫面的事件列（欄位與規則）、篩選值只接受已知的類別與結果 */
class WafEventControllerTest {

	@Test
	void allSupportedLanguagesProvideSiteLimitMessage() throws Exception {
		for (String file : List.of("messages.properties", "messages_zh_TW.properties", "messages_en_US.properties")) {
			try (var in = getClass().getResourceAsStream("/" + file)) {
				assertNotNull(in, file);
				var messages = new java.util.Properties();
				messages.load(in);
				assertFalse(messages.getProperty("crowdsecGuardStr.wafSiteQueryLimit", "").isBlank(), file);
			}
		}
	}

	@Test
	void refusedSiteQueryReturnsEmptyRecordsAndNullableExactCount() {
		var controller = new WafEventController();
		ReflectUtil.setFieldValue(controller, "m", new MessageUtils() {
			@Override public String get(String key) { return "請縮小站台查詢範圍"; }
		});
		controller.serverService = new ServerService() {
			@Override public List<Server> getListByProxyType(String[] types) { return List.of(); }
		};
		for (Long known : new Long[]{null, 70_000L}) {
			controller.wafEventService = new WafEventService() {
				@Override public Result list(Query q, long now, List<Server> sites) {
					throw new WafSiteQuery.QueryLimit(known);
				}
			};
			var ctx = new com.cym.testsupport.FakeContext("/adminPage/crowdsecGuard/waf/events");
			var response = org.noear.solon.core.handle.Context.currentWith(ctx,
					() -> controller.events("target", null, null, null, 1, 22, 50));
			if (known == null) {
				assertTrue(ctx.getRendered());
				assertTrue(ctx.contentType().startsWith("application/json"));
				var body = org.noear.snack4.ONode.ofJson(ctx.outputText());
				assertFalse(body.get("success").getBoolean());
				assertEquals("WAF_SITE_QUERY_LIMIT", body.get("status").getString());
				assertEquals("請縮小站台查詢範圍", body.get("msg").getString());
				var json = body.get("obj");
				assertTrue(json.get("records").isArray());
				assertEquals(0, json.get("records").size());
				assertTrue(json.hasKey("count"));
				assertTrue(json.get("count").isNull());
			} else {
				assertFalse(ctx.getRendered());
				assertEquals("", ctx.outputText());
			}
			assertFalse(response.isSuccess());
			assertEquals("WAF_SITE_QUERY_LIMIT", response.getStatus());
			assertEquals("請縮小站台查詢範圍", response.getMsg());
			Map<?, ?> obj = (Map<?, ?>) response.getObj();
			assertTrue(obj.containsKey("count"));
			assertEquals(known, obj.get("count"));
			assertEquals(List.of(), obj.get("records"));
		}
	}

	/** 送出的 Query（翻頁參數已套預設與上限） */
	private static WafEventService.Query queryOf(Integer page, Integer limit) {
		List<WafEventService.Query> seen = new ArrayList<>();
		var controller = new WafEventController();
		controller.serverService = new ServerService() {
			@Override public List<Server> getListByProxyType(String[] types) { return List.of(); }
		};
		controller.wafEventService = new WafEventService() {
			@Override public Result list(Query q, long now, List<Server> sites) {
				seen.add(q);
				return new Result(List.of(), 0);
			}
		};
		assertTrue(controller.events(null, null, null, null, null, page, limit).isSuccess());
		assertEquals(1, seen.size());
		return seen.get(0);
	}

	@Test
	void eventsLimitDefaultsAndCaps() {
		assertEquals(20, queryOf(1, null).limit());
		assertEquals(20, queryOf(1, 0).limit());
		assertEquals(20, queryOf(1, -5).limit());
		assertEquals(200, queryOf(1, 500).limit());
		assertEquals(200, queryOf(1, 200).limit());
	}

	@Test
	void eventsPageDefaultsToOne() {
		assertEquals(1, queryOf(null, 20).page());
		assertEquals(1, queryOf(0, 20).page());
		assertEquals(1, queryOf(-5, 20).page());
		assertEquals(5, queryOf(5, 20).page());
	}

	/** 以 lang 語系送一次保留天數；設定的天數記進 saved */
	private static JsonResult retention(String days, String lang, List<Integer> saved) {
		var controller = new WafEventController() {
			@Override public Admin getAdmin() {
				Admin admin = new Admin();
				admin.setName("tester");
				return admin;
			}
		};
		MessageUtils messages = TestMessages.load();
		ReflectUtil.setFieldValue(messages, "settingService", new SettingService() {
			@Override public String get(String key) { return "lang".equals(key) ? lang : null; }
		});
		ReflectUtil.setFieldValue(controller, "m", messages);
		controller.wafEventSyncService = new WafEventSyncService() {
			@Override public void setRetentionDays(int n) { saved.add(n); }
		};
		controller.operateLogService = new OperateLogService() {
			@Override public void addLog(String before, String after, String adminName) { }
		};
		return controller.retention(days);
	}

	@Test
	void retentionRejectsOutOfRange() {
		Map<String, String> texts = Map.of("zh_CN", "保留天数须为 1 到 365 的整数", "zh_TW", "保留天數須為 1 到 365 的整數", "en_US",
				"Retention must be a whole number from 1 to 365");
		List<Integer> saved = new ArrayList<>();
		texts.forEach((lang, text) -> {
			for (String days : new String[] { "0", "366", "abc", "1.5", "" }) {
				JsonResult r = retention(days, lang, saved);
				assertFalse(r.isSuccess(), lang + " [" + days + "]");
				assertEquals(text, r.getMsg(), lang + " [" + days + "]");
			}
		});
		assertEquals(List.of(), saved);
	}

	@Test
	void retentionAcceptsTrimmedInteger() {
		List<Integer> saved = new ArrayList<>();
		assertTrue(retention(" 30 ", "zh_TW", saved).isSuccess());
		assertEquals(List.of(30), saved);
	}

	/** 三種 CrowdSec 連線資訊都有值（自動封鎖可用）；測試再拿掉其中一種 */
	private static Map<String, String> crowdSecEnv() {
		Map<String, String> env = new HashMap<>();
		env.put(CrowdSecCredentials.LAPI_URL_ENV, "http://crowdsec.example.test:8080");
		env.put(CrowdSecCredentials.MACHINE_PASSWORD_ENV, TestEnv.fixturePass("crowdsec-machine"));
		env.put(CrowdSecCredentials.KEY_ENV, TestEnv.fixturePass("crowdsec-bouncer"));
		return env;
	}

	/** 真的 WafAutoBanService、SettingService 與 CrowdSecClient（憑證讀 env）；設定存在記憶體，語系是 lang */
	private static WafEventController autoBanController(String lang, Map<String, String> env) {
		var settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		settings.set("lang", lang);
		var service = new WafAutoBanService();
		ReflectUtil.setFieldValue(service, "settingService", settings);
		var client = new CrowdSecClient();
		ReflectUtil.setFieldValue(client, "credentials", new CrowdSecCredentials(env::get, null));
		MessageUtils messages = TestMessages.load();
		messages.setSettingService(settings);

		var controller = new WafEventController() {
			@Override public Admin getAdmin() {
				Admin admin = new Admin();
				admin.setName("tester");
				return admin;
			}
		};
		ReflectUtil.setFieldValue(controller, "m", messages);
		controller.wafAutoBanService = service;
		controller.crowdSecClient = client;
		controller.operateLogService = new OperateLogService() {
			@Override public void addLog(String before, String after, String adminName) { }
		};
		return controller;
	}

	private static Map<String, Object> autoBanBody(boolean enabled, int windowMinutes, int threshold, int hours,
			boolean saved, boolean available) {
		return Map.of("enabled", enabled, "windowMinutes", windowMinutes, "threshold", threshold, "hours", hours, "saved",
				saved, "available", available);
	}

	private static void assertAutoBan(Map<String, Object> expected, WafEventController controller, String label) {
		JsonResult r = controller.autoBan();
		assertTrue(r.isSuccess(), label);
		assertEquals(expected, r.getObj(), label);
	}

	/** machine 憑證與 bouncer 金鑰都有才可用；不可用時設定照樣讀得到 */
	@Test
	void autoBanReportsAvailability() {
		assertAutoBan(autoBanBody(false, 10, 20, 4, false, true), autoBanController("zh_TW", crowdSecEnv()), "all set");
		for (String missing : List.of(CrowdSecCredentials.MACHINE_PASSWORD_ENV, CrowdSecCredentials.KEY_ENV,
				CrowdSecCredentials.LAPI_URL_ENV)) {
			Map<String, String> env = crowdSecEnv();
			env.remove(missing);
			var controller = autoBanController("zh_TW", env);
			assertEquals(CrowdSecCredentials.KEY_ENV.equals(missing), controller.crowdSecClient.isConfigured(), missing);
			assertAutoBan(autoBanBody(false, 10, 20, 4, false, false), controller, missing);
		}
	}

	/** 開與關都驗：0 與不是整數的值不存，訊息依語系；enabled 只有 true 算開 */
	@Test
	void autoBanSaveRejectsZeroInEveryLocale() {
		Map<String, String> texts = Map.of("zh_CN", "请输入大于 0 的整数", "zh_TW", "請輸入大於 0 的整數", "en_US",
				"Enter a whole number greater than 0");
		texts.forEach((lang, text) -> {
			MessageUtils bundle = TestMessages.load();
			String keyed = switch (lang) {
				case "zh_TW" -> bundle.getPropertiesTW().getProperty("crowdsecGuardStr.wafPositiveInteger", "");
				case "en_US" -> bundle.getPropertiesEN().getProperty("crowdsecGuardStr.wafPositiveInteger", "");
				default -> bundle.getProperties().getProperty("crowdsecGuardStr.wafPositiveInteger", "");
			};
			assertFalse(keyed.isBlank(), lang);
			assertEquals(text, keyed, lang);

			var controller = autoBanController(lang, crowdSecEnv());
			for (String off : new String[] { "false", "1", "on", "", null }) {
				assertTrue(controller.autoBanSave("true", "30", "5", "12").isSuccess(), lang);
				assertAutoBan(autoBanBody(true, 30, 5, 12, true, true), controller, lang);
				// 數字前後的空白不算錯；值與上一次不同，確認真的存了
				assertTrue(controller.autoBanSave(off, " 31 ", " 6", "13 ").isSuccess(), lang + " enabled=" + off);
				assertAutoBan(autoBanBody(false, 31, 6, 13, true, true), controller, lang + " enabled=" + off);
			}

			for (boolean old : new boolean[] { true, false }) {
				assertTrue(controller.autoBanSave(String.valueOf(old), "30", "5", "12").isSuccess(), lang);
				for (String enabled : new String[] { "true", "false" }) {
					for (String bad : new String[] { "0", "abc", "1.5", "", " ", "2147483648", null }) {
						// 另外兩欄都與舊值不同：只要存了任何一欄，再讀就會不同
						for (String[] row : new String[][] { { bad, "6", "24" }, { "60", bad, "24" }, { "60", "6", bad } }) {
							String label = lang + " old=" + old + " enabled=" + enabled + " " + Arrays.toString(row);
							JsonResult r = controller.autoBanSave(enabled, row[0], row[1], row[2]);
							assertFalse(r.isSuccess(), label);
							assertEquals(keyed, r.getMsg(), label);
							assertAutoBan(autoBanBody(old, 30, 5, 12, true, true), controller, label);
						}
					}
				}
			}
		});
	}

	@Test
	@SuppressWarnings("unchecked")
	void rowsCarryEventFieldsAndRulesButNotInternalKeys() {
		WafEvent e = new WafEvent();
		e.setId("10");
		e.setEventKey("198.51.100.9|GET|/.env|1792810217");
		e.setEventTime(1792810217000L);
		e.setIp("198.51.100.9");
		e.setIpKey("198.51.100.9");
		e.setCountry("TW");
		e.setHost("shop.example.test");
		e.setMethod("GET");
		e.setUri("/.env");
		e.setUserAgent("Mozilla/5.0");
		e.setRuleSource("crs,vpatch");
		e.setCategories(",vpatch,crs-lfi,");
		e.setAction("block");
		e.setMessage("Detect access to .env files");
		WafEventRule r = new WafEventRule();
		r.setEventId("10");
		r.setAlertId("1");
		r.setRuleName("crowdsecurity/vpatch-env-access");
		r.setRuleSource("vpatch");
		r.setCategory("vpatch");
		r.setMessage("Detect access to .env files");

		List<Map<String, Object>> rows = WafEventController.rows(List.of(new WafEventService.Row(e, List.of(r))));
		Map<String, Object> row = rows.get(0);
		assertEquals(List.of("id", "eventTime", "ip", "country", "host", "method", "uri", "userAgent", "ruleSource", "action",
				"message", "rules"), new ArrayList<>(row.keySet()));
		assertEquals(1792810217000L, row.get("eventTime"));
		assertEquals("block", row.get("action"));
		List<Map<String, Object>> rules = (List<Map<String, Object>>) row.get("rules");
		assertEquals(List.of("ruleName", "ruleSource", "category", "message"), new ArrayList<>(rules.get(0).keySet()));
		assertEquals("crowdsecurity/vpatch-env-access", rules.get(0).get("ruleName"));
	}

	@Test
	void onlyKnownCategoriesAndActionsBecomeFilters() {
		assertEquals("crs-sqli", WafEventController.knownCategory(" crs-sqli "));
		assertEquals("vpatch", WafEventController.knownCategory("vpatch"));
		assertNull(WafEventController.knownCategory("%"));
		assertNull(WafEventController.knownCategory(""));
		assertNull(WafEventController.knownCategory(null));
		assertEquals("log", WafEventController.knownAction(" log "));
		assertEquals("block", WafEventController.knownAction("block"));
		assertNull(WafEventController.knownAction("drop"));
		assertNull(WafEventController.knownAction(null));
	}
}
