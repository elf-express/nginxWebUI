package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.function.BiFunction;
import java.util.function.Predicate;
import java.util.function.Supplier;

import org.junit.jupiter.api.Test;
import org.noear.snack4.ONode;
import org.noear.solon.core.handle.Context;

import com.cym.model.Server;
import com.cym.model.WafEvent;
import com.cym.model.WafEventRule;
import com.cym.service.CrowdSecClient;
import com.cym.service.ServerService;
import com.cym.service.WafEventService;
import com.cym.service.WafRuleCatalog.Catalog;
import com.cym.service.WafRuleCatalog.Rule;
import com.cym.service.WafTuningService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.LogCapture;

import cn.hutool.json.JSONUtil;

/** WAF 事件處理提示（E-947）：本機封鎖名單、規則目錄，以及事件 API 的組裝 */
class WafEventHintsControllerTest {

	/** 名單只有這些 value 時的判斷 */
	private static Predicate<String> banned(String... values) {
		return WafEventController.bannedOf(JSONUtil.parseArray(
				List.of(values).stream().map(v -> JSONUtil.createObj().set("type", "ban").set("value", v)).toList()));
	}

	/** 讀本機名單時回 body 的結果（或丟它的例外） */
	private static WafEventController controller(boolean canRead, Supplier<String> body) {
		WafEventController controller = new WafEventController();
		controller.crowdSecClient = new CrowdSecClient() {
			@Override
			public boolean canRead() {
				return canRead;
			}

			@Override
			public String listBansRaw(boolean community) {
				assertFalse(community, "只讀本機名單");
				return body.get();
			}
		};
		return controller;
	}

	@Test
	void bannedMatchesSameIp() {
		Predicate<String> banned = banned("203.0.113.7", "2001:db8::7");
		assertTrue(banned.test("203.0.113.7"));
		assertTrue(banned.test("2001:db8:0:0:0:0:0:7"));
		assertFalse(banned.test("203.0.113.70"));
		assertFalse(banned.test("2001:db8:0:0:0:0:0:8"));
		assertFalse(banned().test("203.0.113.7"));

		// 經 readBanned 讀進來的也一樣；沒有可用 value 的項目略過，null 表示名單是空的
		Predicate<String> read = controller(true,
				() -> "[null,7,{},{\"value\":null},{\"value\":\"TW\"},{\"value\":\"203.0.113.7\"}]").readBanned();
		assertTrue(read.test("203.0.113.7"));
		assertFalse(read.test("203.0.113.8"));
		assertFalse(controller(true, () -> "null").readBanned().test("203.0.113.7"));
	}

	@Test
	void bannedCoversIpv4Range() {
		Predicate<String> banned = banned("198.51.100.0/24");
		assertTrue(banned.test("198.51.100.0"));
		assertTrue(banned.test("198.51.100.255"));
		assertFalse(banned.test("198.51.101.0"));
	}

	@Test
	void bannedCoversIpv6Range() {
		Predicate<String> banned = banned("2001:db8:1::/48");
		assertTrue(banned.test("2001:db8:1:ffff:0:0:0:24"));
		assertFalse(banned.test("2001:db8:2:0:0:0:0:24"));
		assertFalse(banned.test("198.51.100.24"));
	}

	/** 沒設定 bouncer 金鑰是固定狀態：不送請求，也不必每次開頁都記一行 */
	@Test
	void readBannedIsNullWhenBouncerKeyMissing() {
		try (LogCapture log = LogCapture.attach(WafEventController.class)) {
			assertNull(controller(false, () -> fail("不該讀名單")).readBanned());
			assertEquals(List.of(), log.messages());
		}
	}

	/** 連不上或回應不是名單：回 null，只記例外類別名稱，不含訊息 */
	@Test
	void readBannedIsNullWhenLapiUnreachable() {
		try (LogCapture log = LogCapture.attach(WafEventController.class)) {
			assertNull(controller(true, () -> {
				throw new CrowdSecClient.LapiUnavailableException("http://lapi.example.test:8080 key-123");
			}).readBanned());
			assertNull(controller(true, () -> "{\"message\":\"key-123\"}").readBanned());
			assertEquals(List.of("waf hints: ban list unreadable: LapiUnavailableException",
					"waf hints: ban list unreadable: IllegalStateException"), log.messages());
		}
	}

	private static final String PHPUNIT = "crowdsecurity/vpatch-CVE-2017-9841";
	private static final String ENV = "crowdsecurity/vpatch-env-access";

	/** 命中這些規則的一筆事件 */
	private static WafEventService.Row event(String... ruleNames) {
		WafEvent e = new WafEvent();
		e.setIp("198.51.100.9");
		e.setAction("block");
		return new WafEventService.Row(e, Arrays.stream(ruleNames).map(name -> {
			WafEventRule r = new WafEventRule();
			r.setRuleName(name);
			r.setMessage("m");
			return r;
		}).toList());
	}

