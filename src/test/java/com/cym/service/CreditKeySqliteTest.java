package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Admin;
import com.cym.model.Credit;
import com.cym.model.Remote;
import com.cym.sqlhelper.bean.Update;
import com.cym.sqlhelper.utils.ConditionAndWrapper;

import cn.hutool.core.util.ReflectUtil;

/** creditKey 期限的欄位在真的 SQLite 上：舊表補欄位、讀寫新欄位、有效判斷、換新與清除的查詢。 */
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

	@Test
	void fillOnSqliteOnlyTouchesNull() throws Exception {
		long now = System.currentTimeMillis();
		upgradeOldTables();
		db.tableUtils.initTable(Admin.class);
		// insertOrUpdate 會配新的 id，k0 的帳號要用 SQL 指定 a0
		db.execute("INSERT INTO `admin` (`id`, `name`) VALUES ('a0', 'admin0')");
		Credit other = new Credit();
		other.setKey("k1");
		other.setAdminId("a0");
		other.setExpireTime(now + 5);
		String otherId = db.sqlHelper.insertOrUpdate(other);
		CreditService service = new CreditService();
		ReflectUtil.setFieldValue(service, "sqlHelper", db.sqlHelper);

		// 第二次啟動不得延長第一次補上的期限
		for (long start : new long[] { now, now + 1000 }) {
			service.fillMissingExpiry(start);
			assertRow("c0", "k0", now + 604800000L);
			assertRow(otherId, "k1", now + 5);
		}
		assertEquals(2, db.sqlHelper.findAllCount(Credit.class));
		assertTrue(service.check("k0"));
	}

	@Test
	void expiryQueriesOnSqlite() throws Exception {
		long[] now = { 1767225600000L };
		db.tableUtils.initTable(Credit.class);
		db.tableUtils.initTable(Admin.class);
		db.execute("INSERT INTO `admin` (`id`, `name`) VALUES ('a0', 'admin0')");
		CreditService service = new CreditService();
		ReflectUtil.setFieldValue(service, "sqlHelper", db.sqlHelper);
		service.clock = () -> now[0];

		String key = service.make("a0");
		String orphan = service.make("gone");
		assertEquals("a0", service.findValidAdmin(key).getId());
		assertNull(service.findValidAdmin(orphan));
		now[0] += 604800000L - 1;
		assertTrue(service.check(key));
		now[0]++;
		assertFalse(service.check(key));

		db.sqlHelper.deleteByQuery(null, Credit.class);
		saveCredit("expired", now[0] - 1);
		saveCredit("boundary", now[0]);
		saveCredit("valid", now[0] + 1);
		saveCredit("unfilled", null);
		service.deleteExpired();
		assertEquals(Set.of("boundary", "valid", "unfilled"),
				db.sqlHelper.findAll(Credit.class).stream().map(Credit::getKey).collect(Collectors.toSet()));
	}

	/** 每次都從資料庫重讀，漏存舊 key 的改動會在這裡失敗 */
	@Test
	void renewOnSqlite() throws Exception {
		long[] now = { 1767225600000L };
		db.tableUtils.initTable(Credit.class);
		db.tableUtils.initTable(Admin.class);
		db.execute("INSERT INTO `admin` (`id`, `name`) VALUES ('a0', 'admin0')");
		CreditService service = new CreditService();
		ReflectUtil.setFieldValue(service, "sqlHelper", db.sqlHelper);
		service.clock = () -> now[0];

		String oldKey = service.make("a0");
		String other = service.make("a0");
		long renewedAt = now[0] += 1000;
		String newKey = service.renew(oldKey);
		assertNotEquals(oldKey, newKey);
		assertCredit(oldKey, renewedAt + 7200000L, newKey);
		assertCredit(newKey, renewedAt + 604800000L, null);
		assertCredit(other, renewedAt - 1000 + 604800000L, null);

		now[0] += 3600000L;
		assertEquals(newKey, service.renew(oldKey));
		assertCredit(oldKey, renewedAt + 7200000L, newKey);
		assertEquals(3, db.sqlHelper.findAllCount(Credit.class));

		now[0] = renewedAt + 7200000L;
		assertNull(service.renew(oldKey));
		assertFalse(service.check(oldKey));
		assertTrue(service.check(newKey));
		assertEquals(3, db.sqlHelper.findAllCount(Credit.class));
	}

	/** 真的 SqlHelper 會把非 List 的集合與空條件組成不同的 SQL，記憶體版看不出來 */
	@Test
	void revokeQueriesOnSqlite() throws Exception {
		db.tableUtils.initTable(Credit.class);
		CreditService service = new CreditService();
		ReflectUtil.setFieldValue(service, "sqlHelper", db.sqlHelper);
		for (String adminId : new String[] { "a0", "a0", "a1", "a2", "", null }) {
			service.make(adminId);
		}

		service.revokeByAdmin(null);
		service.revokeByAdmin(List.of());
		assertEquals(List.of("", "a0", "a0", "a1", "a2", "null"), owners());

		List<String> ids = new ArrayList<>(Collections.nCopies(2000, "a0"));
		ids.add(" ");
		ids.add("gone");
		service.revokeByAdmin(ids);
		assertEquals(List.of("", "a1", "a2", "null"), owners());
		service.revokeByAdmin(Set.of("a1"));
		assertEquals(List.of("", "a2", "null"), owners());

		service.revokeAll();
		assertEquals(0, db.sqlHelper.findAllCount(Credit.class));
		service.revokeAll();
		assertEquals(0, db.sqlHelper.findAllCount(Credit.class));
	}

	/** 主控端換新只寫兩欄，其他欄位與其他節點不變 */
	@Test
	void remoteTwoFieldUpdateOnSqlite() throws Exception {
		db.tableUtils.initTable(Remote.class);
		String[] ids = new String[2];
		for (int i = 0; i < ids.length; i++) {
			Remote remote = new Remote();
			remote.setIp("192.0.2." + i);
			remote.setCreditKey("k1");
			remote.setDescr("node " + i);
			ids[i] = db.sqlHelper.insertOrUpdate(remote);
		}

		db.sqlHelper.updateMulti(new ConditionAndWrapper().eq("id", ids[0]).eq("creditKey", "k1"),
				new Update().set("creditKey", "k2").set("creditRenewTime", 1767225600000L), Remote.class);

		Remote renewed = db.sqlHelper.findById(ids[0], Remote.class);
		assertEquals("k2", renewed.getCreditKey());
		assertEquals(1767225600000L, renewed.getCreditRenewTime());
		assertEquals("192.0.2.0", renewed.getIp());
		assertEquals("node 0", renewed.getDescr());
		Remote other = db.sqlHelper.findById(ids[1], Remote.class);
		assertEquals("k1", other.getCreditKey());
		assertNull(other.getCreditRenewTime());
	}

	/** 剩下的 key 屬於哪些帳號（排序過） */
	private List<String> owners() {
		return db.sqlHelper.findAll(Credit.class).stream().map(row -> String.valueOf(row.getAdminId())).sorted().toList();
	}

	private void assertCredit(String key, long expireTime, String replacedBy) {
		Credit row = db.sqlHelper.findOneByQuery(new ConditionAndWrapper().eq("key", key), Credit.class);
		assertEquals("a0", row.getAdminId());
		assertEquals(expireTime, row.getExpireTime());
		assertEquals(replacedBy, row.getReplacedBy());
	}

	private void saveCredit(String key, Long expireTime) {
		Credit credit = new Credit();
		credit.setKey(key);
		credit.setAdminId("a0");
		credit.setExpireTime(expireTime);
		db.sqlHelper.insertOrUpdate(credit);
	}

	private void assertRow(String id, String key, long expireTime) {
		Credit row = db.sqlHelper.findById(id, Credit.class);
		assertEquals(key, row.getKey());
		assertEquals("a0", row.getAdminId());
		assertEquals(expireTime, row.getExpireTime());
	}
}
