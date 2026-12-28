package com.cym.service;

import static com.cym.testsupport.WafAlertFixtures.*;
import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.atomic.AtomicInteger;
import java.time.Instant;
import org.junit.jupiter.api.io.TempDir;
import com.cym.testsupport.LogCapture;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;

import com.cym.config.SQLConstants;
import com.cym.model.Server;
import com.cym.model.WafEvent;
import com.cym.model.WafEventRule;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.bean.Sort.Direction;
import com.cym.sqlhelper.config.DataSourceEmbed;
import com.cym.sqlhelper.utils.JdbcTemplate;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.sqlhelper.utils.SqlUtils;
import com.cym.sqlhelper.utils.TableUtils;
import com.cym.testsupport.InMemorySqlHelper;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;

/** WAF 事件存入（合併、去重、結果）、查詢（站台、類別、結果、IP、期間、分頁）、最近事件與清理 */
class WafEventServiceTest {
	private static final Instant AT = Instant.parse("2026-10-24T02:50:17Z");
	private static final long NOW = AT.plusSeconds(60).toEpochMilli();
	private static final String SHOP = "shop.example.test:8443";
	private static final String BLOG = "blog.example.test";

	private InMemorySqlHelper sql;
	private WafEventService service;
	private final List<Server> servers = new ArrayList<>();

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		service = new WafEventService();
		service.sqlHelper = sql;
		service.countryOf = ip -> "TW";

