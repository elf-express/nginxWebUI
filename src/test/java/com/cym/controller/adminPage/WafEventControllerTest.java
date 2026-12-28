package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import com.cym.model.Admin;
import com.cym.model.Server;
import com.cym.service.OperateLogService;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.service.WafEventSyncService;
import com.cym.sqlhelper.utils.WafSiteQuery;
import com.cym.testsupport.TestMessages;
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
