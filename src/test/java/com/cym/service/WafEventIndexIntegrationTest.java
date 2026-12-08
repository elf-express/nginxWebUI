package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

import com.cym.model.WafEvent;
import com.cym.sqlhelper.utils.WafEventIndexes;

/** WAF 索引安裝（E-500）：三庫索引齊全、帶資料升級不改資料、重複安裝冪等、長鍵與同前綴鍵維持完整鍵比對 */
class WafEventIndexIntegrationTest {
	/** 索引 → 表；MySQL 欄位與前綴（字元） */
	private static final Map<String, String> TABLES = new LinkedHashMap<>();
	private static final Map<String, String> MYSQL_COLUMNS = new LinkedHashMap<>();
	static {
		index("idx_waf_event_event_key", "waf_event", "event_key(255)");
		index("idx_waf_event_ip_time_id", "waf_event", "ip_key(64),event_time(20),id");
		index("idx_waf_event_time_id", "waf_event", "event_time(20),id");
		index("idx_waf_event_host_time", "waf_event", "host(191),event_time(20)");
		index("idx_waf_event_rule_alert_id", "waf_event_rule", "alert_id(64)");
		index("idx_waf_event_rule_event_id", "waf_event_rule", "event_id(32),id");
		index("idx_waf_event_rule_time", "waf_event_rule", "event_time(20)");
	}

	private static void index(String name, String table, String mysqlColumns) {
		TABLES.put(name, table);
		MYSQL_COLUMNS.put(name, mysqlColumns);
	}

	@Test
	void createsIndexesOnFreshAndUpgradedDatabaseWithoutDataChanges() throws Exception {
		try (WafDatabaseFixture fresh = WafDatabaseFixture.open()) {
			fresh.createBaselineTables();
			assertEquals(List.of(), WafEventIndexes.ensureIndexes(fresh.jdbcTemplate));
			assertEquals(TABLES.keySet(), catalog(fresh).keySet());
			assertEquals(0L, fresh.rows("SELECT COUNT(*) AS n FROM waf_event").get(0).get("n"));
		}
		try (WafDatabaseFixture upgraded = WafDatabaseFixture.open()) {
			upgraded.createBaselineTables();
			String longUri = "/" + "é文😀".repeat(1500);
			upgraded.insertEvent("101", "198.51.100.9|GET|" + longUri + "|1761274217", "1761274217000", "198.51.100.9", "shop.example.test");
			upgraded.insertEvent("102", "198.51.100.9|GET|/.env|1761274218", "1761274218000", "198.51.100.9", null);
			upgraded.insertEvent("103", "2001:db8::1|GET|/a|1761274219", "1761274219000", "2001:db8::1", "BLOG.example.test");
			upgraded.insertRule("201", "101", "1@1761274217", "1761274217000");
			upgraded.insertRule("202", "103", "2@1761274219", "1761274219000");
			List<Map<String, Object>> events = upgraded.rows("SELECT * FROM waf_event ORDER BY id");
			List<Map<String, Object>> rules = upgraded.rows("SELECT * FROM waf_event_rule ORDER BY id");
			assertEquals(List.of(), WafEventIndexes.ensureIndexes(upgraded.jdbcTemplate));
			assertEquals(TABLES.keySet(), catalog(upgraded).keySet());
			assertEquals(events, upgraded.rows("SELECT * FROM waf_event ORDER BY id"));
			assertEquals(rules, upgraded.rows("SELECT * FROM waf_event_rule ORDER BY id"));
			assertEquals(3, events.size());
			assertEquals(2, rules.size());
		}
	}

