package com.cym.service;

import com.cym.config.SQLConstants;
import com.cym.sqlhelper.config.DataSourceEmbed;
import com.cym.sqlhelper.utils.JdbcTemplate;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.Statement;

public final class WafDatabaseFixture implements AutoCloseable {
	public final String type;
	public final HikariDataSource dataSource;
	public final DataSourceEmbed dataSourceEmbed;
	public final JdbcTemplate jdbcTemplate;
	private final Path sqliteFile;

	private WafDatabaseFixture(String type, HikariDataSource dataSource, Path sqliteFile) {
		this.type = type;
		this.dataSource = dataSource;
		this.sqliteFile = sqliteFile;
		this.dataSourceEmbed = new DataSourceEmbed();
		this.dataSourceEmbed.setDataSource(dataSource);
		this.jdbcTemplate = new JdbcTemplate();
		java.lang.reflect.Field field;
		try {
			field = JdbcTemplate.class.getDeclaredField("dataSourceEmbed");
			field.setAccessible(true);
			field.set(jdbcTemplate, dataSourceEmbed);
		} catch (ReflectiveOperationException ex) {
			throw new IllegalStateException(ex);
		}
	}

	public static WafDatabaseFixture openRequired() throws Exception {
		String type = System.getenv("WAF_TEST_DATABASE_TYPE");
		if (type == null || type.isBlank()) {
			throw new IllegalStateException("WAF_TEST_DATABASE_TYPE is required for isolated WAF database tests");
		}
		type = type.trim().toLowerCase();
		HikariConfig config = new HikariConfig();
		Path sqliteFile = null;
		if ("sqlite".equals(type)) {
			sqliteFile = Files.createTempFile("nginxwaf-", ".sqlite");
			config.setJdbcUrl("jdbc:sqlite:" + sqliteFile.toAbsolutePath());
			config.setDriverClassName("org.sqlite.JDBC");
			SQLConstants.SUFFIX = "`";
			SQLConstants.ORDER_TYPE_INT = "SIGNED";
			SQLConstants.LIMIT_SCRIPT = " LIMIT {offset},{limit}";
		} else if ("postgresql".equals(type)) {
			require("WAF_TEST_DATABASE_URL");
			config.setJdbcUrl(System.getenv("WAF_TEST_DATABASE_URL"));
			config.setUsername(require("WAF_TEST_DATABASE_USERNAME"));
			config.setPassword(require("WAF_TEST_DATABASE_PASSWORD"));
			config.setDriverClassName("org.postgresql.Driver");
			SQLConstants.SUFFIX = "\"";
			SQLConstants.ORDER_TYPE_INT = "BIGINT";
			SQLConstants.LIMIT_SCRIPT = " LIMIT {limit} offset {offset}";
		} else if ("mysql".equals(type)) {
			require("WAF_TEST_DATABASE_URL");
			config.setJdbcUrl(System.getenv("WAF_TEST_DATABASE_URL"));
			config.setUsername(require("WAF_TEST_DATABASE_USERNAME"));
			config.setPassword(require("WAF_TEST_DATABASE_PASSWORD"));
			config.setDriverClassName("com.mysql.cj.jdbc.Driver");
			SQLConstants.SUFFIX = "`";
			SQLConstants.ORDER_TYPE_INT = "SIGNED";
			SQLConstants.LIMIT_SCRIPT = " LIMIT {offset},{limit}";
		} else {
			throw new IllegalArgumentException("Unsupported WAF_TEST_DATABASE_TYPE: " + type);
		}
		config.setMaximumPoolSize(2);
		HikariDataSource dataSource = new HikariDataSource(config);
		WafDatabaseFixture fixture = new WafDatabaseFixture(type, dataSource, sqliteFile);
		fixture.createWafTables();
		return fixture;
	}

	private static String require(String name) {
		String value = System.getenv(name);
		if (value == null || value.isBlank()) {
			throw new IllegalStateException(name + " is required");
		}
		return value;
	}

	private void createWafTables() throws Exception {
		try (Connection connection = dataSource.getConnection(); Statement statement = connection.createStatement()) {
			statement.execute("CREATE TABLE waf_event (id TEXT PRIMARY KEY, event_key TEXT, event_time TEXT, ip TEXT, ip_key TEXT, "
					+ "country TEXT, host TEXT, method TEXT, uri TEXT, user_agent TEXT, rule_source TEXT, categories TEXT, "
					+ "action TEXT, message TEXT, create_time TEXT, update_time TEXT)");
			statement.execute("CREATE TABLE waf_event_rule (id TEXT PRIMARY KEY, event_id TEXT, alert_id TEXT, event_time TEXT, "
					+ "rule_name TEXT, rule_source TEXT, category TEXT, message TEXT, create_time TEXT, update_time TEXT)");
		}
	}

	@Override
	public void close() {
		dataSource.close();
		if (sqliteFile != null) {
			try {
				Files.deleteIfExists(sqliteFile);
			} catch (Exception ignored) {
			}
		}
	}
}
