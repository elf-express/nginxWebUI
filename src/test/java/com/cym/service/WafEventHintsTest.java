package com.cym.service;

import static com.cym.service.WafEventService.ACTION_BLOCK;
import static com.cym.service.WafEventService.ACTION_LOG;
import static com.cym.service.WafEventService.HINT_ALREADY_BANNED;
import static com.cym.service.WafEventService.HINT_FALSE_POSITIVE;
import static com.cym.service.WafEventService.HINT_LOGGED;
import static com.cym.service.WafEventService.HINT_NO_ACTION;
import static com.cym.service.WafEventService.HINT_SUGGEST_BAN;
import static org.junit.jupiter.api.Assertions.*;

import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.IntFunction;
import java.util.function.IntToLongFunction;
import java.util.function.Predicate;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.WafEvent;
import com.cym.model.WafEventRule;
import com.cym.utils.IpMatch;

/** WAF 事件的處理提示（E-947）：建議封鎖、可能是誤擋、已封鎖、不用處理、只記錄 */
class WafEventHintsTest {
	private static final long T = Instant.parse("2026-12-20T08:00:00Z").toEpochMilli();
	private static final long MINUTE = 60_000L;
	private static final long DAY = 86_400_000L;
	private static final String SHOP = "shop.example.test";
	private static final String SQLI = "942100";
	private static final String XSS = "941100";
	private static final String ATTACKER = "203.0.113.7";
	/** 名單有 198.51.100.0/24 */
	private static final Predicate<String> BANNED = ip -> ip.startsWith("198.51.100.");
	private static final Predicate<String> NONE = ip -> false;

	private WafDatabaseFixture db;
	private WafEventService service;

	@BeforeEach
	void setUp() throws Exception {
		db = WafDatabaseFixture.open();
		db.createBaselineTables();
		service = db.service();
	}

	@AfterEach
	void tearDown() {
		db.close();
	}

	/** key 記在 eventKey：id 由 SqlHelper 產生 */
	private void event(String key, long time, String ip, String host, String uri, String action, String... rules) {
		WafEvent e = new WafEvent();
		e.setEventKey(key);
		e.setEventTime(time);
		e.setIp(ip);
		e.setIpKey(IpMatch.canonical(ip));
		e.setHost(host);
		e.setMethod("GET");
		e.setUri(uri);
		e.setAction(action);
		db.sqlHelper.insert(e);
		for (String name : rules) {
			WafEventRule r = new WafEventRule();
			r.setEventId(e.getId());
			r.setAlertId(key);
			r.setEventTime(time);
			r.setRuleName(name);
			db.sqlHelper.insert(r);
		}
	}

	/** 每筆網址都不同，只會碰到建議封鎖的門檻 */
	private void block(String key, long time, String ip) {
		event(key, time, ip, SHOP, "/" + key, ACTION_BLOCK, SQLI);
	}

	/** 同一個 IP 從 T 起每分鐘擋一筆，編號 from 到 to */
	private void blocks(String ip, int from, int to) {
		for (int i = from; i <= to; i++) {
			block("e" + i, T + i * MINUTE, ip);
		}
	}

	/** /login?a=N 被 SQLI 擋下 */
	private void login(int n, String ip) {
		event("e" + n, T + n * MINUTE, ip, SHOP, "/login?a=" + n, ACTION_BLOCK, SQLI);
	}

	/** 一次寫入 count 筆 /login?a=i 被 SQLI 擋下，i 從 1 起 */
	private void logins(int count, IntToLongFunction time, IntFunction<String> ipOf) {
		db.jdbcTemplate.inTransaction(c -> {
			try (PreparedStatement e = c.prepareStatement(
					"INSERT INTO waf_event(id,event_key,event_time,ip,ip_key,host,uri,action) VALUES(?,?,?,?,?,?,?,?)");
					PreparedStatement r = c.prepareStatement("INSERT INTO waf_event_rule(id,event_id,rule_name) VALUES(?,?,?)")) {
				for (int i = 1; i <= count; i++) {
					String id = String.format("%06d", i);
					String ip = ipOf.apply(i);
					String[] event = { id, id, String.valueOf(time.applyAsLong(i)), ip, ip, SHOP, "/login?a=" + i, ACTION_BLOCK };
					for (int k = 0; k < event.length; k++) {
						e.setString(k + 1, event[k]);
					}
					e.addBatch();
					r.setString(1, id);
					r.setString(2, id);
					r.setString(3, SQLI);
					r.addBatch();
				}
				e.executeBatch();
				r.executeBatch();
			}
			return null;
		});
	}