	@Test
	void longAndCollidingKeysKeepFullIdentity() throws Exception {
		try (WafDatabaseFixture fixture = WafDatabaseFixture.open()) {
			fixture.createBaselineTables();
			assertEquals(List.of(), WafEventIndexes.ensureIndexes(fixture.jdbcTemplate));
			WafEventService service = fixture.service();
			Instant at = Instant.parse("2026-10-24T02:50:17Z");
			// 超過 MySQL 255 字元前綴、PostgreSQL B-tree 單列上限的合法 UTF-8 網址，只在結尾不同
			String prefix = "/search?q=" + "é文😀".repeat(1500);
			assertTrue(prefix.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 3000);
			assertEquals(1, service.store(List.of(hit("1", at, prefix + "/a"))));
			assertEquals(1, service.store(List.of(hit("2", at, prefix + "/b"))));
			// 同一個請求的新 alert：併進完整鍵相同的事件，不新增
			assertEquals(0, service.store(List.of(hit("3", at, prefix + "/a"))));
			assertEquals(0, service.store(List.of(hit("4", at, prefix + "/b"), hit("5", at, prefix + "/a"))));

			List<WafEvent> events = fixture.sqlHelper.findAll(WafEvent.class);
			assertEquals(2, events.size());
			Map<String, String> idByKey = new TreeMap<>();
			for (WafEvent e : events) {
				idByKey.put(e.getEventKey(), e.getId());
			}
			String keyA = "198.51.100.9|GET|" + prefix + "/a|" + at.getEpochSecond();
			String keyB = "198.51.100.9|GET|" + prefix + "/b|" + at.getEpochSecond();
			assertEquals(java.util.Set.of(keyA, keyB), idByKey.keySet());
			Map<String, String> eventOfAlert = new TreeMap<>();
			for (Map<String, Object> r : fixture.rows("SELECT alert_id, event_id FROM waf_event_rule")) {
				eventOfAlert.put(String.valueOf(r.get("alert_id")).split("@")[0], String.valueOf(r.get("event_id")));
			}
			assertEquals(Map.of("1", idByKey.get(keyA), "2", idByKey.get(keyB), "3", idByKey.get(keyA), "4", idByKey.get(keyB),
					"5", idByKey.get(keyA)), eventOfAlert);
		}
	}

	@Test
	void allSevenIndexesExistAfterInstall() throws Exception {
		try (WafDatabaseFixture fixture = WafDatabaseFixture.open()) {
			fixture.createBaselineTables();
			assertEquals(List.of(), WafEventIndexes.ensureIndexes(fixture.jdbcTemplate));
			Map<String, String> catalog = catalog(fixture);
			assertEquals(TABLES.keySet(), catalog.keySet());
			for (Map.Entry<String, String> e : catalog.entrySet()) {
				assertTrue(e.getValue().startsWith(TABLES.get(e.getKey()) + ":"), e.getKey() + " -> " + e.getValue());
			}
			if ("mysql".equals(fixture.type)) {
				for (String name : TABLES.keySet()) {
					assertEquals(TABLES.get(name) + ":" + MYSQL_COLUMNS.get(name), catalog.get(name));
				}
			}
			for (String name : TABLES.keySet()) {
				String def = catalog.get(name);
				String cols = MYSQL_COLUMNS.get(name).replaceAll("\\(\\d+\\)", "");
				if ("sqlite".equals(fixture.type)) {
					assertTrue(def.endsWith(" ON " + TABLES.get(name) + "(" + cols + ")"), def);
				}
				if ("postgresql".equals(fixture.type)) {
					String keys = "idx_waf_event_event_key".equals(name) ? "md5(event_key)" : cols.replace(",", ", ");
					assertTrue(def.endsWith(" USING btree (" + keys + ")"), def);
				}
			}
		}
	}

	@Test
	void reinstallIsIdempotent() throws Exception {
		try (WafDatabaseFixture fixture = WafDatabaseFixture.open()) {
			fixture.createBaselineTables();
			fixture.insertEvent("101", "198.51.100.9|GET|/.env|1761274217", "1761274217000", "198.51.100.9", "shop.example.test");
			assertEquals(List.of(), WafEventIndexes.ensureIndexes(fixture.jdbcTemplate));
			Map<String, String> first = catalog(fixture);
			List<Map<String, Object>> rows = fixture.rows("SELECT * FROM waf_event ORDER BY id");
			assertEquals(List.of(), WafEventIndexes.ensureIndexes(fixture.jdbcTemplate));
			assertEquals(List.of(), WafEventIndexes.ensureIndexes(fixture.jdbcTemplate));
			assertEquals(first, catalog(fixture));
			assertEquals(rows, fixture.rows("SELECT * FROM waf_event ORDER BY id"));
		}
	}

