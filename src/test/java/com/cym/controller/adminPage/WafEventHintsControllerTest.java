package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;
import java.util.function.Supplier;

import org.junit.jupiter.api.Test;

import com.cym.model.Server;
import com.cym.model.WafEvent;
import com.cym.model.WafEventRule;
import com.cym.service.CrowdSecClient;
import com.cym.service.ServerService;
import com.cym.service.WafEventService;
import com.cym.service.WafRuleCatalog.Catalog;
import com.cym.service.WafRuleCatalog.Rule;
import com.cym.service.WafTuningService;
import com.cym.testsupport.LogCapture;

import cn.hutool.json.JSONUtil;

/** WAF 事件處理提示的資料來源（E-947）：本機封鎖名單、規則目錄 */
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

	/** 查詢這些事件，回每筆事件的規則 */
	@SuppressWarnings("unchecked")
	private static List<List<Map<String, Object>>> rules(Supplier<Catalog> catalog, WafEventService.Row... rows) {
		WafEventController controller = new WafEventController();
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
		};
		controller.wafTuningService = new WafTuningService() {
			@Override
			public Catalog catalog() {
				return catalog.get();
			}
		};
		var response = controller.events(null, null, null, null, null, 1, 20);
		assertTrue(response.isSuccess());
		Map<String, Object> obj = (Map<String, Object>) response.getObj();
		assertEquals((long) rows.length, obj.get("count"));
		List<Map<String, Object>> records = (List<Map<String, Object>>) obj.get("records");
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
}