	private List<WafEventService.Row> newest(int limit) {
		return service.list(new WafEventService.Query(null, null, null, null, null, 1, limit), T + 2 * DAY, List.of()).rows();
	}

	/** 全部事件的提示：eventKey → 代碼 */
	private Map<String, List<String>> hints(Predicate<String> banned) {
		List<WafEventService.Row> rows = newest(200);
		List<List<String>> hints = service.hintsOf(rows, banned);
		assertEquals(rows.size(), hints.size());
		Map<String, List<String>> byKey = new HashMap<>();
		for (int i = 0; i < rows.size(); i++) {
			byKey.put(rows.get(i).event().getEventKey(), hints.get(i));
		}
		return byKey;
	}

	// ---- 建議封鎖的門檻 ----

	@Test
	void tenthBlockSuggestsBanAndNinthDoesNot() {
		blocks(ATTACKER, 1, 10);
		Map<String, List<String>> hints = hints(NONE);
		assertEquals(List.of(HINT_SUGGEST_BAN), hints.get("e10"));
		assertEquals(List.of(HINT_NO_ACTION), hints.get("e9"));
	}

	@Test
	void blockOlderThan24HoursDoesNotCountTowardBan() {
		block("e1", T + 10 * MINUTE - DAY - 1, ATTACKER);
		blocks(ATTACKER, 2, 10);
		assertEquals(List.of(HINT_NO_ACTION), hints(NONE).get("e10"));
	}

	@Test
	void loggedEventDoesNotCountTowardBan() {
		blocks(ATTACKER, 1, 4);
		event("e5", T + 5 * MINUTE, ATTACKER, SHOP, "/e5", ACTION_LOG, SQLI);
		blocks(ATTACKER, 6, 10);
		assertEquals(List.of(HINT_NO_ACTION), hints(NONE).get("e10"));
	}

	@Test
	void windowIncludesExactly24HoursEarlier() {
		// e10 的窗口從 T + 10 分 − 24 小時起；早一毫秒的另一組不算
		block("e1", T + 10 * MINUTE - 86_400_000L, ATTACKER);
		blocks(ATTACKER, 2, 10);
		String other = "203.0.113.8";
		block("o1", T + 10 * MINUTE - 86_400_001L, other);
		for (int i = 2; i <= 10; i++) {
			block("o" + i, T + i * MINUTE, other);
		}
		Map<String, List<String>> hints = hints(NONE);
		assertEquals(List.of(HINT_SUGGEST_BAN), hints.get("e10"));
		assertEquals(List.of(HINT_NO_ACTION), hints.get("o10"));
	}

	@Test
	void countsEventsAtSameMillisecond() {
		blocks(ATTACKER, 1, 8);
		block("a", T + 9 * MINUTE, ATTACKER);
		block("b", T + 9 * MINUTE, ATTACKER);
		Map<String, List<String>> hints = hints(NONE);
		assertEquals(List.of(HINT_SUGGEST_BAN), hints.get("a"));
		assertEquals(List.of(HINT_SUGGEST_BAN), hints.get("b"));
		assertEquals(List.of(HINT_NO_ACTION), hints.get("e8"));
	}

	@Test
	void countsStoredEventsOutsideTheGivenRows() {
		for (int i = 1; i <= 10; i++) {
			event("e" + i, T + i * MINUTE, i <= 6 ? ATTACKER : "203.0.113." + (10 + i), SHOP, "/login", ACTION_BLOCK, SQLI);
		}
		for (int i = 11; i <= 14; i++) {
			event("e" + i, T + i * MINUTE, ATTACKER, SHOP, "/login", ACTION_BLOCK, SQLI);
		}
		List<WafEventService.Row> last = newest(1);
		assertEquals("e14", last.get(0).event().getEventKey());
		assertEquals(List.of(List.of(HINT_SUGGEST_BAN, HINT_FALSE_POSITIVE)), service.hintsOf(last, NONE));
	}

