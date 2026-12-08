package com.cym.service;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

import com.cym.config.SQLConstants;
import com.cym.model.WafEvent;
import com.cym.model.WafEventRule;
import com.cym.sqlhelper.config.DataSourceEmbed;
import com.cym.sqlhelper.utils.JdbcTemplate;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.sqlhelper.utils.SqlUtils;
import com.cym.sqlhelper.utils.TableUtils;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;

import cn.hutool.core.util.ReflectUtil;

/**
 * WAF 資料庫測試用的隔離資料庫（E-500）。
 * 一般模式（未設 WAF_TEST_ACCEPTANCE=1）：每個 fixture 一個暫存 SQLite 檔，關閉時刪除。
 * 驗收模式：WAF_TEST_DATABASE_TYPE 指定 sqlite／postgresql／mysql；postgresql、mysql 另需 _URL、_USERNAME、_PASSWORD，
 * 缺任何一項即失敗。每個 fixture 在該庫建一個新的 schema（PostgreSQL）或 database（MySQL），關閉時刪除。
 * 表由正式的 TableUtils.initTable 建立，與基線 schema 相同（id VARCHAR(32)，其餘 TEXT）。
 * 建構時改掉的 SQLConstants 靜態值在 close() 或建構失敗時還原。
 */
public final class WafDatabaseFixture implements AutoCloseable {
	public static final String ACCEPTANCE = "WAF_TEST_ACCEPTANCE";

	public final String type;
	public final HikariDataSource dataSource;
	public final JdbcTemplate jdbcTemplate;
	public final SqlHelper sqlHelper;
	public final TableUtils tableUtils;
	private final Path sqliteFile;
	private final String namespace;
	private final String adminUrl;
	private final String username;
	private final String password;
	private final String oldSuffix;
	private final String oldOrderType;
	private final String oldLimitScript;

	private WafDatabaseFixture(String type, HikariDataSource dataSource, Path sqliteFile, String namespace, String adminUrl,
			String username, String password, String oldSuffix, String oldOrderType, String oldLimitScript) {
		this.type = type;
		this.dataSource = dataSource;
		this.sqliteFile = sqliteFile;
		this.namespace = namespace;
		this.adminUrl = adminUrl;
		this.username = username;
		this.password = password;
		this.oldSuffix = oldSuffix;
		this.oldOrderType = oldOrderType;
		this.oldLimitScript = oldLimitScript;
		DataSourceEmbed embed = new DataSourceEmbed();
		embed.setDataSource(dataSource);
		jdbcTemplate = new JdbcTemplate();
		ReflectUtil.setFieldValue(jdbcTemplate, "dataSourceEmbed", embed);
		SqlUtils sqlUtils = new SqlUtils();
		ReflectUtil.setFieldValue(sqlUtils, "jdbcTemplate", jdbcTemplate);
		ReflectUtil.setFieldValue(sqlUtils, "print", false);
		tableUtils = new TableUtils();
		ReflectUtil.setFieldValue(tableUtils, "jdbcTemplate", jdbcTemplate);
		ReflectUtil.setFieldValue(tableUtils, "sqlUtils", sqlUtils);
		sqlHelper = new SqlHelper();
		ReflectUtil.setFieldValue(sqlHelper, "jdbcTemplate", jdbcTemplate);
		ReflectUtil.setFieldValue(sqlHelper, "tableUtils", tableUtils);
		ReflectUtil.setFieldValue(sqlHelper, "print", false);
	}

	public static boolean acceptance() {
		return "1".equals(System.getenv(ACCEPTANCE));
	}

