package com.cym.service;

import com.cym.sqlhelper.utils.WafEventIndexes;
import org.junit.jupiter.api.Test;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class WafEventIndexIntegrationTest {
	@Test
	void createsIndexesOnFreshAndUpgradedDatabaseWithoutDataChanges() throws Exception {
		try (WafDatabaseFixture fixture = WafDatabaseFixture.openRequired()) {
			try (Connection connection = fixture.dataSource.getConnection(); Statement statement = connection.createStatement()) {
				statement.executeUpdate("INSERT INTO waf_event(id,event_key,event_time,host) VALUES('1','/cb/原始','100','example.com')");
			}
			WafEventIndexes.ensureIndexes(fixture.jdbcTemplate);
			WafEventIndexes.ensureIndexes(fixture.jdbcTemplate);
			List<String> names = fixture.type.equals("sqlite")
					? sqliteIndexes(fixture)
					: List.of();
			if (fixture.type.equals("sqlite")) {
				assertFalse(names.isEmpty());
				assertTrue(names.contains("idx_waf_event_event_key"));
			}
			try (Connection connection = fixture.dataSource.getConnection(); Statement statement = connection.createStatement()) {
				ResultSet result = statement.executeQuery("SELECT COUNT(*) FROM waf_event");
				result.next();
				assertTrue(result.getInt(1) == 1);
			}
		}
	}

	@Test
	void longAndCollidingKeysKeepFullIdentity() throws Exception {
		try (WafDatabaseFixture fixture = WafDatabaseFixture.openRequired()) {
			String prefix = "/" + "é文".repeat(2000);
			try (Connection connection = fixture.dataSource.getConnection(); Statement statement = connection.createStatement()) {
				statement.executeUpdate("INSERT INTO waf_event(id,event_key,event_time,host) VALUES('1','" + prefix + "/a','100','a')");
				statement.executeUpdate("INSERT INTO waf_event(id,event_key,event_time,host) VALUES('2','" + prefix + "/b','100','a')");
			}
			WafEventIndexes.ensureIndexes(fixture.jdbcTemplate);
			try (Connection connection = fixture.dataSource.getConnection(); Statement statement = connection.createStatement()) {
				ResultSet result = statement.executeQuery("SELECT COUNT(DISTINCT event_key) FROM waf_event");
				result.next();
				assertTrue(result.getInt(1) == 2);
			}
		}
	}

	private List<String> sqliteIndexes(WafDatabaseFixture fixture) throws Exception {
		List<String> names = new ArrayList<>();
		try (Connection connection = fixture.dataSource.getConnection(); Statement statement = connection.createStatement()) {
			ResultSet result = statement.executeQuery("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_waf_%'");
			while (result.next()) {
				names.add(result.getString(1));
			}
		}
		return names;
	}
}