	@Test
	void missingTablesAreReportedWithoutFailing() throws Exception {
		try (WafDatabaseFixture fixture = WafDatabaseFixture.open()) {
			assertEquals(new ArrayList<>(TABLES.keySet()), WafEventIndexes.ensureIndexes(fixture.jdbcTemplate));
			fixture.createBaselineTables();
			// 下次啟動重試
			assertEquals(List.of(), WafEventIndexes.ensureIndexes(fixture.jdbcTemplate));
		}
	}

	@Test
	void mismatchedIndexIsKeptAndReported() throws Exception {
		try (WafDatabaseFixture fixture = WafDatabaseFixture.open()) {
			fixture.createBaselineTables();
			fixture.execute("mysql".equals(fixture.type) ? "CREATE INDEX idx_waf_event_time_id ON waf_event(event_time(10))"
					: "CREATE INDEX idx_waf_event_time_id ON waf_event(event_time)");
			String before = catalog(fixture).get("idx_waf_event_time_id");
			assertEquals(List.of("idx_waf_event_time_id"), WafEventIndexes.ensureIndexes(fixture.jdbcTemplate));
			Map<String, String> catalog = catalog(fixture);
			assertEquals(before, catalog.get("idx_waf_event_time_id"));
			assertEquals(TABLES.keySet(), catalog.keySet());
		}
	}

	@Test
	void moreThanOneChunkOfKeysIsStoredOnce() throws Exception {
		try (WafDatabaseFixture fixture = WafDatabaseFixture.open()) {
			fixture.createBaselineTables();
			assertEquals(List.of(), WafEventIndexes.ensureIndexes(fixture.jdbcTemplate));
			WafEventService service = fixture.service();
			Instant at = Instant.parse("2026-10-24T02:50:17Z");
			List<WafAlertParser.Hit> first = new ArrayList<>();
			List<WafAlertParser.Hit> second = new ArrayList<>();
			for (int i = 0; i < 501; i++) {
				first.add(hit("a" + i, at, "/p/" + i));
				second.add(hit("b" + i, at, "/p/" + i));
			}
			assertEquals(501, service.store(first));
			assertEquals(0, service.store(second));
			assertEquals(501L, fixture.rows("SELECT COUNT(*) AS n FROM waf_event").get(0).get("n"));
			assertEquals(1002L, fixture.rows("SELECT COUNT(*) AS n FROM waf_event_rule").get(0).get("n"));
		}
	}

