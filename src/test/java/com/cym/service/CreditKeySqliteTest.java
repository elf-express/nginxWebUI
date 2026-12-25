package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.sql.SQLException;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Credit;
import com.cym.model.Remote;

/** creditKey 期限的欄位在真的 SQLite 上：舊表補欄位、讀寫新欄位。 */
class CreditKeySqliteTest {
	private WafDatabaseFixture db;

	@BeforeEach
	void setUp() throws Exception {
		db = WafDatabaseFixture.open();
	}

	@AfterEach
	void tearDown() {
		db.close();
	}

	/** 升級前的 credit、remote（沒有新欄位）各一列，再跑兩次啟動時的建表流程 */
	private void upgradeOldTables() throws SQLException {
		db.execute("CREATE TABLE `credit` (`id` VARCHAR(32) PRIMARY KEY, `key` TEXT, `admin_id` TEXT, `create_time` TEXT, `update_time` TEXT)");
		db.execute("INSERT INTO `credit` VALUES ('c0', 'k0', 'a0', '1700000000001', '1700000000002')");
		db.execute("CREATE TABLE `remote` (`id` VARCHAR(32) PRIMARY KEY, `ip` TEXT, `credit_key` TEXT, `descr` TEXT)");
		db.execute("INSERT INTO `remote` VALUES ('r0', '192.0.2.1', 'k0', 'old node')");
		for (int i = 0; i < 2; i++) {
			db.tableUtils.initTable(Credit.class);
			db.tableUtils.initTable(Remote.class);
		}
	}

	@Test
	void upgradeAddsColumnsAndKeepsRows() throws Exception {
		upgradeOldTables();

		assertEquals(1, db.sqlHelper.findAllCount(Credit.class));
		Credit credit = db.sqlHelper.findById("c0", Credit.class);
		assertEquals("k0", credit.getKey());
		assertEquals("a0", credit.getAdminId());
		assertEquals(1700000000001L, credit.getCreateTime());
		assertEquals(1700000000002L, credit.getUpdateTime());
		assertNull(credit.getExpireTime());
		assertNull(credit.getReplacedBy());

		assertEquals(1, db.sqlHelper.findAllCount(Remote.class));
		Remote remote = db.sqlHelper.findById("r0", Remote.class);
		assertEquals("192.0.2.1", remote.getIp());
		assertEquals("k0", remote.getCreditKey());
		assertEquals("old node", remote.getDescr());
		assertNull(remote.getCreditRenewTime());
	}

	@Test
	void newFieldsRoundTrip() throws Exception {
		db.tableUtils.initTable(Credit.class);
		db.tableUtils.initTable(Remote.class);
		Credit credit = new Credit();
		credit.setKey("k1");
		credit.setExpireTime(1767225600000L);
		credit.setReplacedBy("k2");
		String creditId = db.sqlHelper.insertOrUpdate(credit);
		Remote remote = new Remote();
		remote.setCreditRenewTime(1767225600000L);
		String remoteId = db.sqlHelper.insertOrUpdate(remote);

		Credit savedCredit = db.sqlHelper.findById(creditId, Credit.class);
		assertEquals(1767225600000L, savedCredit.getExpireTime());
		assertEquals("k2", savedCredit.getReplacedBy());
		assertEquals(1767225600000L, db.sqlHelper.findById(remoteId, Remote.class).getCreditRenewTime());
	}
}