	// ---- 可能是誤擋的門檻 ----

	@Test
	void fifthIpOnTheSamePathIsFalsePositiveAndFourthIsNot() {
		for (int i = 1; i <= 5; i++) {
			login(i, "203.0.113." + i);
		}
		Map<String, List<String>> hints = hints(NONE);
		assertEquals(List.of(HINT_FALSE_POSITIVE), hints.get("e5"));
		assertEquals(List.of(HINT_NO_ACTION), hints.get("e4"));
	}

	@Test
	void sameIpFiveTimesIsNotFalsePositive() {
		for (int i = 1; i <= 5; i++) {
			login(i, ATTACKER);
		}
		assertEquals(List.of(HINT_NO_ACTION), hints(NONE).get("e5"));
	}

	@Test
	void otherPathDoesNotCountTowardFalsePositive() {
		login(1, "203.0.113.1");
		event("e2", T + 2 * MINUTE, "203.0.113.2", SHOP, "/login2?a=2", ACTION_BLOCK, SQLI);
		for (int i = 3; i <= 5; i++) {
			login(i, "203.0.113." + i);
		}
		assertEquals(List.of(HINT_NO_ACTION), hints(NONE).get("e5"));
	}

	/** 其他站台、其他規則、只記錄、早於 24 小時的事件都不計入誤擋；補上一筆符合的才達門檻 */
	@Test
	void otherSiteRuleActionOrDayDoesNotCountTowardFalsePositive() {
		for (int i = 1; i <= 3; i++) {
			login(i, "203.0.113." + i);
		}
		event("host", T + 4 * MINUTE, "203.0.113.11", "blog.example.test", "/login", ACTION_BLOCK, SQLI);
		event("rule", T + 4 * MINUTE, "203.0.113.12", SHOP, "/login", ACTION_BLOCK, XSS);
		event("log", T + 4 * MINUTE, "203.0.113.13", SHOP, "/login", ACTION_LOG, SQLI);
		event("old", T + 9 * MINUTE - DAY - 1, "203.0.113.14", SHOP, "/login", ACTION_BLOCK, SQLI);
		login(9, "203.0.113.9");
		assertEquals(List.of(HINT_NO_ACTION), hints(NONE).get("e9"));

		event("edge", T + 9 * MINUTE - DAY, "203.0.113.15", SHOP, "/login", ACTION_BLOCK, SQLI);
		assertEquals(List.of(HINT_FALSE_POSITIVE), hints(NONE).get("e9"));
	}

	@Test
	void anyMatchedRuleReachingTheThresholdIsFalsePositive() {
		for (int i = 1; i <= 4; i++) {
			login(i, "203.0.113." + i);
		}
		event("e5", T + 5 * MINUTE, "203.0.113.5", SHOP, "/login", ACTION_BLOCK, XSS, SQLI);
		assertEquals(List.of(HINT_FALSE_POSITIVE), hints(NONE).get("e5"));
	}

	@Test
	void treatsNullAndEmptyHostAsSameSite() {
		for (int i = 1; i <= 5; i++) {
			event("e" + i, T + i * MINUTE, "203.0.113." + i, i % 2 == 0 ? "" : null, "/login", ACTION_BLOCK, SQLI);
		}
		event("e6", T + 6 * MINUTE, "203.0.113.6", "", "/login", ACTION_BLOCK, SQLI);
		Map<String, List<String>> hints = hints(NONE);
		assertEquals(List.of(HINT_NO_ACTION), hints.get("e4"));
		assertEquals(List.of(HINT_FALSE_POSITIVE), hints.get("e5"));
		assertEquals(List.of(HINT_FALSE_POSITIVE), hints.get("e6"));
	}

	@Test
	void pathOfStripsQuery() {
		assertEquals("/login", WafEventService.pathOf("/login?a=1"));
		assertEquals("/login", WafEventService.pathOf("/login?a=1?b=2"));
		assertEquals("/login", WafEventService.pathOf("/login"));
		assertEquals("", WafEventService.pathOf("?a=1"));
		assertEquals("", WafEventService.pathOf(null));
	}

	// ---- 已封鎖與不用處理 ----