		service.limitedEvents = (c, sort, limit) -> {
			Page<WafEvent> page = new Page<>();
			page.setCurr(1);
			page.setLimit(limit);
			@SuppressWarnings("unchecked")
			List<WafEvent> rows = sql.findPage(c, sort, page, WafEvent.class).getRecords();
			return rows;
		};
		servers.clear();
		server("s-shop", "shop.example.test");
		server("s-blog", "blog.example.test");
	}

	private void server(String id, String name) {
		Server s = new Server();
		s.setId(id);
		s.setServerName(name);
		s.setProxyType(0);
		s.setEnable(true);
		s.setDef(0);
		s.setListen("80");
		servers.add(s);
	}

	private static List<WafAlertParser.Hit> hits(String body) {
		return WafAlertParser.parseBatch(body).hits();
	}

	private WafEventService.Result list(String serverId, String category, String action, String ip, Integer days) {
		return service.list(new WafEventService.Query(serverId, category, action, ip, days, 1, 20), NOW, servers);
	}

	private void seed() {
		service.store(hits(array(vpatch(1, "198.51.100.9", AT, SHOP), crsLfi(2, "198.51.100.9", AT, SHOP),
				crsSqli(3, "198.51.100.10", AT.minusSeconds(30), BLOG))));
	}

	@Test
	void storeReadsTheRuleSettingsOnlyWhenThereAreNewAlerts() {
		int[] reads = { 0 };
		service.wafTuningService = new WafTuningService() {
			@Override
			public Map<String, String> effectiveActions() {
				reads[0]++;
				return Map.of();
			}
		};
		assertEquals(0, service.store(List.of()));
		assertEquals(0, reads[0]);
		seed();
		assertEquals(1, reads[0]);
		// 同一批 alert 再同步一次：全部已存過，不再讀設定
		service.store(hits(array(vpatch(1, "198.51.100.9", AT, SHOP), crsLfi(2, "198.51.100.9", AT, SHOP),
				crsSqli(3, "198.51.100.10", AT.minusSeconds(30), BLOG))));
		assertEquals(1, reads[0]);
	}

	@Test
	void vpatchAndCrsAlertsOfOneRequestBecomeOneBlockedEvent() {
		int added = service.store(hits(array(vpatch(1, "198.51.100.9", AT, SHOP), crsLfi(2, "198.51.100.9", AT, SHOP))));
		assertEquals(1, added);
		List<WafEvent> events = sql.findAll(WafEvent.class);
		assertEquals(1, events.size());
		WafEvent e = events.get(0);
		assertEquals(AT.toEpochMilli(), e.getEventTime());
		assertEquals("198.51.100.9", e.getIp());
		assertEquals("198.51.100.9", e.getIpKey());
		assertEquals("TW", e.getCountry());
		assertEquals("shop.example.test", e.getHost());
		assertEquals("GET", e.getMethod());
		assertEquals("/.env", e.getUri());
		assertEquals(UA, e.getUserAgent());
		assertEquals("crs,vpatch", e.getRuleSource());
		assertEquals(",vpatch,crs-lfi,", e.getCategories());
		assertEquals(WafEventService.ACTION_BLOCK, e.getAction());
		assertEquals("Detect access to .env files", e.getMessage());
		List<WafEventRule> rules = sql.findAll(WafEventRule.class);
		assertEquals(List.of("crowdsecurity/vpatch-env-access", "930130"), rules.stream().map(WafEventRule::getRuleName).toList());
		long sec = AT.getEpochSecond();
		assertEquals(List.of("1@" + sec, "2@" + sec), rules.stream().map(WafEventRule::getAlertId).toList());
		assertTrue(rules.stream().allMatch(r -> e.getId().equals(r.getEventId()) && AT.toEpochMilli() == r.getEventTime()));
	}

	private static WafEvent mergeInto(WafEvent e, JSONObject alert, Map<String, String> effective) {
		for (WafAlertParser.Hit h : hits(array(alert))) {
			WafEventService.merge(e, h, effective);
		}
		return e;
	}

	@Test
	void vpatchSetToLogOnlyGivesALoggedEvent() {
		WafEvent e = mergeInto(new WafEvent(), vpatch(1, "198.51.100.9", AT, SHOP), Map.of("crowdsecurity/vpatch-env-access", "log"));
		assertEquals(WafEventService.ACTION_LOG, e.getAction());
	}

	@Test
	void vpatchMissingFromOrBlockedInTheSettingsGivesABlockedEvent() {
		assertEquals(WafEventService.ACTION_BLOCK, mergeInto(new WafEvent(), vpatch(1, "198.51.100.9", AT, SHOP), Map.of()).getAction());
		assertEquals(WafEventService.ACTION_BLOCK,
				mergeInto(new WafEvent(), vpatch(1, "198.51.100.9", AT, SHOP), Map.of("crowdsecurity/vpatch-env-access", "block")).getAction());
	}

	@Test
	void blockedEventStaysBlockedWhenALogOnlyVpatchIsMergedIn() {
		WafEvent e = new WafEvent();
		e.setAction(WafEventService.ACTION_BLOCK);
		mergeInto(e, vpatch(1, "198.51.100.9", AT, SHOP), Map.of("crowdsecurity/vpatch-env-access", "log"));
		assertEquals(WafEventService.ACTION_BLOCK, e.getAction());
	}

	/** E-501：直接呼叫 store 的回傳值、合併結果與規則順序不變，結果依呼叫當下的規則設定 */
	@Test
	void storeKeepsOrderAndUsesCurrentRuleSettings() {
		Map<String, String>[] current = new Map[] { Map.of("crowdsecurity/vpatch-env-access", "log") };
		service.wafTuningService = new WafTuningService() {
			@Override
			public Map<String, String> effectiveActions() {
				return current[0];
			}
		};
		// 輸入不依時間排序：先依時間、同時間依輸入先後合併
		assertEquals(2, service.store(hits(array(crsSqli(3, "198.51.100.10", AT.plusSeconds(5), BLOG), crsLfi(2, "198.51.100.9", AT, SHOP),
				vpatch(1, "198.51.100.9", AT, SHOP)))));
		List<WafEvent> events = sql.findAll(WafEvent.class);
		assertEquals(List.of("198.51.100.9", "198.51.100.10"), events.stream().map(WafEvent::getIp).toList());
		WafEvent env = events.get(0);
		assertEquals(WafEventService.ACTION_LOG, env.getAction());
		assertEquals("crs,vpatch", env.getRuleSource());
		assertEquals(",crs-lfi,vpatch,", env.getCategories());
		assertEquals("Restricted File Access Attempt", env.getMessage());
		assertEquals(List.of("930130", "crowdsecurity/vpatch-env-access", "942100", "942190"),
				sql.findAll(WafEventRule.class).stream().map(WafEventRule::getRuleName).toList());

		// 設定改成擋下後，下一次 store 用新的設定
		current[0] = Map.of("crowdsecurity/vpatch-env-access", "block");
		assertEquals(1, service.store(hits(array(vpatch(4, "198.51.100.11", AT, SHOP)))));
		assertEquals(WafEventService.ACTION_BLOCK, sql.findAll(WafEvent.class).get(2).getAction());
		assertEquals(0, service.store(hits(array(vpatch(4, "198.51.100.11", AT, SHOP)))));
	}

	@Test
	void crsOnlyEventIsLogged() {
		service.store(hits(array(crsSqli(3, "198.51.100.10", AT, BLOG))));
		assertEquals(WafEventService.ACTION_LOG, sql.findAll(WafEvent.class).get(0).getAction());
	}

	@Test
	void alertsAlreadyStoredAreSkippedAcrossCallsAndWithinOneCall() {
		seed();
		assertEquals(0, service.store(hits(array(vpatch(1, "198.51.100.9", AT, SHOP), crsSqli(3, "198.51.100.10", AT.minusSeconds(30), BLOG)))));
		assertEquals(0, service.store(hits(array(crsLfi(9, "198.51.100.9", AT, SHOP), crsLfi(9, "198.51.100.9", AT, SHOP)))));
		assertEquals(2, sql.findAll(WafEvent.class).size());
		// seed 有 4 筆規則；alert 9 併進既有的 /.env 事件，同一批重複的只算一次，多 1 筆
		assertEquals(5, sql.findAll(WafEventRule.class).size());
	}

	@Test
	void laterAlertOfTheSameRequestMergesIntoTheStoredEvent() {
		service.store(hits(array(crsLfi(2, "198.51.100.9", AT, SHOP))));
		assertEquals(WafEventService.ACTION_LOG, sql.findAll(WafEvent.class).get(0).getAction());
		assertEquals(0, service.store(hits(array(vpatch(1, "198.51.100.9", AT, SHOP)))));
		WafEvent e = sql.findAll(WafEvent.class).get(0);
		assertEquals(WafEventService.ACTION_BLOCK, e.getAction());
		assertEquals("crs,vpatch", e.getRuleSource());
		assertEquals(",crs-lfi,vpatch,", e.getCategories());
	}

	// ---- 同一請求的 vpatch 與 CRS 差一秒（E-865） ----

	private static final String CLIENT = "198.51.100.9";

	private interface StoreCase {
		void run(WafEventService service, SqlHelper db) throws Exception;
	}

	/** 同一組步驟在記憶體 SqlHelper 與真 SQLite（正式環境的交易路徑）各跑一次 */
	private void onBothStores(StoreCase steps) throws Exception {
		steps.run(service, sql);
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			steps.run(f.service(), f.sqlHelper);
		}
	}

	private static List<WafEvent> eventsByTime(SqlHelper db) {
		return db.findAll(WafEvent.class).stream().sorted(java.util.Comparator.comparing(WafEvent::getEventTime)).toList();
	}

	private static List<String> ruleNamesOf(SqlHelper db, WafEvent e) {
		return db.findAll(new Sort("id", Direction.ASC), WafEventRule.class).stream().filter(r -> e.getId().equals(r.getEventId()))
				.map(WafEventRule::getRuleName).toList();
	}

	@Test
	void vpatchAndCrsOneSecondApartMergeInOneBatch() throws Exception {
		onBothStores((s, db) -> {
			assertEquals(1, s.store(hits(array(vpatch(1, CLIENT, AT, SHOP), crsLfi(2, CLIENT, AT.plusSeconds(1), SHOP)))));
			List<WafEvent> events = eventsByTime(db);
			assertEquals(1, events.size());
			WafEvent e = events.get(0);
			assertEquals(AT.toEpochMilli(), e.getEventTime());
			assertEquals(CLIENT + "|GET|/.env|" + AT.getEpochSecond(), e.getEventKey());
			assertEquals("crs,vpatch", e.getRuleSource());
			assertEquals(WafEventService.ACTION_BLOCK, e.getAction());
			assertEquals(List.of("crowdsecurity/vpatch-env-access", "930130"), ruleNamesOf(db, e));
		});
	}

	@Test
	void crsStoredFirstThenVpatchMergesAcrossSyncs() throws Exception {
		onBothStores((s, db) -> {
			assertEquals(1, s.store(hits(array(crsLfi(2, CLIENT, AT, SHOP)))));
			assertEquals(0, s.store(hits(array(vpatch(1, CLIENT, AT.plusSeconds(1), SHOP)))));
			List<WafEvent> events = eventsByTime(db);
			assertEquals(1, events.size());
			WafEvent e = events.get(0);
			assertEquals(AT.toEpochMilli(), e.getEventTime());
			assertEquals(CLIENT + "|GET|/.env|" + AT.getEpochSecond(), e.getEventKey());
			assertEquals(WafEventService.ACTION_BLOCK, e.getAction());
			assertEquals("crs,vpatch", e.getRuleSource());
			assertEquals(List.of("930130", "crowdsecurity/vpatch-env-access"), ruleNamesOf(db, e));
		});
	}

	@Test
	void twoVpatchOneSecondApartStaySeparate() throws Exception {
		onBothStores((s, db) -> {
			assertEquals(2, s.store(hits(array(vpatch(1, CLIENT, AT, SHOP), vpatch(2, CLIENT, AT.plusSeconds(1), SHOP)))));
			assertEquals(List.of("vpatch", "vpatch"), eventsByTime(db).stream().map(WafEvent::getRuleSource).toList());
		});
	}

	@Test
	void vpatchAndCrsTwoSecondsApartStaySeparate() throws Exception {
		onBothStores((s, db) -> {
			assertEquals(2, s.store(hits(array(vpatch(1, CLIENT, AT, SHOP), crsLfi(2, CLIENT, AT.plusSeconds(2), SHOP)))));
			assertEquals(List.of("vpatch", "crs"), eventsByTime(db).stream().map(WafEvent::getRuleSource).toList());
		});
	}

	/** 已併入的那一秒再來同一個請求的 alert：下一輪、同一批、併入較早一秒三種情形都進同一個事件 */
	@Test
	void sameSecondFollowerJoinsTheMergedEvent() throws Exception {
		onBothStores((s, db) -> {
			assertEquals(1, s.store(hits(array(vpatch(1, CLIENT, AT, SHOP), crsLfi(2, CLIENT, AT.plusSeconds(1), SHOP)))));
			assertEquals(0, s.store(hits(array(crsLfi(3, CLIENT, AT.plusSeconds(1), SHOP)))));
			List<WafEvent> events = eventsByTime(db);
			assertEquals(1, events.size());
			assertEquals(3, ruleNamesOf(db, events.get(0)).size());

			// 三筆在同一批
			Instant later = AT.plusSeconds(10);
			assertEquals(1, s.store(hits(array(crsLfi(4, CLIENT, later, SHOP), vpatch(5, CLIENT, later.plusSeconds(1), SHOP),
					crsLfi(6, CLIENT, later.plusSeconds(1), SHOP)))));
			events = eventsByTime(db);
			assertEquals(2, events.size());
			assertEquals(3, ruleNamesOf(db, events.get(1)).size());

			// 較晚那一秒先入庫，併入的是前一秒
			Instant last = AT.plusSeconds(20);
			assertEquals(1, s.store(hits(array(vpatch(7, CLIENT, last, SHOP)))));
			assertEquals(0, s.store(hits(array(crsLfi(8, CLIENT, last.minusSeconds(1), SHOP)))));
			assertEquals(0, s.store(hits(array(crsLfi(9, CLIENT, last.minusSeconds(1), SHOP)))));
			events = eventsByTime(db);
			assertEquals(3, events.size());
			assertEquals(last.toEpochMilli(), events.get(2).getEventTime());
			assertEquals(3, ruleNamesOf(db, events.get(2)).size());
		});
	}

	@Test
	void earlierNeighbourWinsWhenBothSidesMatch() throws Exception {
		onBothStores((s, db) -> {
			assertEquals(2, s.store(hits(array(crsLfi(1, CLIENT, AT.plusSeconds(1), SHOP), crsLfi(2, CLIENT, AT.minusSeconds(1), SHOP)))));
			assertEquals(0, s.store(hits(array(vpatch(3, CLIENT, AT, SHOP)))));
			List<WafEvent> events = eventsByTime(db);
			assertEquals(List.of("crs,vpatch", "crs"), events.stream().map(WafEvent::getRuleSource).toList());
			assertEquals(AT.minusSeconds(1).toEpochMilli(), events.get(0).getEventTime());
		});
	}

	@Test
	void eventWithBothSourcesIsNotMergedAgain() throws Exception {
		onBothStores((s, db) -> {
			assertEquals(1, s.store(hits(array(vpatch(1, CLIENT, AT, SHOP), crsLfi(2, CLIENT, AT, SHOP)))));
			assertEquals(1, s.store(hits(array(crsLfi(3, CLIENT, AT.plusSeconds(1), SHOP)))));
			assertEquals(List.of("crs,vpatch", "crs"), eventsByTime(db).stream().map(WafEvent::getRuleSource).toList());
			// 併過相鄰秒的事件（第 10、11 秒）也不再吸收第 12 秒
			Instant merged = AT.plusSeconds(10);
			assertEquals(1, s.store(hits(array(vpatch(4, CLIENT, merged, SHOP), crsLfi(5, CLIENT, merged.plusSeconds(1), SHOP)))));
			assertEquals(1, s.store(hits(array(vpatch(6, CLIENT, merged.plusSeconds(2), SHOP)))));
			assertEquals(List.of("crs,vpatch", "crs", "crs,vpatch", "vpatch"),
					eventsByTime(db).stream().map(WafEvent::getRuleSource).toList());
		});
	}

	// ---- 同一事件同名規則只列一次（E-865） ----

	/** 同秒、同網址都命中 CRS 942100，只有說明不同 */
	private static JSONObject sqli942100(long id, String message) {
		return alert(id, "waf", "WAF out-of-band match: anomaly score out-of-band: sql_injection: 5, anomaly: 5", CLIENT, AT,
				meta("method", "GET", "target_uri", SQLI_URI, "name", "native_rule:942100"),
				event("native_rule:942100", message, SQLI_URI, SHOP));
	}

	private static List<String> namesAndMessages(List<WafEventService.Row> rows) {
		assertEquals(1, rows.size());
		return rows.get(0).rules().stream().map(r -> r.getRuleName() + " " + r.getMessage()).toList();
	}

	@Test
	void duplicateRuleNamesAreListedOnce() {
		assertEquals(1, service.store(hits(array(sqli942100(1, "first"), sqli942100(2, "second")))));
		assertEquals(List.of("942100 first"), namesAndMessages(list(null, null, null, null, null).rows()));
		// 資料庫的規則列照舊每個 alert 各一列
		assertEquals(2, sql.findAll(WafEventRule.class).size());
	}

	@Test
	void recentForIpListsDuplicateRuleOnce() {
		assertEquals(1, service.store(hits(array(sqli942100(1, "first"), sqli942100(2, "second")))));
		assertEquals(List.of("942100 first"), namesAndMessages(service.recentForIp(CLIENT, 10)));
	}

	@Test
	void smallestIdRuleIsKept() throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			service = WafSiteQueryIntegrationTest.siteService(f);
			f.insertEvent("1", "k", String.valueOf(NOW), CLIENT, "shop.example.test");
			// id 大的先寫入：留的是 id 最小的，不是先讀到的
			for (String row : List.of("'0002','1','2@1','" + NOW + "','942100','second'", "'0001','1','1@1','" + NOW + "','942100','first'")) {
				f.execute("INSERT INTO waf_event_rule(id,event_id,alert_id,event_time,rule_name,message) VALUES(" + row + ")");
			}
			assertEquals(List.of("942100 first"), namesAndMessages(list(null, null, null, null, null).rows()));
			// 依站台篩選走另一條查詢
			assertEquals(List.of("942100 first"), namesAndMessages(list("s-shop", null, null, null, null).rows()));
			assertEquals(List.of("942100 first"), namesAndMessages(service.recentForIp(CLIENT, 10)));
		}
	}

	@Test
	void ruleHitCountStillCountsEveryRow() throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			assertEquals(1, f.service().store(hits(array(sqli942100(1, "first"), sqli942100(2, "second")))));
			WafTuningService tuning = new WafTuningService();
			ReflectUtil.setFieldValue(tuning, "jdbcTemplate", f.jdbcTemplate);
			assertEquals(Map.of("942100", 2), tuning.hitsSince(AT.toEpochMilli()));
		}
	}

	@Test
	void unreadableGeoDatabaseLeavesWafCountryEmptyAndIsOpenedOnce(@TempDir Path geoDir) throws Exception {
		Files.write(geoDir.resolve("GeoLite2-Country.mmdb"), new byte[] { 1, 2, 3 });
		GeoLookup geo = new GeoLookup();
		geo.dir = geoDir.toString();
		AtomicInteger opens = new AtomicInteger();
		GeoLookup.ReaderOpener open = geo.opener;
		geo.opener = file -> {
			opens.incrementAndGet();
			return open.open(file);
		};
		service.countryOf = ip -> geo.country(ip).code();
		try (LogCapture logs = LogCapture.attach(GeoLookup.class)) {
			seed();
			var result = list(null, null, null, null, null);
			assertEquals(2, result.count());
			assertEquals(List.of("198.51.100.9", "198.51.100.10"),
					result.rows().stream().map(x -> x.event().getIp()).toList());
			result.rows().forEach(x -> assertNull(x.event().getCountry()));
			assertEquals(1, opens.get());
			assertEquals(1, logs.messages().stream().filter(m -> m.contains("cannot be loaded")).count());
			assertEquals(0, logs.messages().stream().filter(m -> m.contains("geo lookup failed")).count());
		} finally {
			geo.close();
		}
	}

	@Test
	void listIsNewestFirstWithRules() {
		seed();
		WafEventService.Result r = list(null, null, null, null, null);
		assertEquals(2, r.count());
		assertEquals(List.of("198.51.100.9", "198.51.100.10"), r.rows().stream().map(x -> x.event().getIp()).toList());
		assertEquals(List.of("crowdsecurity/vpatch-env-access", "930130"),
				r.rows().get(0).rules().stream().map(WafEventRule::getRuleName).toList());
		assertEquals(List.of("942100", "942190"), r.rows().get(1).rules().stream().map(WafEventRule::getRuleName).toList());
	}

	@Test
	void filtersByCategoryActionAndIp() {
		seed();
		assertEquals(List.of("198.51.100.10"), ips(list(null, "crs-sqli", null, null, null)));
		assertEquals(List.of("198.51.100.9"), ips(list(null, "vpatch", null, null, null)));
		assertEquals(List.of("198.51.100.10"), ips(list(null, null, "log", null, null)));
		assertEquals(List.of("198.51.100.9"), ips(list(null, null, "block", null, null)));
		assertEquals(List.of("198.51.100.9"), ips(list(null, null, null, "198.51.100.9", null)));
		assertEquals(2, list(null, null, null, "198.51.100", null).count());
	}

	private void seedIps(String... addresses) {
		for (int i = 0; i < addresses.length; i++) {
			service.store(hits(array(vpatch(i + 1, addresses[i], AT.minusSeconds(i), SHOP))));
		}
	}

	@Test
	void partialIpMatchesLiterally() {
		seedIps("203.0.113.5", "203.0.113.15");
		assertEquals(List.of("203.0.113.15"), ips(list(null, null, null, ".113.1", null)));
		assertEquals(1, list(null, null, null, " .113.1 ", null).count());
		// 單一 IP 仍是等值比對，不會列出開頭相同的其他位址
		assertEquals(List.of("203.0.113.5"), ips(list(null, null, null, "203.0.113.5", null)));
	}

	@Test
	void wildcardCharactersAreLiteral() {
		seedIps("203.0.113.5", "203.0.113.15");
		for (String input : List.of("_", "%", "\\", "!", "203_0", "203%5")) {
			assertEquals(0, list(null, null, null, input, null).count(), input);
		}
	}

	@Test
	void partialIpIgnoresCase() {
		seedIps("2001:db8::abcd", "203.0.113.5");
		assertEquals(List.of("2001:db8::abcd"), ips(list(null, null, null, ":DB8::", null)));
		assertEquals(List.of("2001:db8::abcd"), ips(list(null, null, null, ":db8::", null)));
	}

	@Test
	void ipv6SearchMatchesAnySpelling() {
		service.store(hits(array(vpatch(1, "2001:db8::5", AT, SHOP))));
		assertEquals(1, list(null, null, null, "2001:0db8:0:0:0:0:0:5", null).count());
	}

	@Test
	void filtersBySiteWithNginxServerSelection() throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			service = WafSiteQueryIntegrationTest.siteService(f);
			f.insertEvent("1", "a", String.valueOf(NOW), "198.51.100.9", "shop.example.test");
			f.insertEvent("2", "b", String.valueOf(NOW), "198.51.100.10", BLOG);
			assertEquals(List.of("198.51.100.9"), ips(list("s-shop", null, null, null, null)));
			assertEquals(List.of("198.51.100.10"), ips(list("s-blog", null, null, null, null)));
			assertEquals(0, list("missing", null, null, null, null).count());
		}
	}

	private WafEventService.Result site(String serverId, int page) {
		return service.list(new WafEventService.Query(serverId, null, null, null, null, page, 20), NOW, servers);
	}

	private static List<String> ids(WafEventService.Result r) {
		return r.rows().stream().map(x -> x.event().getId()).toList();
	}

	private void siteDatabase(WafDatabaseFixture f) throws Exception {
		f.createBaselineTables();
		service = WafSiteQueryIntegrationTest.siteService(f);
	}

	@Test
	void noHostEventCountsForDefaultSite() throws Exception {
		servers.get(1).setDef(1);
		try (var f = WafDatabaseFixture.open()) {
			siteDatabase(f);
			f.insertEvent("1", "a", String.valueOf(NOW), "198.51.100.9", null);
			f.insertEvent("2", "b", String.valueOf(NOW), "198.51.100.10", BLOG);
			f.insertEvent("3", "c", String.valueOf(NOW), "198.51.100.11", "shop.example.test");
			assertEquals(List.of("2", "1"), ids(site("s-blog", 1)));
			assertEquals(2, site("s-blog", 1).count());
			// 其他篩選條件照樣套用在沒有 Host 的列
			assertEquals(List.of("1"), ids(list("s-blog", null, null, "198.51.100.9", null)));
			assertEquals(0, list("s-blog", null, "log", null, null).count());
		}
	}

	@Test
	void noHostEventNotInOtherSite() throws Exception {
		servers.get(1).setDef(1);
		try (var f = WafDatabaseFixture.open()) {
			siteDatabase(f);
			f.insertEvent("1", "a", String.valueOf(NOW), "198.51.100.9", null);
			f.insertEvent("2", "b", String.valueOf(NOW), "198.51.100.10", "");
			f.insertEvent("3", "c", String.valueOf(NOW), "198.51.100.11", "shop.example.test");
			assertEquals(List.of("3"), ids(site("s-shop", 1)));
			assertEquals(1, site("s-shop", 1).count());
			assertEquals(0, site("missing", 1).count());
		}
	}

	@Test
	void firstSiteIsDefaultWhenNoneMarked() throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			siteDatabase(f);
			f.insertEvent("1", "a", String.valueOf(NOW), "198.51.100.9", null);
			assertEquals(List.of("1"), ids(site("s-shop", 1)));
			assertEquals(1, site("s-shop", 1).count());
			assertEquals(0, site("s-blog", 1).count());
		}
	}

	@Test
	void blankHostTreatedAsNoHost() throws Exception {
		servers.get(0).setDef(1);
		try (var f = WafDatabaseFixture.open()) {
			siteDatabase(f);
			f.insertEvent("1", "a", String.valueOf(NOW), "198.51.100.9", null);
			f.insertEvent("2", "b", String.valueOf(NOW), "198.51.100.10", "");
			assertEquals(List.of("2", "1"), ids(site("s-shop", 1)));
			assertEquals(2, site("s-shop", 1).count());
			assertEquals(0, site("s-blog", 1).count());
		}
	}

	@Test
	void noHostRowsPageInOriginalOrder() throws Exception {
		servers.get(0).setDef(1);
		try (var f = WafDatabaseFixture.open()) {
			siteDatabase(f);
			// 21 筆沒有 Host 的時間為偶數秒，9 筆 A 的時間穿插在奇數秒（id 30 與 id 21 同時間，用 id 決定先後）
			Map<Integer, Long> times = new java.util.HashMap<>();
			for (int id = 1; id <= 21; id++) {
				times.put(id, NOW - id * 2000L);
				f.insertEvent(String.valueOf(id), "n" + id, String.valueOf(times.get(id)), "198.51.100.9", id % 2 == 0 ? "" : null);
			}
			for (int id = 22; id <= 30; id++) {
				times.put(id, id == 30 ? times.get(21) : NOW - (id - 21) * 4000L - 1000L);
				f.insertEvent(String.valueOf(id), "h" + id, String.valueOf(times.get(id)), "198.51.100.10", "shop.example.test");
			}
			f.insertEvent("31", "b31", String.valueOf(NOW), "198.51.100.11", BLOG);
			f.insertEvent("32", "b32", String.valueOf(NOW - 5000L), "198.51.100.11", BLOG);
			List<String> expected = times.keySet().stream()
					.sorted(java.util.Comparator.<Integer, Long>comparing(times::get).thenComparing(x -> x).reversed())
					.map(String::valueOf).toList();
			WafEventService.Result p1 = site("s-shop", 1);
			WafEventService.Result p2 = site("s-shop", 2);
			assertEquals(30, p1.count());
			assertEquals(30, p2.count());
			assertEquals(20, p1.rows().size());
			assertEquals(10, p2.rows().size());
			List<String> actual = new ArrayList<>(ids(p1));
			actual.addAll(ids(p2));
			assertEquals(expected, actual);
			assertEquals(2, site("s-blog", 1).count());
		}
	}

	@Test
	void onlyNoHostRowsPage() throws Exception {
		servers.get(0).setDef(1);
		try (var f = WafDatabaseFixture.open()) {
			siteDatabase(f);
			for (int id = 1; id <= 21; id++) {
				f.insertEvent(String.valueOf(id), "n" + id, String.valueOf(NOW), "198.51.100.9", null);
			}
			WafEventService.Result p1 = site("s-shop", 1);
			WafEventService.Result p2 = site("s-shop", 2);
			assertEquals(21, p1.count());
			assertEquals(20, p1.rows().size());
			assertEquals("21", ids(p1).get(0));
			assertEquals(21, p2.count());
			assertEquals(List.of("1"), ids(p2));
		}
	}

	@Test
	void filtersByDays() {
		seed();
		service.store(hits(array(vpatch(7, "198.51.100.30", AT.minusSeconds(3 * 86400), SHOP))));
		assertEquals(3, list(null, null, null, null, 7).count());
		assertEquals(2, list(null, null, null, null, 1).count());
		assertEquals(3, list(null, null, null, null, 0).count());
	}

	@Test
	void pagesAreCut() {
		for (int i = 0; i < 25; i++) {
			service.store(hits(array(vpatch(100 + i, "198.51.100." + (i + 1), AT.minusSeconds(i), SHOP))));
		}
		WafEventService.Result p2 = service.list(new WafEventService.Query(null, null, null, null, null, 2, 20), NOW, servers);
		assertEquals(25, p2.count());
		assertEquals(5, p2.rows().size());
		assertEquals("198.51.100.21", p2.rows().get(0).event().getIp());
	}

	@Test
	void recentForIpGivesTheLatestEventsOfThatIp() {
		seed();
		service.store(hits(array(crsSqli(4, "198.51.100.9", AT.minusSeconds(10), SHOP))));
		List<WafEventService.Row> rows = service.recentForIp("198.51.100.9", 1);
		assertEquals(1, rows.size());
		assertEquals("/.env", rows.get(0).event().getUri());
		assertEquals(2, service.recentForIp("198.51.100.9", 10).size());
		assertTrue(service.recentForIp("not-an-ip", 10).isEmpty());
	}

	@Test
	void cleanupRemovesOldEventsAndTheirRules() {
		seed();
		service.store(hits(array(vpatch(7, "198.51.100.30", AT.minusSeconds(40 * 86400), SHOP))));
		assertEquals(1, service.cleanup(AT.minusSeconds(30 * 86400).toEpochMilli()));
		assertEquals(2, sql.findAll(WafEvent.class).size());
		assertTrue(sql.findAll(WafEventRule.class).stream().noneMatch(r -> r.getAlertId().startsWith("7@")));
	}

	@Test
	void sameAlertIdWithAnotherCreationTimeIsNew() {
		// CrowdSec 資料庫重建後 alert id 從 1 重來
		assertEquals(1, service.store(hits(array(vpatch(1, "198.51.100.9", AT, SHOP)))));
		assertEquals(0, service.store(hits(array(vpatch(1, "198.51.100.9", AT, SHOP)))));
		assertEquals(1, service.store(hits(array(vpatch(1, "198.51.100.9", AT.plusSeconds(3600), SHOP)))));
		assertEquals(2, sql.findAll(WafEvent.class).size());
		assertEquals(List.of("1@" + AT.getEpochSecond(), "1@" + AT.plusSeconds(3600).getEpochSecond()),
				sql.findAll(WafEventRule.class).stream().map(WafEventRule::getAlertId).toList());
	}

	/** 超過一個分塊（500）的批次：已存過的 alert 與既有事件都要查得到 */
	@Test
	void storesMoreThanOneChunkAndSkipsThemAgain() {
		JSONObject[] alerts = new JSONObject[600];
		for (int i = 0; i < alerts.length; i++) {
			alerts[i] = vpatch(1000 + i, "198.51.100.9", AT.minusSeconds(i), SHOP);
		}
		assertEquals(600, service.store(hits(array(alerts))));
		assertEquals(0, service.store(hits(array(alerts))));
		assertEquals(600, sql.findAll(WafEvent.class).size());
		assertEquals(600, sql.findAll(WafEventRule.class).size());
		// 同一批請求再來一個不同 alert：併進既有事件，不新增
		JSONObject[] again = new JSONObject[600];
		for (int i = 0; i < again.length; i++) {
			again[i] = crsLfi(5000 + i, "198.51.100.9", AT.minusSeconds(i), SHOP);
		}
		assertEquals(0, service.store(hits(array(again))));
		assertEquals(600, sql.findAll(WafEvent.class).size());
		assertEquals(1200, sql.findAll(WafEventRule.class).size());
	}

	@Test
	void siteFilterWorksWithMoreHostsThanOneChunk() throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			WafSiteQueryIntegrationTest.seed(f, 1, 600);
			f.insertEvent("601", "blog", String.valueOf(NOW), "127.0.0.1", "h.other.test");
			service = WafSiteQueryIntegrationTest.siteService(f);
			servers.clear();
			servers.addAll(WafSiteQueryIntegrationTest.SITES);
			assertEquals(600, list("target", null, null, null, null).count());
			assertEquals(1, list("default", null, null, null, null).count());
		}
	}

	@Test
	void siteHostsOnlyComeFromTheRequestedPeriod() throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			f.insertEvent("1", "old", String.valueOf(NOW - 5 * WafEventService.DAY_MS), "127.0.0.1", "old.wild.test");
			service = WafSiteQueryIntegrationTest.siteService(f);
			server("s-wild", "*.wild.test");
			assertEquals(1, list("s-wild", null, null, null, 30).count());
			assertEquals(0, list("s-wild", null, null, null, 1).count());
		}
	}

	@Test
	void nestedOrConditionsAreEvaluatedByTheInMemoryHelper() {
		seed();
		com.cym.sqlhelper.utils.ConditionOrWrapper any = new com.cym.sqlhelper.utils.ConditionOrWrapper();
		any.or(new com.cym.sqlhelper.utils.ConditionAndWrapper().in("ip", List.of("198.51.100.10")));
		any.or(new com.cym.sqlhelper.utils.ConditionAndWrapper().in("ip", List.of("203.0.113.1")));
		assertEquals(1L, sql.findCountByQuery(new com.cym.sqlhelper.utils.ConditionAndWrapper().and(any), WafEvent.class));
		assertEquals(0L, sql.findCountByQuery(new com.cym.sqlhelper.utils.ConditionAndWrapper().eq("action", "log").and(
				new com.cym.sqlhelper.utils.ConditionOrWrapper().or(new com.cym.sqlhelper.utils.ConditionAndWrapper().in("ip", List.of("198.51.100.9")))), WafEvent.class));
	}

	@Test
	void daysAndPageAreClamped() {
		seed();
		// days 最多回溯 3650 天
		service.store(hits(array(vpatch(8, "198.51.100.40", AT.minusSeconds(4000L * 86400), SHOP))));
		assertEquals(3, list(null, null, null, null, 0).count());
		assertEquals(2, list(null, null, null, null, Integer.MAX_VALUE).count());
		WafEventService.Result r = service.list(new WafEventService.Query(null, null, null, null, null, Integer.MAX_VALUE, 20), NOW, servers);
		assertEquals(0, r.rows().size());
	}

	@Test
	void dashboardEventsBlockOnlyInRange() {
		seed();
		// 同一個請求的 vpatch 與 CRS 只算一個事件；只記錄的事件不回
		WafEventService.DashboardEvents all = service.dashboardEvents(AT.minusSeconds(60).toEpochMilli(), AT.toEpochMilli() + 1);
		assertEquals(List.of("198.51.100.9"), all.events().stream().map(WafEvent::getIp).toList());
		assertFalse(all.truncated());
		// 區間右開：事件時間等於 to 不算
		assertTrue(service.dashboardEvents(AT.minusSeconds(60).toEpochMilli(), AT.toEpochMilli()).events().isEmpty());
		assertTrue(service.dashboardEvents(AT.toEpochMilli() + 1, NOW).events().isEmpty());
	}

	@Test
	void dashboardEventsTruncates() {
		service.store(hits(array(vpatch(1, "198.51.100.1", AT.minusSeconds(20), SHOP), vpatch(2, "198.51.100.2", AT.minusSeconds(10), SHOP),
				vpatch(3, "198.51.100.3", AT, SHOP))));
		service.dashboardLimit = 2;
		WafEventService.DashboardEvents r = service.dashboardEvents(AT.minusSeconds(60).toEpochMilli(), NOW);
		assertTrue(r.truncated());
		// 超過上限時留最新的，回傳依時間由舊到新
		assertEquals(List.of("198.51.100.2", "198.51.100.3"), r.events().stream().map(WafEvent::getIp).toList());
		service.dashboardLimit = 3;
		assertFalse(service.dashboardEvents(AT.minusSeconds(60).toEpochMilli(), NOW).truncated());
	}

	/** 實際 SQL（SQLite）：不跑 COUNT、只取 limit+1 筆、只選需要的欄位，截斷時留最新、回傳由舊到新 */
	@Test
	void dashboardEventsOnSqliteSkipsCount() throws Exception {
		String oldSuffix = SQLConstants.SUFFIX;
		String oldOrderType = SQLConstants.ORDER_TYPE_INT;
		String oldLimitScript = SQLConstants.LIMIT_SCRIPT;
		HikariConfig config = new HikariConfig();
		config.setJdbcUrl("jdbc:sqlite::memory:");
		config.setDriverClassName("org.sqlite.JDBC");
		config.setMaximumPoolSize(1);
		try (HikariDataSource dataSource = new HikariDataSource(config)) {
			SQLConstants.SUFFIX = "`";
			SQLConstants.ORDER_TYPE_INT = "SIGNED";
			SQLConstants.LIMIT_SCRIPT = " LIMIT {offset},{limit}";
			DataSourceEmbed embed = new DataSourceEmbed();
			embed.setDataSource(dataSource);
			List<String> queries = new ArrayList<>();
			JdbcTemplate jdbc = new JdbcTemplate() {
				@Override
				public List<Map<String, Object>> queryForList(String formatSql, Object... array) {
					queries.add(formatSql);
					return super.queryForList(formatSql, array);
				}
			};
			ReflectUtil.setFieldValue(jdbc, "dataSourceEmbed", embed);
			SqlUtils sqlUtils = new SqlUtils();
			ReflectUtil.setFieldValue(sqlUtils, "jdbcTemplate", jdbc);
			ReflectUtil.setFieldValue(sqlUtils, "print", false);
			TableUtils tableUtils = new TableUtils();
			ReflectUtil.setFieldValue(tableUtils, "jdbcTemplate", jdbc);
			ReflectUtil.setFieldValue(tableUtils, "sqlUtils", sqlUtils);
			SqlHelper real = new SqlHelper();
			ReflectUtil.setFieldValue(real, "jdbcTemplate", jdbc);
			ReflectUtil.setFieldValue(real, "tableUtils", tableUtils);
			ReflectUtil.setFieldValue(real, "print", false);
			tableUtils.initTable(WafEvent.class);
			tableUtils.initTable(WafEventRule.class);

			WafEventService db = new WafEventService();
			db.sqlHelper = real;
			db.jdbcTemplate = jdbc;
			db.init();
			db.countryOf = ip -> "TW";
			db.store(hits(array(vpatch(1, "198.51.100.1", AT.minusSeconds(20), SHOP), vpatch(2, "198.51.100.2", AT.minusSeconds(10), SHOP),
					vpatch(3, "198.51.100.3", AT, SHOP), crsSqli(4, "198.51.100.4", AT.minusSeconds(5), BLOG))));
			db.dashboardLimit = 2;
			queries.clear();
			WafEventService.DashboardEvents r = db.dashboardEvents(AT.minusSeconds(60).toEpochMilli(), NOW);
			assertTrue(r.truncated());
			assertEquals(List.of("198.51.100.2", "198.51.100.3"), r.events().stream().map(WafEvent::getIp).toList());
			assertEquals(1, queries.size());
			String q = queries.get(0);
			assertFalse(q.toUpperCase().contains("COUNT("), q);
			assertFalse(q.contains("*"), q);
			assertTrue(q.contains("LIMIT 0,3"), q);
			WafEvent e = r.events().get(1);
			assertEquals(AT.toEpochMilli(), e.getEventTime());
			assertEquals("198.51.100.3", e.getIpKey());
			assertEquals("TW", e.getCountry());
			assertEquals("shop.example.test", e.getHost());
			assertEquals(",vpatch,", e.getCategories());
			assertNotNull(e.getId());

			db.dashboardLimit = 3;
			WafEventService.DashboardEvents all = db.dashboardEvents(AT.minusSeconds(60).toEpochMilli(), NOW);
			assertFalse(all.truncated());
			assertEquals(List.of("198.51.100.1", "198.51.100.2", "198.51.100.3"), all.events().stream().map(WafEvent::getIp).toList());
			// 區間右開
			assertEquals(List.of("198.51.100.1", "198.51.100.2"),
					db.dashboardEvents(AT.minusSeconds(60).toEpochMilli(), AT.toEpochMilli()).events().stream().map(WafEvent::getIp).toList());
		} finally {
			SQLConstants.SUFFIX = oldSuffix;
			SQLConstants.ORDER_TYPE_INT = oldOrderType;
			SQLConstants.LIMIT_SCRIPT = oldLimitScript;
		}
	}

	private static List<String> ips(WafEventService.Result r) {
		return r.rows().stream().map(x -> x.event().getIp()).toList();
	}
}
