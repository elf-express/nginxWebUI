package com.cym.sqlhelper.utils;

import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * WAF 事件表與規則表的查詢索引（E-500）。啟動時由 SqlHelper.start() 在建表欄位之後呼叫。
 * 單一索引建不起來只記 WARN、不中斷啟動，下次啟動重試；回傳安裝後仍缺少的索引名稱。
 * MySQL 的 TEXT 欄位用固定字元數前綴（utf8mb4），同名但欄位或前綴不同的索引不刪不改，列為缺少。
 */
public final class WafEventIndexes {
	private static final Logger logger = LoggerFactory.getLogger(WafEventIndexes.class);

	/** 欄位；mysqlPrefix 為 MySQL 前綴字元數，null 表示完整值（id 是 VARCHAR(32)） */
	record Column(String name, Integer mysqlPrefix) {
		String mysql() {
			return mysqlPrefix == null ? name : name + "(" + mysqlPrefix + ")";
		}
	}

	record Index(String name, String table, List<Column> columns) {
		String mysqlSignature() {
			return columns.stream().map(Column::mysql).collect(Collectors.joining(","));
		}
	}

	static final List<Index> INDEXES = List.of(
			new Index("idx_waf_event_event_key", "waf_event", List.of(col("event_key", 255))),
			new Index("idx_waf_event_ip_time_id", "waf_event", List.of(col("ip_key", 64), col("event_time", 20), col("id", null))),
			new Index("idx_waf_event_time_id", "waf_event", List.of(col("event_time", 20), col("id", null))),
			new Index("idx_waf_event_host_time", "waf_event", List.of(col("host", 191), col("event_time", 20))),
			new Index("idx_waf_event_rule_alert_id", "waf_event_rule", List.of(col("alert_id", 64))),
			new Index("idx_waf_event_rule_event_id", "waf_event_rule", List.of(col("event_id", 32), col("id", null))),
			new Index("idx_waf_event_rule_time", "waf_event_rule", List.of(col("event_time", 20))));

	private enum Dialect {
		SQLITE, POSTGRESQL, MYSQL
	}

	private WafEventIndexes() {
	}

	private static Column col(String name, Integer mysqlPrefix) {
		return new Column(name, mysqlPrefix);
	}

	/** 建立缺少的 WAF 索引，回傳安裝後仍缺少（或 MySQL 上定義不符）的索引名稱；全部存在時為空清單 */
	public static List<String> ensureIndexes(JdbcTemplate jdbcTemplate) {
		String product = jdbcTemplate.databaseProductName();
		Dialect dialect = dialect(product);
		if (dialect == null) {
			logger.warn("WAF index installation skipped for unsupported database product: {}", product);
			return names(INDEXES);
		}
		Map<String, String> existing = catalog(jdbcTemplate, dialect);
		for (Index index : INDEXES) {
			String found = existing.get(index.name());
			if (found == null) {
				create(jdbcTemplate, dialect, index);
			} else if (!matches(dialect, index, found)) {
				logger.warn("WAF index {} on {} exists with a different definition ({}); expected {}; left unchanged", index.name(),
						index.table(), found, columns(dialect, index));
			}
		}
		Map<String, String> installed = catalog(jdbcTemplate, dialect);
		List<Index> missing = new ArrayList<>();
		for (Index index : INDEXES) {
			String found = installed.get(index.name());
			if (found == null || !matches(dialect, index, found)) {
				missing.add(index);
			}
		}
		if (!missing.isEmpty()) {
			Map<String, List<String>> byTable = new LinkedHashMap<>();
			for (Index index : missing) {
				byTable.computeIfAbsent(index.table(), k -> new ArrayList<>()).add(index.name());
			}
			logger.warn("WAF indexes missing on {}: {}; retried at next start", dialect, byTable);
		}
		return names(missing);
	}

	private static List<String> names(List<Index> indexes) {
		return indexes.stream().map(Index::name).toList();
	}

	private static Dialect dialect(String product) {
		if (product == null) {
			return null;
		}
		String p = product.toLowerCase(Locale.ROOT);
		if (p.equals("sqlite")) {
			return Dialect.SQLITE;
		}
		if (p.equals("postgresql")) {
			return Dialect.POSTGRESQL;
		}
		if (p.contains("mysql")) {
			return Dialect.MYSQL;
		}
		return null;
	}

	private static void create(JdbcTemplate jdbcTemplate, Dialect dialect, Index index) {
		String sql = createSql(dialect, index);
		try {
			jdbcTemplate.executeDdl(sql);
		} catch (SQLException | RuntimeException ex) {
			logger.warn("Unable to create WAF index {} on {} ({}): {}", index.name(), index.table(), dialect, ex.getMessage());
		}
	}