	@Test
	void bannedIpIsAlreadyBannedInsteadOfSuggestBan() {
		blocks("198.51.100.24", 1, 10);
		assertEquals(List.of(HINT_ALREADY_BANNED), hints(BANNED).get("e10"));
		// 同一批資料，名單沒有它時就是建議封鎖
		assertEquals(List.of(HINT_SUGGEST_BAN), hints(NONE).get("e10"));
	}

	@Test
	void falsePositiveComesBeforeAlreadyBanned() {
		for (int i = 1; i <= 4; i++) {
			login(i, "203.0.113." + i);
		}
		for (int i = 5; i <= 14; i++) {
			login(i, "198.51.100.24");
		}
		assertEquals(List.of(HINT_FALSE_POSITIVE, HINT_ALREADY_BANNED), hints(BANNED).get("e14"));
	}

	@Test
	void singleBlockNeedsNoAction() {
		block("e1", T, ATTACKER);
		assertEquals(Map.of("e1", List.of(HINT_NO_ACTION)), hints(NONE));
	}

	/** 名單讀不到（null）：建議封鎖照常判斷，不給已封鎖 */
	@Test
	void unreadableBanListStillSuggestsBan() {
		blocks("198.51.100.24", 1, 10);
		event("log", T, "198.51.100.24", SHOP, "/log", ACTION_LOG, SQLI);
		Map<String, List<String>> hints = hints(null);
		assertEquals(List.of(HINT_SUGGEST_BAN), hints.get("e10"));
		assertEquals(List.of(HINT_NO_ACTION), hints.get("e9"));
		assertEquals(List.of(HINT_LOGGED), hints.get("log"));
	}

	// ---- 只記錄事件的提示 ----

	@Test
	void loggedEventIsOnlyLoggedAndNotCounted() {
		blocks(ATTACKER, 1, 8);
		event("e9", T + 9 * MINUTE, ATTACKER, SHOP, "/e9", ACTION_LOG, SQLI);
		blocks(ATTACKER, 10, 10);
		Map<String, List<String>> hints = hints(NONE);
		assertEquals(List.of(HINT_LOGGED), hints.get("e9"));
		assertEquals(List.of(HINT_NO_ACTION), hints.get("e10"));
	}

	/** 已達兩個門檻的 IP 與網址，只記錄的事件仍不判斷門檻，只並列已封鎖 */
	@Test
	void loggedEventOfBannedIpIsLoggedAndAlreadyBanned() {
		for (int i = 1; i <= 4; i++) {
			login(i, "203.0.113." + i);
		}
		for (int i = 5; i <= 14; i++) {
			login(i, "198.51.100.24");
		}
		event("log", T + 15 * MINUTE, "198.51.100.24", SHOP, "/login", ACTION_LOG, SQLI);
		assertEquals(List.of(HINT_LOGGED, HINT_ALREADY_BANNED), hints(BANNED).get("log"));
		assertEquals(List.of(HINT_LOGGED), hints(NONE).get("log"));
	}

	// ---- 邊界 ----

	/** 解析不出 IP 的事件（ipKey 為 null）彼此不算同一個 IP，也不拿去比名單 */
	@Test
	void eventsWithoutIpKeyAreNotOneIp() {
		for (int i = 1; i <= 10; i++) {
			event("e" + i, T + i * MINUTE, null, SHOP, "/login", ACTION_BLOCK, SQLI);
		}
		assertEquals(List.of(HINT_NO_ACTION), hints(ip -> {
			assertNotNull(ip);
			return true;
		}).get("e10"));
	}

	/** 頁面上兩筆相隔 20 天：各看自己的 24 小時，中間的事件不讀（時間改成不是數字，讀到就會丟例外） */
	@Test
	void eventsBetweenDistantWindowsAreNotRead() throws Exception {
		long early = T - 20 * DAY;
		for (int i = 1; i <= 4; i++) {
			event("early" + i, early + i * MINUTE, "203.0.113." + i, SHOP, "/login", ACTION_BLOCK, SQLI);
		}
		for (int i = 1; i <= 5; i++) {
			login(i, "203.0.113." + i);
		}
		List<WafEventService.Row> rows = newest(200).stream()
				.filter(r -> List.of("early4", "e5").contains(r.event().getEventKey())).toList();
		for (int day : new int[] { 5, 10, 15 }) {
			for (String ip : List.of("203.0.113.4", "203.0.113.5", "203.0.113.6")) {
				event("between", early + day * DAY, ip, SHOP, "/login", ACTION_BLOCK, SQLI);
			}
			db.execute("UPDATE waf_event SET event_time = '" + (early + day * DAY) + "x' WHERE event_key = 'between'");
		}
		assertEquals(List.of(List.of(HINT_FALSE_POSITIVE), List.of(HINT_NO_ACTION)), service.hintsOf(rows, NONE));
	}

