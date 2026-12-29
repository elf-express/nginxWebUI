package com.cym.testsupport;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

import com.cym.config.SQLConstants;
import com.cym.model.WafEvent;
import com.cym.service.WafDatabaseFixture;
import com.cym.sqlhelper.utils.ConditionAndWrapper;

/**
 * InMemorySqlHelper 的 LIKE 與真實資料庫比對（E-867）。
 * 一般模式只比 SQLite；驗收模式（WAF_TEST_ACCEPTANCE=1）另比 WAF_TEST_DATABASE_TYPE 指定的資料庫並印出比對表。
 * SQLite 一律另開記憶體連線，所以在 PostgreSQL、MySQL 的驗收模式下也有結果。
 */
class InMemorySqlHelperLikeTest {
	/** 欄位裡的字串（可為 null）與查詢條件的值 */
	private record Case(String text, String value) {
	}

	/** 表裡只有 id 1 這一列時，預期命中的 id */
	private record LiteralCase(Case input, List<String> expected) {
	}

	/** 一般 LIKE：各資料庫的大小寫規則不同，結果不要求相同 */
	private static final List<Case> LIKE_CASES = List.of(
			new Case("203.0.113.15", ".113.1"),
			new Case("203.0.113.5", ".113.1"),
			new Case("2001:db8::abcd", ":DB8::"),
			new Case("2001:DB8::EF", ":db8::"),
			new Case("a_b", "a_b"),
			new Case("axb", "a_b"),
			new Case("a\nb", "a_b"),
			new Case("ab", "a_b"),
			new Case("100%", "0%"),
			new Case("100\\%", "0%"),
			new Case("100", "%"),
			new Case("100%", "\\"),
			new Case("a\\b", "\\"),
			new Case("a\\b", "a\\b"),
			new Case("ab", "a\\b"),
			new Case("Été", "éT"),
			new Case("Été", "e"),
			new Case("\u212a", "k") /* Kelvin 符號，不是 ASCII 的 K */,
			new Case("防護", "護"),
			new Case("中😀文", "中_文"),
			new Case("aab", "ab"),
			new Case("abc", ""),
			new Case(null, "null"));

	/** IP 篩選（likeLiteralIgnoreCase）：每種資料庫都要相同 */
	private static final List<Case> IP_CASES = List.of(
			new Case("203.0.113.15", ".113.1"),
			new Case("203.0.113.5", ".113.1"),
			new Case("2001:db8::abcd", ":DB8::"),
			new Case("2001:DB8::EF", ":db8::"),
			new Case("203.0.113.5", "_"),
			new Case("203.0.113.5", "%"),
			new Case("203.0.113.5", "\\"),
			new Case("203.0.113.5", "203_0"),
			new Case("fe80::1%eth0_1", "%eth0_"),
			new Case("fe80::1%eth0_1", "!"),
			new Case(null, "null"));

	/** 一般 LIKE 照字面比對：只含 ASCII、大小寫相同，每種資料庫都要等於預期（E-890） */
	private static final List<LiteralCase> LITERAL_CASES = List.of(
			new LiteralCase(new Case("a_b", "a_b"), List.of("1")),
			new LiteralCase(new Case("axb", "a_b"), List.of()),
			new LiteralCase(new Case("100%", "0%"), List.of("1")),
			new LiteralCase(new Case("100", "%"), List.of()),
			new LiteralCase(new Case("a\\b", "a\\b"), List.of("1")),
			new LiteralCase(new Case("ab", "a\\b"), List.of()),
			new LiteralCase(new Case("a!b", "!"), List.of("1")),
			new LiteralCase(new Case("a%b", "!%"), List.of()),
			new LiteralCase(new Case("abc", ""), List.of("1")),
			new LiteralCase(new Case(null, ""), List.of()));

	private static ConditionAndWrapper like(Case c) {
		return new ConditionAndWrapper().like("ip", c.value());
	}