	public static WafDatabaseFixture open() throws Exception {
		String type = "sqlite";
		if (acceptance()) {
			type = require("WAF_TEST_DATABASE_TYPE").trim().toLowerCase(Locale.ROOT);
		}
		String oldSuffix = SQLConstants.SUFFIX;
		String oldOrderType = SQLConstants.ORDER_TYPE_INT;
		String oldLimitScript = SQLConstants.LIMIT_SCRIPT;
		Path sqliteFile = null;
		String namespace = null;
		String adminUrl = null;
		String username = null;
		String password = null;
		HikariDataSource dataSource = null;
		try {
			HikariConfig config = new HikariConfig();
			config.setMaximumPoolSize(1);
			config.setConnectionTimeout(15_000);
			switch (type) {
			case "sqlite" -> {
				sqliteFile = Files.createTempFile("nginxwaf-", ".sqlite");
				config.setJdbcUrl("jdbc:sqlite:" + sqliteFile.toAbsolutePath());
				config.setDriverClassName("org.sqlite.JDBC");
				SQLConstants.SUFFIX = "`";
				SQLConstants.ORDER_TYPE_INT = "SIGNED";
				SQLConstants.LIMIT_SCRIPT = " LIMIT {offset},{limit}";
			}
			case "postgresql", "mysql" -> {
				adminUrl = require("WAF_TEST_DATABASE_URL");
				username = require("WAF_TEST_DATABASE_USERNAME");
				password = require("WAF_TEST_DATABASE_PASSWORD");
				namespace = "waftest_" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
				boolean pg = "postgresql".equals(type);
				try (Connection c = DriverManager.getConnection(adminUrl, username, password)) {
					namespaceDdl(c, type, true, namespace);
				}
				config.setJdbcUrl(adminUrl);
				config.setUsername(username);
				config.setPassword(password);
				if (pg) {
					config.setDriverClassName("org.postgresql.Driver");
					config.setSchema(namespace);
					SQLConstants.SUFFIX = "\"";
					SQLConstants.ORDER_TYPE_INT = "BIGINT";
					SQLConstants.LIMIT_SCRIPT = " LIMIT {limit} offset {offset}";
				} else {
					config.setDriverClassName("com.mysql.cj.jdbc.Driver");
					config.setCatalog(namespace);
					SQLConstants.SUFFIX = "`";
					SQLConstants.ORDER_TYPE_INT = "SIGNED";
					SQLConstants.LIMIT_SCRIPT = " LIMIT {offset},{limit}";
				}
			}
			default -> throw new IllegalArgumentException("Unsupported WAF_TEST_DATABASE_TYPE: " + type);
			}
			dataSource = new HikariDataSource(config);
			return new WafDatabaseFixture(type, dataSource, sqliteFile, namespace, adminUrl, username, password, oldSuffix,
					oldOrderType, oldLimitScript);
		} catch (Exception | Error ex) {
			if (dataSource != null) {
				dataSource.close();
			}
			dropNamespace(type, namespace, adminUrl, username, password);
			if (sqliteFile != null) {
				Files.deleteIfExists(sqliteFile);
			}
			SQLConstants.SUFFIX = oldSuffix;
			SQLConstants.ORDER_TYPE_INT = oldOrderType;
			SQLConstants.LIMIT_SCRIPT = oldLimitScript;
			throw ex;
		}
	}

	private static String require(String name) {
		String value = System.getenv(name);
		if (value == null || value.isBlank()) {
			throw new IllegalStateException(name + " is required when " + ACCEPTANCE + "=1");
		}
		return value;
	}

	/** 用正式的建表流程建出基線的 waf_event、waf_event_rule */
	public void createBaselineTables() throws SQLException {
		tableUtils.initTable(WafEvent.class);
		tableUtils.initTable(WafEventRule.class);
	}

	/** 接上真實 SqlHelper／JdbcTemplate 的 WafEventService */
	public WafEventService service() {
		WafEventService service = new WafEventService();
		service.sqlHelper = sqlHelper;
		service.jdbcTemplate = jdbcTemplate;
		service.countryOf = ip -> "TW";
		return service;
	}

	public void insertEvent(String id, String eventKey, String eventTime, String ipKey, String host) throws SQLException {
		try (Connection c = dataSource.getConnection();
				PreparedStatement ps = c.prepareStatement(
						"INSERT INTO waf_event(id,event_key,event_time,ip,ip_key,host,method,uri,action) VALUES(?,?,?,?,?,?,?,?,?)")) {
			ps.setString(1, id);
			ps.setString(2, eventKey);
			ps.setString(3, eventTime);
			ps.setString(4, ipKey);
			ps.setString(5, ipKey);
			ps.setString(6, host);
			ps.setString(7, "GET");
			ps.setString(8, "/");
			ps.setString(9, "block");
			ps.executeUpdate();
		}
	}