	/** 讓 controller 查到這些事件；處理提示由 hints 決定 */
	private static WafEventController withEvents(WafEventController controller, Supplier<Catalog> catalog,
			BiFunction<List<WafEventService.Row>, Predicate<String>, List<List<String>>> hints, WafEventService.Row... rows) {
		controller.serverService = new ServerService() {
			@Override
			public List<Server> getListByProxyType(String[] types) {
				return List.of();
			}
		};
		controller.wafEventService = new WafEventService() {
			@Override
			public Result list(Query q, long now, List<Server> sites) {
				return new Result(List.of(rows), rows.length);
			}

			@Override
			public List<List<String>> hintsOf(List<Row> rows, Predicate<String> banned) {
				return hints.apply(rows, banned);
			}
		};
		controller.wafTuningService = new WafTuningService() {
			@Override
			public Catalog catalog() {
				return catalog.get();
			}
		};
		return controller;
	}

	/** 查詢成功的 obj */
	@SuppressWarnings("unchecked")
	private static Map<String, Object> query(WafEventController controller) {
		var response = controller.events(null, null, null, null, null, 1, 20);
		assertTrue(response.isSuccess());
		return (Map<String, Object>) response.getObj();
	}

	@SuppressWarnings("unchecked")
	private static List<Map<String, Object>> records(Map<String, Object> obj) {
		return (List<Map<String, Object>>) obj.get("records");
	}

	/** 查詢這些事件，回每筆事件的規則 */
	@SuppressWarnings("unchecked")
	private static List<List<Map<String, Object>>> rules(Supplier<Catalog> catalog, WafEventService.Row... rows) {
		Map<String, Object> obj = query(withEvents(controller(true, () -> "[]"), catalog,
				(list, banned) -> list.stream().map(r -> List.of("noAction")).toList(), rows));
		assertEquals((long) rows.length, obj.get("count"));
		List<Map<String, Object>> records = records(obj);
		assertEquals("198.51.100.9", records.get(0).get("ip"));
		return records.stream().map(r -> (List<Map<String, Object>>) r.get("rules")).toList();
	}

	private static void assertProduct(String product, List<String> cves, Map<String, Object> rule) {
		assertEquals(List.of("ruleName", "ruleSource", "category", "message", "product", "cves"), new ArrayList<>(rule.keySet()));
		assertEquals("m", rule.get("message"));
		assertEquals(product, rule.get("product"));
		assertEquals(cves, rule.get("cves"));
	}

	@Test
	void rulesCarryProductAndCves() {
		Catalog catalog = new Catalog(List.of(
				new Rule(PHPUNIT, "vpatch", "vpatch:PHPUnit", "PHPUnit - RCE", "", List.of("CVE-2017-9841")),
				new Rule(ENV, "vpatch", "vpatch:_other", "Generic .env access", "", null)), null, null);
		List<Integer> reads = new ArrayList<>();
		var rules = rules(() -> {
			reads.add(1);
			return catalog;
		}, event(PHPUNIT, ENV), event("crowdsecurity/vpatch-gone", PHPUNIT));
		assertProduct("PHPUnit", List.of("CVE-2017-9841"), rules.get(0).get(0));
		assertProduct(null, List.of(), rules.get(0).get(1));
		assertProduct(null, List.of(), rules.get(1).get(0));
		assertProduct("PHPUnit", List.of("CVE-2017-9841"), rules.get(1).get(1));
		assertEquals(1, reads.size(), "一次請求只讀一次目錄");
	}

	/** 目錄不在或讀取丟例外：事件照常回傳，log 只記例外類別名稱 */
	@Test
	void rulesWithoutCatalogHaveNullProduct() {
		try (LogCapture log = LogCapture.attach(WafEventController.class)) {
			assertProduct(null, List.of(), rules(() -> null, event(PHPUNIT)).get(0).get(0));
			assertEquals(List.of(), log.messages());
			assertProduct(null, List.of(), rules(() -> {
				throw new IllegalStateException("/home/secret-path");
			}, event(PHPUNIT)).get(0).get(0));
			assertEquals(List.of("waf hints: rule catalog unreadable: IllegalStateException"), log.messages());
		}
	}

	/** CRS 規則的說明就算有「 - 」也不是產品 */
	@Test
	void crsRulesHaveNullProduct() {
		Catalog catalog = new Catalog(
				List.of(new Rule("942100", "crs", "crs-sqli", "SQL Injection - libinjection", "", List.of("CVE-2000-0001"))), null, null);
		assertProduct(null, List.of(), rules(() -> catalog, event("942100")).get(0).get(0));
	}