	/** 符合的事件比一批多，且同一毫秒的事件跨過批次交界：後面幾批的 IP 照樣計入，每次讀事件都有筆數上限 */
	@Test
	void countsAcrossBatches() {
		int many = WafEventService.ID_CHUNK + 100;
		int tie = WafEventService.ID_CHUNK - 50;
		logins(many + 3, i -> T + Math.min(i, tie), i -> i <= many ? ATTACKER : "203.0.113." + (100 + i - many));
		login(1, "203.0.113.200");
		List<WafEventService.Row> last = newest(1);
		assertEquals("e1", last.get(0).event().getEventKey());
		List<String> reads = new ArrayList<>();
		db.observe((physical, operation, sql, hostBinds) -> {
			if (sql.contains("from waf_event ")) {
				reads.add(sql);
			}
		});
		assertEquals(List.of(List.of(HINT_FALSE_POSITIVE)), service.hintsOf(last, NONE));
		assertFalse(reads.isEmpty());
		reads.forEach(sql -> assertTrue(sql.contains(" limit "), sql));
	}

	/** 兩段各自提早停：早的那段第一批就數滿，不因另一段還沒數滿而讀到底 */
	@Test
	void eachWindowRangeStopsOnItsOwn() {
		logins(WafEventService.ID_CHUNK + 100, i -> T - 20 * DAY + i, i -> "203.0.113." + (1 + i % 5));
		login(1, "203.0.113.200");
		List<WafEventService.Row> rows = newest(2);
		List<String> hostReads = new ArrayList<>();
		db.observe((physical, operation, sql, hostBinds) -> {
			if (sql.contains("from waf_event ") && sql.contains("host = ?")) {
				hostReads.add(sql);
			}
		});
		assertEquals(List.of(List.of(HINT_NO_ACTION), List.of(HINT_SUGGEST_BAN, HINT_FALSE_POSITIVE)), service.hintsOf(rows, NONE));
		assertEquals(2, hostReads.size());
	}

	/** 沒有時間的事件算不出窗口：只有它不判斷門檻，其他事件照常 */
	@Test
	void eventWithoutTimeHasNoThresholdHints() {
		blocks(ATTACKER, 1, 11);
		List<WafEventService.Row> rows = newest(2);
		rows.get(0).event().setEventTime(null);
		assertEquals(List.of(List.of(HINT_NO_ACTION), List.of(HINT_SUGGEST_BAN)), service.hintsOf(rows, NONE));
		assertEquals(List.of(List.of(HINT_ALREADY_BANNED), List.of(HINT_ALREADY_BANNED)), service.hintsOf(rows, ip -> true));
	}

	/** 連線池只有 1 條：名單判斷自己查資料庫時，提示不能正佔著連線 */
	@Test
	void banCheckMayQueryTheDatabase() {
		blocks(ATTACKER, 1, 10);
		assertEquals(List.of(HINT_ALREADY_BANNED), hints(ip -> {
			try {
				return !db.rows("SELECT id FROM waf_event WHERE ip_key = ?", ip).isEmpty();
			} catch (SQLException e) {
				throw new IllegalStateException(e);
			}
		}).get("e10"));
	}

	@Test
	void countFailureThrows() throws Exception {
		block("e1", T, ATTACKER);
		List<WafEventService.Row> rows = newest(1);
		db.execute("DROP TABLE waf_event_rule");
		assertThrows(RuntimeException.class, () -> service.hintsOf(rows, NONE));
		db.execute("DROP TABLE waf_event");
		assertThrows(RuntimeException.class, () -> service.hintsOf(rows, NONE));
	}

	@Test
	void noRowsGiveNoHints() {
		assertEquals(List.of(), service.hintsOf(List.of(), NONE));
	}
}
