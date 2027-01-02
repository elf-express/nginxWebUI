package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Objects;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Admin;
import com.cym.model.AdminGroup;
import com.cym.model.Credit;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.utils.AuthUtils;
import com.cym.utils.EncodePassUtils;

import cn.hutool.core.util.StrUtil;

/**
 * 改密碼、改類型才作廢該帳號的 creditKey，其他異動與其他帳號不受影響。
 * 用真的 SQLite：記憶體版更新時整列覆寫，看不到「沒帶的欄位保留原值」。
 */
class AdminServiceCreditRevokeTest {
	private static final String OLD_PASS = "Old12345";

	private WafDatabaseFixture db;
	private CreditService credits;
	private AdminService admins;
	private String target;
	private String other;
	private String targetKey;
	private String otherKey;

	@BeforeEach
	void setUp() throws Exception {
		db = WafDatabaseFixture.open();
		db.tableUtils.initTable(Admin.class);
		db.tableUtils.initTable(AdminGroup.class);
		db.tableUtils.initTable(Credit.class);
		credits = new CreditService();
		credits.sqlHelper = db.sqlHelper;
		admins = new AdminService();
		admins.sqlHelper = db.sqlHelper;
		admins.authUtils = new AuthUtils();
		admins.creditService = credits;

		target = account("target");
		other = account("other");
		issueTargetKeys();
		otherKey = credits.make(other);
	}

	@AfterEach
	void tearDown() {
		db.close();
	}

	private String account(String name) {
		Admin admin = new Admin();
		admin.setName(name);
		admin.setPass(EncodePassUtils.encodeLegacy(OLD_PASS));
		admin.setType(1);
		return db.sqlHelper.insertOrUpdate(admin);
	}

	private void issueTargetKeys() {
		credits.make(target);
		targetKey = credits.make(target);
	}

	private Admin stored(String id) {
		return db.sqlHelper.findById(id, Admin.class);
	}

	private void changePass(String pass, boolean auth) {
		Admin form = new Admin();
		form.setId(target);
		form.setPass(pass);
		form.setAuth(auth);
		admins.changePassOver(form);
	}

	private void edit(String name, Integer type, String... groupIds) {
		Admin form = new Admin();
		form.setId(target);
		form.setName(name);
		form.setType(type);
		admins.addOver(form, groupIds);
	}

	private Long keyCount(String adminId) {
		return db.sqlHelper.findCountByQuery(new ConditionAndWrapper().eq("adminId", adminId), Credit.class);
	}

	private void assertTargetKeysRevoked() {
		assertEquals(0, keyCount(target));
		assertFalse(credits.check(targetKey));
		assertOtherKeyKept();
	}

	private void assertTargetKeysKept() {
		assertEquals(2, keyCount(target));
		assertTrue(credits.check(targetKey));
		assertOtherKeyKept();
	}

	private void assertOtherKeyKept() {
		assertEquals(1, keyCount(other));
		assertTrue(credits.check(otherKey));
	}

	@Test
	void changePassRevokes() {
		changePass("New12345", false);
		assertTrue(EncodePassUtils.matches("New12345", stored(target).getPass()));
		assertTargetKeysRevoked();

		// 帶 auth=true 也一樣，而且不會順便開啟兩步驗證
		issueTargetKeys();
		Admin before = stored(target);
		changePass("Newer1234", true);
		assertTrue(EncodePassUtils.matches("Newer1234", stored(target).getPass()));
		assertEquals(before.getAuth(), stored(target).getAuth());
		assertTrue(Objects.equals(before.getKey(), stored(target).getKey()));
		assertTargetKeysRevoked();
	}

	@Test
	void toggleTwoFactorOnlyKeepsKeys() {
		String pass = stored(target).getPass();

		admins.enableTotp(target, admins.authUtils.makeKey());
		assertTrue(stored(target).getAuth());
		assertTrue(StrUtil.isNotEmpty(stored(target).getKey()));
		assertTargetKeysKept();

		admins.disableTotp(target);
		assertFalse(stored(target).getAuth());
		assertTargetKeysKept();
		assertEquals(pass, stored(target).getPass());
	}

	@Test
	void typeChangeRevokes() {
		edit("target", 0);
		assertEquals(0, stored(target).getType());
		assertTargetKeysRevoked();

		issueTargetKeys();
		edit("target", 1);
		assertEquals(1, stored(target).getType());
		assertTargetKeysRevoked();
	}

	@Test
	void renameOrRegroupKeepsKeys() {
		edit("renamed", 1);
		assertEquals("renamed", stored(target).getName());
		assertTargetKeysKept();

		for (String groupId : new String[] { "g1", "g2" }) {
			edit("renamed", 1, groupId);
			assertEquals(List.of(groupId), admins.getGroupIds(target));
			assertTargetKeysKept();
		}
	}

	@Test
	void addOverWithoutTypeKeepsKeys() {
		edit("renamed", null);
		assertEquals("renamed", stored(target).getName());
		assertEquals(1, stored(target).getType());
		assertTargetKeysKept();
	}

	@Test
	void newAdminKeepsOthers() {
		for (String id : new String[] { null, "" }) {
			Admin form = new Admin();
			form.setId(id);
			form.setName("new-" + id);
			form.setType(0);
			admins.addOver(form, null);
			assertEquals("new-" + id, stored(form.getId()).getName());
			assertTargetKeysKept();
		}
		assertEquals(4, db.sqlHelper.findAllCount(Admin.class));
	}

	@Test
	void loginHashUpgradeKeepsKeys() {
		assertTrue(EncodePassUtils.needsUpgrade(stored(target).getPass()));
		assertNotNull(admins.login("target", OLD_PASS));
		assertFalse(EncodePassUtils.needsUpgrade(stored(target).getPass()));
		assertTargetKeysKept();
	}
}