	public void insertRule(String id, String eventId, String alertId, String eventTime) throws SQLException {
		try (Connection c = dataSource.getConnection();
				PreparedStatement ps = c.prepareStatement(
						"INSERT INTO waf_event_rule(id,event_id,alert_id,event_time,rule_name) VALUES(?,?,?,?,?)")) {
			ps.setString(1, id);
			ps.setString(2, eventId);
			ps.setString(3, alertId);
			ps.setString(4, eventTime);
			ps.setString(5, "native_rule:942100");
			ps.executeUpdate();
		}
	}

	/** 執行查詢，每列依欄位順序轉成 Map（欄名小寫） */
	public List<Map<String, Object>> rows(String sql, Object... params) throws SQLException {
		List<Map<String, Object>> out = new ArrayList<>();
		try (Connection c = dataSource.getConnection(); PreparedStatement ps = c.prepareStatement(sql)) {
			for (int i = 0; i < params.length; i++) {
				ps.setObject(i + 1, params[i]);
			}
			try (ResultSet rs = ps.executeQuery()) {
				ResultSetMetaData md = rs.getMetaData();
				while (rs.next()) {
					Map<String, Object> row = new LinkedHashMap<>();
					for (int i = 1; i <= md.getColumnCount(); i++) {
						Object v = rs.getObject(i);
						row.put(md.getColumnLabel(i).toLowerCase(Locale.ROOT), v instanceof Number n ? n.longValue() : v);
					}
					out.add(row);
				}
			}
		}
		return out;
	}

	public void execute(String sql) throws SQLException {
		try (Connection c = dataSource.getConnection(); Statement s = c.createStatement()) {
			s.execute(sql);
		}
	}

	private static final java.util.regex.Pattern NAMESPACE = java.util.regex.Pattern.compile("^[a-z0-9_]+$");

	/** 建立或刪除測試命名空間；名稱先檢查格式，DDL 由資料庫以綁定參數組出（PostgreSQL 用 format %I） */
	private static void namespaceDdl(Connection c, String type, boolean create, String namespace) throws SQLException {
		if (!NAMESPACE.matcher(namespace).matches()) {
			throw new IllegalArgumentException("Invalid test namespace: " + namespace);
		}
		String template;
		if ("postgresql".equals(type)) {
			template = create ? "SELECT format('CREATE SCHEMA %I', ?)" : "SELECT format('DROP SCHEMA IF EXISTS %I CASCADE', ?)";
		} else {
			template = create ? "SELECT CONCAT('CREATE DATABASE `', ?, '` CHARACTER SET utf8mb4')"
					: "SELECT CONCAT('DROP DATABASE IF EXISTS `', ?, '`')";
		}
		String ddl;
		try (PreparedStatement ps = c.prepareStatement(template)) {
			ps.setString(1, namespace);
			try (ResultSet rs = ps.executeQuery()) {
				rs.next();
				ddl = rs.getString(1);
			}
		}
		try (Statement s = c.createStatement()) {
			s.execute(ddl);
		}
	}

	private static void dropNamespace(String type, String namespace, String adminUrl, String username, String password) {
		if (namespace == null) {
			return;
		}
		try (Connection c = DriverManager.getConnection(adminUrl, username, password)) {
			namespaceDdl(c, type, false, namespace);
		} catch (SQLException ignored) {
			// 隔離的測試命名空間；刪不掉不影響結果
		}
	}

	@Override
	public void close() {
		try {
			dataSource.close();
			dropNamespace(type, namespace, adminUrl, username, password);
			if (sqliteFile != null) {
				try {
					Files.deleteIfExists(sqliteFile);
				} catch (Exception ignored) {
					// 暫存檔
				}
			}
		} finally {
			SQLConstants.SUFFIX = oldSuffix;
			SQLConstants.ORDER_TYPE_INT = oldOrderType;
			SQLConstants.LIMIT_SCRIPT = oldLimitScript;
		}
	}
}
