package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Admin;
import com.cym.model.AdminGroup;
import com.cym.model.Credit;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.AuthUtils;
import com.cym.utils.EncodePassUtils;

import cn.hutool.core.util.ReflectUtil;

/**
 * 帳號變更與作廢 creditKey 是同一個交易、同一把鎖。
 * 用真的 SQLite：記憶體版的 runInTx 不會回滾。
 */
class AdminServiceCreditRevokeTxTest {
	private static final String OLD_PASS = "Old12345";
	private static final String NEW_PASS = "New12345";

	private WafDatabaseFixture db;
	private TestSqlHelper sql;
	private CreditService credits;
	private AdminService admins;
	private String target;
	private String oldKey;

	@BeforeEach
	void setUp() throws Exception {
		db = WafDatabaseFixture.open();
		db.tableUtils.initTable(Admin.class);
		db.tableUtils.initTable(AdminGroup.class);
		db.tableUtils.initTable(Credit.class);

		sql = new TestSqlHelper();
		ReflectUtil.setFieldValue(sql, "jdbcTemplate", db.jdbcTemplate);
		ReflectUtil.setFieldValue(sql, "tableUtils", db.tableUtils);
		ReflectUtil.setFieldValue(sql, "print", false);

		credits = new CreditService();
		credits.sqlHelper = sql;
		admins = new AdminService();
		admins.sqlHelper = sql;
		admins.authUtils = new AuthUtils();
		admins.creditService = credits;

		Admin admin = new Admin();
		admin.setName("target");
		admin.setPass(EncodePassUtils.encodeLegacy(OLD_PASS));
		admin.setType(1);
		target = sql.insertOrUpdate(admin);
		AdminGroup group = new AdminGroup();
		group.setAdminId(target);
		group.setGroupId("g1");
		sql.insert(group);
		oldKey = credits.make(target);
	}

	@AfterEach
	void tearDown() {
		db.close();
	}

	@Test
	void typeChangeRollsBackWhenRevokeFails() {
		sql.revokeFailure = new RuntimeException("revoke failed");

		assertSame(sql.revokeFailure, assertThrows(RuntimeException.class, this::changeType));

		assertEquals(1, stored().getType());
		assertTrue(credits.check(oldKey));
		assertEquals(List.of("g1"), admins.getGroupIds(target));

		sql.revokeFailure = null;
		changeType();

		assertEquals(0, stored().getType());
		assertRevoked();
	}

	@Test
	void passwordChangeRollsBackWhenRevokeFails() {
		sql.revokeFailure = new RuntimeException("revoke failed");

		assertSame(sql.revokeFailure, assertThrows(RuntimeException.class, this::changePass));

		assertTrue(EncodePassUtils.matches(OLD_PASS, stored().getPass()));
		assertTrue(credits.check(oldKey));

		sql.revokeFailure = null;
		changePass();

		assertTrue(EncodePassUtils.matches(NEW_PASS, stored().getPass()));
		assertRevoked();
	}

	@Test
	void accountChangeHoldsTheCreditLock() {
		assertLockedThroughout(this::changeType);

		oldKey = credits.make(target);
		assertLockedThroughout(this::changePass);
	}

	/** 從進入交易到提交後返回都握著作廢鎖，中間依序寫入帳號、刪除 key */
	private void assertLockedThroughout(Runnable change) {
		assertTrue(credits.check(oldKey));
		assertFalse(Thread.holdsLock(credits));
		sql.events.clear();
		sql.requiredLock = credits;
		try {
			change.run();
		} finally {
			sql.requiredLock = null;
		}
		assertEquals(List.of("enter", "write admin", "delete credit", "return"), sql.events);
		assertRevoked();
	}

	private void changeType() {
		Admin form = new Admin();
		form.setId(target);
		form.setName("target");
		form.setType(0);
		admins.addOver(form, null);
	}

	private void changePass() {
		Admin form = new Admin();
		form.setId(target);
		form.setPass(NEW_PASS);
		form.setAuth(false);
		admins.changePassOver(form);
	}

	private Admin stored() {
		return sql.findById(target, Admin.class);
	}

	private void assertRevoked() {
		assertEquals(0, sql.findCountByQuery(new ConditionAndWrapper().eq("adminId", target), Credit.class));
		assertFalse(credits.check(oldKey));
	}

	/** 可以讓刪除 key 失敗，或檢查寫入、刪除與交易進出時都握有鎖 */
	private static class TestSqlHelper extends SqlHelper {
		private final List<String> events = new ArrayList<>();
		private RuntimeException revokeFailure;
		private Object requiredLock;

		private void record(String event) {
			if (requiredLock != null) {
				assertTrue(Thread.holdsLock(requiredLock), event + " without the credit lock");
				events.add(event);
			}
		}

		@Override
		public void runInTx(Runnable work) {
			record("enter");
			super.runInTx(work);
			record("return");
		}

		@Override
		public String insertOrUpdate(Object object) {
			if (object instanceof Admin) {
				record("write admin");
			}
			return super.insertOrUpdate(object);
		}

		@Override
		public void deleteByQuery(ConditionWrapper conditionWrapper, Class<?> clazz) {
			if (clazz == Credit.class) {
				record("delete credit");
				if (revokeFailure != null) {
					throw revokeFailure;
				}
			}
			super.deleteByQuery(conditionWrapper, clazz);
		}
	}
}