	private static ConditionAndWrapper ipFilter(Case c) {
		return new ConditionAndWrapper().likeLiteralIgnoreCase("ip", c.value());
	}

	private static List<String> inMemoryIds(Case c, ConditionAndWrapper condition) {
		InMemorySqlHelper helper = new InMemorySqlHelper();
		WafEvent event = new WafEvent();
		event.setId("1");
		event.setIp(c.text());
		helper.insert(event);
		return helper.findListByQuery(condition, WafEvent.class).stream().map(WafEvent::getId).toList();
	}

	private static boolean inMemory(Case c, ConditionAndWrapper condition) {
		return inMemoryIds(c, condition).size() == 1;
	}

	/** SQL 由正式的 ConditionWrapper 產生，每次只放一列 */
	private static List<String> matchedIds(Connection conn, Case c, ConditionAndWrapper condition) throws SQLException {
		try (Statement s = conn.createStatement()) {
			s.executeUpdate("DELETE FROM waf_event");
		}
		try (PreparedStatement ps = conn.prepareStatement("INSERT INTO waf_event(id, ip) VALUES('1', ?)")) {
			ps.setString(1, c.text());
			ps.executeUpdate();
		}
		List<String> values = new ArrayList<>();
		String where = condition.build(values);
		try (PreparedStatement ps = conn.prepareStatement("SELECT id FROM waf_event WHERE " + where)) {
			for (int i = 0; i < values.size(); i++) {
				ps.setString(i + 1, values.get(i));
			}
			try (ResultSet rs = ps.executeQuery()) {
				List<String> ids = new ArrayList<>();
				while (rs.next()) {
					ids.add(rs.getString(1));
				}
				return ids;
			}
		}
	}

	private static Connection openSqlite() throws SQLException {
		Connection conn = DriverManager.getConnection("jdbc:sqlite::memory:");
		try (Statement s = conn.createStatement()) {
			s.executeUpdate("CREATE TABLE waf_event(id VARCHAR(32) PRIMARY KEY, ip TEXT)");
		}
		return conn;
	}

	/** 欄位引號由 SQLConstants 決定；沒有 fixture 時用 SQLite 的設定，結束後還原 */
	private static List<String> sqliteIds(Connection conn, Case c, Function<Case, ConditionAndWrapper> condition) throws SQLException {
		String old = SQLConstants.SUFFIX;
		SQLConstants.SUFFIX = "`";
		try {
			return matchedIds(conn, c, condition.apply(c));
		} finally {
			SQLConstants.SUFFIX = old;
		}
	}

	private static boolean sqlite(Connection conn, Case c, Function<Case, ConditionAndWrapper> condition) throws SQLException {
		return sqliteIds(conn, c, condition).size() == 1;
	}

	private static String show(String s) {
		return s == null ? "null" : "`" + s.replace("\n", "⏎") + "`";
	}

	private static String show(boolean matched) {
		return matched ? "命中" : "無";
	}

	@Test
	void likeFollowsSqlite() throws Exception {
		List<String> differences = new ArrayList<>();
		try (Connection conn = openSqlite()) {
			for (Case c : LIKE_CASES) {
				boolean expected = sqlite(conn, c, InMemorySqlHelperLikeTest::like);
				if (expected != inMemory(c, like(c))) {
					differences.add(show(c.text()) + " LIKE " + show(c.value()) + " sqlite=" + expected);
				}
			}
		}
		assertEquals(List.of(), differences);
	}