	/** 只記錄的一筆事件 */
	private static WafEventService.Row logged(String ruleName) {
		WafEventService.Row row = event(ruleName);
		row.event().setAction("log");
		return row;
	}

	/** 每筆事件的 hints */
	private static List<Object> hints(Map<String, Object> obj) {
		return records(obj).stream().map(r -> r.get("hints")).toList();
	}

	/** 用真的 hintsOf：事件沒有時間就不查資料庫 */
	@Test
	void eventsAddHintsAndFlags() {
		WafEventService.Row blocked = event("942100");
		blocked.event().setIpKey("198.51.100.9");
		Map<String, Object> obj = query(
				withEvents(controller(true, () -> "[]"), () -> null, new WafEventService()::hintsOf, blocked, logged("942100")));
		assertEquals(List.of(List.of("noAction"), List.of("logged")), hints(obj));
		assertEquals(true, obj.get("hintsKnown"));
		assertEquals(true, obj.get("banStatusKnown"));

		// 讀到的名單有交給 hintsOf
		obj = query(withEvents(controller(true, () -> "[{\"value\":\"198.51.100.0/24\"}]"), () -> null,
				new WafEventService()::hintsOf, blocked));
		assertEquals(List.of(List.of("alreadyBanned")), hints(obj));
	}

	/** rows 與 IP 查詢共用：不帶提示、產品與 CVE */
	@Test
	@SuppressWarnings("unchecked")
	void eventsKeepRowsFields() {
		Map<String, Object> row = WafEventController.rows(List.of(event("942100"))).get(0);
		assertEquals(List.of("id", "eventTime", "ip", "country", "host", "method", "uri", "userAgent", "ruleSource", "action",
				"message", "rules"), new ArrayList<>(row.keySet()));
		assertEquals(List.of("ruleName", "ruleSource", "category", "message"),
				new ArrayList<>(((List<Map<String, Object>>) row.get("rules")).get(0).keySet()));
	}

	@Test
	void eventsWithoutBlocklistStillSucceed() {
		List<Predicate<String>> seen = new ArrayList<>();
		Map<String, Object> obj = query(withEvents(controller(false, () -> fail("不該讀名單")), () -> null, (list, banned) -> {
			seen.add(banned);
			return List.of(List.of("suggestBan"));
		}, event("942100")));
		assertEquals(false, obj.get("banStatusKnown"));
		assertEquals(true, obj.get("hintsKnown"));
		assertEquals(List.of(List.of("suggestBan")), hints(obj));
		assertEquals(1, seen.size());
		assertNull(seen.get(0));
	}

	/** 計數失敗：事件照常回傳、封鎖狀態不受影響，log 只記例外類別名稱 */
	@Test
	void eventsWithFailingCountsReturnEmptyHints() {
		try (LogCapture log = LogCapture.attach(WafEventController.class)) {
			Map<String, Object> obj = query(withEvents(controller(true, () -> "[]"), () -> null, (list, banned) -> {
				throw new IllegalStateException("select secret");
			}, event("942100"), logged("942100")));
			assertEquals(false, obj.get("hintsKnown"));
			assertEquals(true, obj.get("banStatusKnown"));
			assertEquals(List.of(List.of(), List.of()), hints(obj));
			assertEquals(2L, obj.get("count"));
			assertEquals(List.of("waf hints: counts unreadable: IllegalStateException"), log.messages());
		}
	}

	/** 框架預設省略 null；畫面要分得出「沒有產品」與「沒有這個欄位」 */
	@Test
	void eventsRenderNullProductKey() throws Throwable {
		WafEventController controller = withEvents(controller(true, () -> "[]"), () -> null,
				(list, banned) -> List.of(List.of("noAction")), event("942100"));
		FakeContext ctx = new FakeContext("/adminPage/crowdsecGuard/waf/events");
		Context.currentWith(ctx, () -> query(controller));
		assertTrue(ctx.getRendered());
		assertFalse(ctx.outputText().isEmpty());
		assertTrue(ctx.contentType().startsWith("application/json"));
		ONode body = ONode.ofJson(ctx.outputText());
		assertTrue(body.get("success").getBoolean());
		assertTrue(body.get("obj").get("hintsKnown").getBoolean());
		ONode record = body.get("obj").get("records").get(0);
		assertEquals("noAction", record.get("hints").get(0).getString());
		ONode rule = record.get("rules").get(0);
		assertTrue(rule.hasKey("product"));
		assertTrue(rule.get("product").isNull());
		assertTrue(rule.get("cves").isArray());
		assertEquals(0, rule.get("cves").size());
	}
}