	private static String createSql(Dialect dialect, Index index) {
		return switch (dialect) {
		case SQLITE, POSTGRESQL -> "CREATE INDEX IF NOT EXISTS " + index.name() + " ON " + index.table() + "(" + columns(dialect, index) + ")";
		case MYSQL -> "CREATE INDEX " + index.name() + " ON " + index.table() + "(" + columns(dialect, index) + ")";
		};
	}

	/** 各庫的索引鍵：PostgreSQL 的 event key 用 md5 表達式，MySQL 帶前綴，其餘為完整欄位 */
	private static String columns(Dialect dialect, Index index) {
		if (dialect == Dialect.MYSQL) {
			return index.mysqlSignature();
		}
		if (dialect == Dialect.POSTGRESQL && "idx_waf_event_event_key".equals(index.name())) {
			return "md5(event_key)";
		}
		return index.columns().stream().map(Column::name).collect(Collectors.joining(","));
	}

	/** 同名索引是否就是預期的索引：表、欄位順序（MySQL 含前綴；PostgreSQL 為 btree 與鍵表達式）都相同 */
	private static boolean matches(Dialect dialect, Index index, String found) {
		String keys = columns(dialect, index);
		return found.equals(index.table() + ":" + (dialect == Dialect.POSTGRESQL ? "btree(" + keys + ")" : keys));
	}

	/** 索引目錄：索引名 → 「表:鍵」；查不到目錄時回空，等同全部缺少 */
	private static Map<String, String> catalog(JdbcTemplate jdbcTemplate, Dialect dialect) {
		Set<String> tables = new LinkedHashSet<>();
		for (Index index : INDEXES) {
			tables.add(index.table());
		}
		Object[] params = tables.toArray();
		String marks = String.join(",", Collections.nCopies(params.length, "?"));
		Map<String, String> out = new LinkedHashMap<>();
		try {
			switch (dialect) {
			case SQLITE -> {
				Map<String, List<String>> columns = new LinkedHashMap<>();
				Map<String, String> tableOf = new LinkedHashMap<>();
				for (Map<String, Object> r : jdbcTemplate.queryForList("SELECT m.name AS idx, m.tbl_name AS tbl, i.name AS col "
						+ "FROM sqlite_master m JOIN pragma_index_info(m.name) i WHERE m.type = 'index' AND m.tbl_name IN (" + marks + ") "
						+ "ORDER BY m.name, i.seqno", params)) {
					String name = str(r, "idx");
					tableOf.put(name, str(r, "tbl"));
					columns.computeIfAbsent(name, k -> new ArrayList<>()).add(str(r, "col"));
				}
				columns.forEach((name, cols) -> out.put(name, tableOf.get(name) + ":" + String.join(",", cols)));
			}
			case POSTGRESQL -> {
				for (Map<String, Object> r : jdbcTemplate.queryForList("SELECT indexname AS idx, tablename AS tbl, indexdef AS def FROM pg_indexes "
						+ "WHERE schemaname = current_schema() AND tablename IN (" + marks + ")", params)) {
					String def = str(r, "def");
					int using = def == null ? -1 : def.indexOf(" USING ");
					String keys = using < 0 ? String.valueOf(def) : def.substring(using + " USING ".length()).replaceAll("\\s+", "");
					out.put(str(r, "idx"), str(r, "tbl") + ":" + keys);
				}
			}
			case MYSQL -> {
				Map<String, List<String>> columns = new LinkedHashMap<>();
				Map<String, String> tableOf = new LinkedHashMap<>();
				for (Map<String, Object> r : jdbcTemplate.queryForList(
						"SELECT index_name AS idx, table_name AS tbl, column_name AS col, sub_part AS sub FROM information_schema.statistics "
								+ "WHERE table_schema = DATABASE() AND table_name IN (" + marks + ") ORDER BY table_name, index_name, seq_in_index",
						params)) {
					String name = str(r, "idx");
					tableOf.put(name, str(r, "tbl"));
					String sub = str(r, "sub");
					columns.computeIfAbsent(name, k -> new ArrayList<>()).add(str(r, "col") + (sub == null ? "" : "(" + sub + ")"));
				}
				columns.forEach((name, cols) -> out.put(name, tableOf.get(name) + ":" + String.join(",", cols)));
			}
			}
		} catch (RuntimeException ex) {
			logger.warn("Unable to read WAF index catalog ({}): {}", dialect, ex.getMessage());
		}
		return out;
	}

	private static String str(Map<String, Object> row, String key) {
		for (Map.Entry<String, Object> e : row.entrySet()) {
			if (e.getKey().equalsIgnoreCase(key)) {
				return e.getValue() == null ? null : String.valueOf(e.getValue());
			}
		}
		return null;
	}
}