	/** 驗收模式：帶 5 萬筆事件與規則安裝索引，輸出耗時、索引清單、EXPLAIN、重啟後清單與 MySQL 鍵長 */
	@Test
	@EnabledIfEnvironmentVariable(named = "WAF_TEST_ACCEPTANCE", matches = "1")
	void installMetricsOnSeededTables() throws Exception {
		int n = 50_000;
		try (WafDatabaseFixture fixture = WafDatabaseFixture.open()) {
			fixture.createBaselineTables();
			seed(fixture, n);
			long t0 = System.nanoTime();
			List<String> missing = WafEventIndexes.ensureIndexes(fixture.jdbcTemplate);
			long installMs = (System.nanoTime() - t0) / 1_000_000;
			assertEquals(List.of(), missing);
			Map<String, String> catalog = catalog(fixture);
			report(fixture, "install_ms=" + installMs + " rows=" + n);
			catalog.forEach((k, v) -> report(fixture, "index " + k + " = " + v));
			analyze(fixture);
			long base = 1_760_000_000_000L;
			String key = ipOf(1007) + "|GET|/p/1007|" + (base + 1007L * 1000) / 1000;
			if ("postgresql".equals(fixture.type)) {
				explain(fixture, "event_key", "SELECT * FROM waf_event WHERE md5(event_key) IN (md5(?)) AND event_key IN (?)", key, key);
			} else {
				explain(fixture, "event_key", "SELECT * FROM waf_event WHERE event_key IN (?)", key);
			}
			String order = " ORDER BY CAST(event_time AS " + ("postgresql".equals(fixture.type) ? "BIGINT" : "SIGNED")
					+ ") DESC, CAST(id AS " + ("postgresql".equals(fixture.type) ? "BIGINT" : "SIGNED") + ") DESC LIMIT 20";
			explain(fixture, "ip", "SELECT * FROM waf_event WHERE ip_key = ?" + order, ipOf(1007));
			explain(fixture, "time_range", "SELECT * FROM waf_event WHERE event_time >= ? AND event_time < ?" + order,
					String.valueOf(base + 1000L * 1000), String.valueOf(base + 1100L * 1000));
			explain(fixture, "host", "SELECT * FROM waf_event WHERE host = ?" + order, "site-7.example");
			explain(fixture, "rule_alert_id", "SELECT * FROM waf_event_rule WHERE alert_id IN (?)", "1007@" + (base + 1007L * 1000) / 1000);
			explain(fixture, "rule_event_id", "SELECT * FROM waf_event_rule WHERE event_id IN (?)", String.valueOf(900_000_000_000L + 1007));
			long t1 = System.nanoTime();
			assertEquals(List.of(), WafEventIndexes.ensureIndexes(fixture.jdbcTemplate));
			long restartMs = (System.nanoTime() - t1) / 1_000_000;
			assertEquals(catalog, catalog(fixture));
			report(fixture, "restart_ms=" + restartMs + " indexes=" + catalog(fixture).keySet());
			if ("mysql".equals(fixture.type)) {
				for (Map<String, Object> r : fixture.rows("SELECT s.index_name AS idx, SUM(COALESCE(s.sub_part, c.character_maximum_length) * cs.maxlen) AS bytes "
						+ "FROM information_schema.statistics s JOIN information_schema.columns c ON c.table_schema = s.table_schema "
						+ "AND c.table_name = s.table_name AND c.column_name = s.column_name "
						+ "JOIN information_schema.character_sets cs ON cs.character_set_name = c.character_set_name "
						+ "WHERE s.table_schema = DATABASE() AND s.index_name LIKE 'idx_waf_%' GROUP BY s.index_name ORDER BY s.index_name")) {
					report(fixture, "key_bytes " + r.get("idx") + " = " + r.get("bytes"));
				}
			}
		}
	}

	private static WafAlertParser.Hit hit(String alertId, Instant at, String uri) {
		return new WafAlertParser.Hit(alertId, at, "198.51.100.9", "shop.example.test", "GET", uri, "ua", true,
				List.of(new WafAlertParser.Rule("native_rule:942100", "crs", "sqli", "SQL Injection")));
	}

	private static String ipOf(int i) {
		return "10.0." + (i % 1000 / 250) + "." + (i % 250);
	}

	private static void seed(WafDatabaseFixture fixture, int n) throws SQLException {
		long base = 1_760_000_000_000L;
		try (Connection c = fixture.dataSource.getConnection()) {
			c.setAutoCommit(false);
			try (PreparedStatement ev = c.prepareStatement(
					"INSERT INTO waf_event(id,event_key,event_time,ip,ip_key,host,method,uri,action) VALUES(?,?,?,?,?,?,?,?,?)");
					PreparedStatement ru = c.prepareStatement("INSERT INTO waf_event_rule(id,event_id,alert_id,event_time,rule_name) VALUES(?,?,?,?,?)")) {
				for (int i = 0; i < n; i++) {
					long time = base + i * 1000L;
					String ip = ipOf(i);
					String id = String.valueOf(900_000_000_000L + i);
					ev.setString(1, id);
					ev.setString(2, ip + "|GET|/p/" + i + "|" + time / 1000);
					ev.setString(3, String.valueOf(time));
					ev.setString(4, ip);
					ev.setString(5, ip);
					ev.setString(6, "site-" + (i % 2000) + ".example");
					ev.setString(7, "GET");
					ev.setString(8, "/p/" + i);
					ev.setString(9, "block");
					ev.addBatch();
					ru.setString(1, String.valueOf(800_000_000_000L + i));
					ru.setString(2, id);
					ru.setString(3, i + "@" + time / 1000);
					ru.setString(4, String.valueOf(time));
					ru.setString(5, "native_rule:942100");
					ru.addBatch();
					if (i % 1000 == 999) {
						ev.executeBatch();
						ru.executeBatch();
					}
				}
				ev.executeBatch();
				ru.executeBatch();
			}
			c.commit();
			c.setAutoCommit(true);
		}
	}

