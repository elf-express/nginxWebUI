package com.cym.model;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.sql.Connection;
import java.sql.ResultSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.WafDatabaseFixture;

/**
 * E-763: admin.auto_key_time is added by the startup {@code TableUtils.initTable}, without touching the
 * accounts already stored. No time recorded stays null, because E-650 treats that as an expired key.
 */
class AdminAutoKeyTimeTest {
	private static final Long MILLIS = 1790000000123L;

	private WafDatabaseFixture db;

	@BeforeEach
	void open() throws Exception {
		db = WafDatabaseFixture.open();
	}

	@AfterEach
	void close() {
		db.close();
	}

	/** The part of SqlHelper.start() that touches admin. */
	private void startup() throws Exception {
		db.tableUtils.initTable(Admin.class);
	}

	/** The admin table as it was before E-763; only ever run on the fixture's throwaway database. */
	private void oldTable() throws Exception {
		startup();
		db.execute("ALTER TABLE admin DROP COLUMN auto_key_time");
		assertEquals(0, autoKeyTimeColumns());
	}

	private List<Map<String, Object>> rows() throws Exception {
		return db.rows("SELECT * FROM admin ORDER BY id");
	}

	/** Counted from the driver metadata: a result row is a map and would hide a duplicate. */
	private int autoKeyTimeColumns() throws Exception {
		int count = 0;
		try (Connection c = db.dataSource.getConnection();
				ResultSet rs = c.getMetaData().getColumns(c.getCatalog(), c.getSchema(), "admin", null)) {
			while (rs.next()) {
				if ("auto_key_time".equalsIgnoreCase(rs.getString("COLUMN_NAME"))) {
					count++;
				}
			}
		}
		return count;
	}

	private static Admin account(Long autoKeyTime) {
		Admin admin = new Admin();
		admin.setName("bob");
		admin.setAutoKey("key-1");
		admin.setAutoKeyTime(autoKeyTime);
		return admin;
	}

	private Long storedTime(String id) {
		return db.sqlHelper.findById(id, Admin.class).getAutoKeyTime();
	}

	@Test
	void addsColumnToExistingTable() throws Exception {
		oldTable();
		// auth, api and type have @InitValue: left null they would be backfilled by startup()
		db.execute("INSERT INTO admin(id,name,pass,auto_key,auth,api,type)"
				+ " VALUES('a1','bob','hash-1','key-1','0','0','0')");
		List<Map<String, Object>> before = rows();
		assertFalse(before.get(0).containsKey("auto_key_time"));

		startup();

		assertEquals(1, autoKeyTimeColumns());
		List<Map<String, Object>> after = rows();
		assertEquals(before.size(), after.size());
		Map<String, Object> account = new LinkedHashMap<>(after.get(0));
		assertTrue(account.containsKey("auto_key_time"));
		assertNull(account.remove("auto_key_time"));
		assertEquals(before.get(0), account);
	}

	/**
	 * The account gets a fixed id, not one from SqlHelper's SnowFlake: initTable inserts a probe row with an id
	 * from JdbcTemplate's own SnowFlake(1, 1), which repeats SqlHelper's id when both fall in the same millisecond.
	 * The id stays numeric because findById orders by CAST(id AS BIGINT) on PostgreSQL; snowflake ids have 18+ digits.
	 */
	@Test
	void repeatedInitKeepsValue() throws Exception {
		startup();
		String id = "763";
		db.execute("INSERT INTO admin(id,name,pass,auto_key,auth,api,type)"
				+ " VALUES('" + id + "','bob','hash-1','key-1','0','0','0')");
		Admin stored = db.sqlHelper.findById(id, Admin.class);
		stored.setAutoKeyTime(MILLIS);
		db.sqlHelper.updateAllColumnById(stored);
		List<Map<String, Object>> before = rows();

		for (int run = 1; run <= 2; run++) {
			startup();

			assertEquals(MILLIS, storedTime(id), "run " + run);
			assertEquals(before, rows(), "run " + run + ": rows changed");
			assertEquals(1, autoKeyTimeColumns(), "run " + run);
		}
	}

	@Test
	void roundTripsMillis() throws Exception {
		startup();
		String id = db.sqlHelper.insertOrUpdate(account(MILLIS));
		assertEquals("1790000000123", String.valueOf(rows().get(0).get("auto_key_time")));
		Admin stored = db.sqlHelper.findById(id, Admin.class);
		assertEquals(MILLIS, stored.getAutoKeyTime());

		stored.setAutoKeyTime(null);
		db.sqlHelper.updateAllColumnById(stored);

		assertNull(storedTime(id));
	}

	@Test
	void newAccountHasNoTime() throws Exception {
		startup();

		String id = db.sqlHelper.insertOrUpdate(account(null));

		assertNull(storedTime(id));
	}
}