	@Test
	@EnabledIfEnvironmentVariable(named = WafDatabaseFixture.ACCEPTANCE, matches = "1")
	void likeMatchesRealDatabases() throws Exception {
		List<String> differences = new ArrayList<>();
		try (var f = WafDatabaseFixture.open(); Connection lite = openSqlite()) {
			f.createBaselineTables();
			System.out.println("LIKE-TABLE | 種類 | 字串 | 條件 | InMemory | SQLite | " + f.type + " |");
			for (Case c : LIKE_CASES) {
				print("LIKE", c, inMemory(c, like(c)), sqlite(lite, c, InMemorySqlHelperLikeTest::like), real(f, c, like(c)));
			}
			for (Case c : IP_CASES) {
				boolean memory = inMemory(c, ipFilter(c));
				boolean sqlite = sqlite(lite, c, InMemorySqlHelperLikeTest::ipFilter);
				boolean real = real(f, c, ipFilter(c));
				print("IP", c, memory, sqlite, real);
				if (memory != sqlite || sqlite != real) {
					differences.add(show(c.text()) + " IP " + show(c.value()));
				}
			}
		}
		assertEquals(List.of(), differences);
	}

	@Test
	void literalLikeFollowsSqlite() throws Exception {
		List<String> differences = new ArrayList<>();
		try (Connection lite = openSqlite()) {
			for (LiteralCase c : LITERAL_CASES) {
				compare(c, localIds(lite, c.input()), differences);
			}
		}
		assertEquals(List.of(), differences);
	}

	@Test
	@EnabledIfEnvironmentVariable(named = WafDatabaseFixture.ACCEPTANCE, matches = "1")
	void literalLikeMatchesRealDatabases() throws Exception {
		List<String> differences = new ArrayList<>();
		try (var f = WafDatabaseFixture.open(); Connection lite = openSqlite()) {
			f.createBaselineTables();
			System.out.println("LIKE-TABLE | 種類 | 字串 | 條件 | 預期 | InMemory | SQLite | " + f.type + " |");
			for (LiteralCase c : LITERAL_CASES) {
				Map<String, List<String>> actual = localIds(lite, c.input());
				actual.put(f.type, realIds(f, c.input(), like(c.input())));
				System.out.println("LIKE-TABLE | LITERAL | " + show(c.input().text()) + " | " + show(c.input().value()) + " | " + c.expected()
						+ " | " + actual.get("InMemory") + " | " + actual.get("SQLite") + " | " + actual.get(f.type) + " |");
				compare(c, actual, differences);
			}
		}
		assertEquals(List.of(), differences);
	}

	/** InMemory 與 SQLite 兩端命中的 id，依端名分開 */
	private static Map<String, List<String>> localIds(Connection lite, Case c) throws SQLException {
		Map<String, List<String>> actual = new LinkedHashMap<>();
		actual.put("InMemory", inMemoryIds(c, like(c)));
		actual.put("SQLite", sqliteIds(lite, c, InMemorySqlHelperLikeTest::like));
		return actual;
	}

	/** 每一端先各自對預期，再比各端是否相同；不符的都記下來，跑完全部的列才斷言 */
	private static void compare(LiteralCase c, Map<String, List<String>> actual, List<String> differences) {
		String row = show(c.input().text()) + " LIKE " + show(c.input().value());
		actual.forEach((side, ids) -> {
			if (!c.expected().equals(ids)) {
				differences.add(row + " 預期=" + c.expected() + " " + side + "=" + ids);
			}
		});
		if (new HashSet<>(actual.values()).size() != 1) {
			differences.add(row + " 各端不同 " + actual);
		}
	}

	private static List<String> realIds(WafDatabaseFixture f, Case c, ConditionAndWrapper condition) throws SQLException {
		try (Connection conn = f.dataSource.getConnection()) {
			return matchedIds(conn, c, condition);
		}
	}

	private static boolean real(WafDatabaseFixture f, Case c, ConditionAndWrapper condition) throws SQLException {
		return realIds(f, c, condition).size() == 1;
	}

	private static void print(String kind, Case c, boolean memory, boolean sqlite, boolean real) {
		System.out.println("LIKE-TABLE | " + kind + " | " + show(c.text()) + " | " + show(c.value()) + " | " + show(memory) + " | "
				+ show(sqlite) + " | " + show(real) + " |");
	}
}