	private static void analyze(WafDatabaseFixture fixture) throws SQLException {
		switch (fixture.type) {
		case "postgresql" -> fixture.execute("ANALYZE");
		case "mysql" -> {
			fixture.rows("ANALYZE TABLE waf_event, waf_event_rule");
		}
		default -> fixture.execute("ANALYZE");
		}
	}

	private static void explain(WafDatabaseFixture fixture, String label, String sql, Object... params) throws SQLException {
		String prefix = "sqlite".equals(fixture.type) ? "EXPLAIN QUERY PLAN " : "EXPLAIN ";
		for (Map<String, Object> r : fixture.rows(prefix + sql, params)) {
			if ("mysql".equals(fixture.type)) {
				report(fixture, "explain " + label + ": table=" + r.get("table") + " type=" + r.get("type") + " key=" + r.get("key")
						+ " key_len=" + r.get("key_len") + " rows=" + r.get("rows") + " extra=" + r.get("extra"));
			} else if ("sqlite".equals(fixture.type)) {
				report(fixture, "explain " + label + ": " + r.get("detail"));
			} else {
				report(fixture, "explain " + label + ": " + r.values().iterator().next());
			}
		}
	}

	private static void report(WafDatabaseFixture fixture, String line) {
		System.out.println("E500-METRIC [" + fixture.type + "] " + line);
	}

	/** 各庫的索引目錄：索引名 → 「表:定義」 */
	static Map<String, String> catalog(WafDatabaseFixture fixture) throws SQLException {
		Map<String, String> out = new TreeMap<>();
		switch (fixture.type) {
		case "sqlite" -> {
			for (Map<String, Object> r : fixture.rows("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_waf_%'")) {
				out.put(String.valueOf(r.get("name")), r.get("tbl_name") + ":" + r.get("sql"));
			}
		}
		case "postgresql" -> {
			for (Map<String, Object> r : fixture.rows("SELECT indexname, tablename, indexdef FROM pg_indexes "
					+ "WHERE schemaname = current_schema() AND indexname LIKE 'idx_waf_%'")) {
				out.put(String.valueOf(r.get("indexname")), r.get("tablename") + ":" + r.get("indexdef"));
			}
		}
		case "mysql" -> {
			Map<String, List<String>> cols = new TreeMap<>();
			Map<String, String> tables = new TreeMap<>();
			for (Map<String, Object> r : fixture.rows("SELECT index_name AS idx, table_name AS tbl, column_name AS col, sub_part AS sub "
					+ "FROM information_schema.statistics WHERE table_schema = DATABASE() AND index_name LIKE 'idx_waf_%' "
					+ "ORDER BY index_name, seq_in_index")) {
				String name = String.valueOf(r.get("idx"));
				tables.put(name, String.valueOf(r.get("tbl")));
				cols.computeIfAbsent(name, k -> new ArrayList<>()).add(r.get("col") + (r.get("sub") == null ? "" : "(" + r.get("sub") + ")"));
			}
			cols.forEach((name, c) -> out.put(name, tables.get(name) + ":" + String.join(",", c)));
		}
		default -> throw new IllegalStateException(fixture.type);
		}
		return out;
	}
}
