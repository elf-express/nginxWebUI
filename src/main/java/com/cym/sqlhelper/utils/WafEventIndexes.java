package com.cym.sqlhelper.utils;

import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Installs portable secondary indexes for WAF event and rule tables.
 * Failures are logged and left retryable at the next application start.
 */
public final class WafEventIndexes {
	private static final Logger logger = LoggerFactory.getLogger(WafEventIndexes.class);

	private WafEventIndexes() {
	}

	public static void ensureIndexes(JdbcTemplate jdbcTemplate) {
		String product = jdbcTemplate.databaseProductName();
		if ("SQLite".equalsIgnoreCase(product)) {
			ensureSqlite(jdbcTemplate);
		} else if ("PostgreSQL".equalsIgnoreCase(product)) {
			ensurePostgresql(jdbcTemplate);
		} else if (product != null && product.toLowerCase().contains("mysql")) {
			ensureMysql(jdbcTemplate);
		} else {
			logger.warn("WAF index installation skipped for unsupported database product: {}", product);
		}
	}

	private static void ensureSqlite(JdbcTemplate jdbcTemplate) {
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_event_key ON waf_event(event_key)");
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_ip_time_id ON waf_event(ip_key,event_time,id)");
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_time_id ON waf_event(event_time,id)");
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_host_time ON waf_event(host,event_time)");
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_rule_alert_id ON waf_event_rule(alert_id)");
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_rule_event_id ON waf_event_rule(event_id,id)");
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_rule_time ON waf_event_rule(event_time)");
	}

	private static void ensurePostgresql(JdbcTemplate jdbcTemplate) {
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_event_key ON waf_event (md5(event_key))");
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_ip_time_id ON waf_event(ip_key,event_time,id)");
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_time_id ON waf_event(event_time,id)");
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_host_time ON waf_event(host,event_time)");
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_rule_alert_id ON waf_event_rule(alert_id)");
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_rule_event_id ON waf_event_rule(event_id,id)");
		execute(jdbcTemplate, "CREATE INDEX IF NOT EXISTS idx_waf_event_rule_time ON waf_event_rule(event_time)");
	}

	private static void ensureMysql(JdbcTemplate jdbcTemplate) {
		int eventKeyPrefix = jdbcTemplate.mysqlTextIndexPrefix("waf_event", "event_key");
		int ipKeyPrefix = jdbcTemplate.mysqlTextIndexPrefix("waf_event", "ip_key");
		int hostPrefix = jdbcTemplate.mysqlTextIndexPrefix("waf_event", "host");
		execute(jdbcTemplate, "CREATE INDEX idx_waf_event_event_key ON waf_event(event_key(" + eventKeyPrefix + "))");
		execute(jdbcTemplate, "CREATE INDEX idx_waf_event_ip_time_id ON waf_event(ip_key(" + ipKeyPrefix + "),event_time,id)");
		execute(jdbcTemplate, "CREATE INDEX idx_waf_event_time_id ON waf_event(event_time,id)");
		execute(jdbcTemplate, "CREATE INDEX idx_waf_event_host_time ON waf_event(host(" + hostPrefix + "),event_time)");
		execute(jdbcTemplate, "CREATE INDEX idx_waf_event_rule_alert_id ON waf_event_rule(alert_id(" + jdbcTemplate.mysqlTextIndexPrefix("waf_event_rule", "alert_id") + "))");
		execute(jdbcTemplate, "CREATE INDEX idx_waf_event_rule_event_id ON waf_event_rule(event_id(" + jdbcTemplate.mysqlTextIndexPrefix("waf_event_rule", "event_id") + "),id)");
		execute(jdbcTemplate, "CREATE INDEX idx_waf_event_rule_time ON waf_event_rule(event_time)");
	}

	private static void execute(JdbcTemplate jdbcTemplate, String sql) {
		try {
			jdbcTemplate.executeQuietly(sql);
		} catch (RuntimeException ex) {
			logger.warn("Unable to create WAF index with SQL: {}", sql, ex);
		}
	}

	public static List<String> indexSql(String product) {
		if ("PostgreSQL".equalsIgnoreCase(product)) {
			return List.of("idx_waf_event_event_key", "idx_waf_event_ip_time_id", "idx_waf_event_time_id",
					"idx_waf_event_host_time", "idx_waf_event_rule_alert_id", "idx_waf_event_rule_event_id",
					"idx_waf_event_rule_time");
		}
		if ("SQLite".equalsIgnoreCase(product) || (product != null && product.toLowerCase().contains("mysql"))) {
			return List.of("idx_waf_event_event_key", "idx_waf_event_ip_time_id", "idx_waf_event_time_id",
					"idx_waf_event_host_time", "idx_waf_event_rule_alert_id", "idx_waf_event_rule_event_id",
					"idx_waf_event_rule_time");
		}
		return List.of();
	}
}
