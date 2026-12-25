package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.model.Credit;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** 刪除帳號時作廢它的 creditKey；刪除被擋下時不作廢。 */
class AdminControllerCreditRevokeTest {
	private final AdminService adminService = new AdminService();
	private final CreditService creditService = new CreditService();
	private final AdminController controller = new AdminController();
	private final InMemorySqlHelper sql = new InMemorySqlHelper() {
		@Override
		public void deleteByQuery(ConditionWrapper conditions, Class<?> type) {
			if (type == Credit.class) {
				// 先作廢再刪帳號，中間換新的 key 會留下來
				assertTrue(Thread.holdsLock(adminService), "Revocation must keep the admin mutation lock");
				assertNull(findById("B", Admin.class), "Keys must be revoked after the account is deleted");
			}
			super.deleteByQuery(conditions, type);
		}
	};

	@BeforeEach
	void setUp() {
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", new MessageUtils() {
			@Override
			public String get(String msgKey) {
				return msgKey;
			}
		});
		controller.adminService = adminService;
		controller.creditService = creditService;

		Admin caller = account("A", 0);
		account("B", 1);
		account("C", 0);
		account("D", 1);
		ContextHolder.currentSet(new FakeContext("/adminPage/admin/del").session("admin", caller));
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private Admin account(String id, int type) {
		Admin admin = new Admin();
		admin.setId(id);
		admin.setType(type);
		sql.insertOrUpdate(admin);
		return admin;
	}

	/** 剩下的 key 屬於哪些帳號 */
	private List<String> owners() {
		return sql.findAll(Credit.class).stream().map(Credit::getAdminId).toList();
	}

	@Test
	void delRevokesOnlyDeleted() {
		String keyB = creditService.make("B");
		creditService.make("B");
		creditService.make("C");
		String keyD = creditService.make("D");
		creditService.make("A");

		assertTrue(controller.del(" B ,,C,B").isSuccess());

		assertNull(sql.findById("B", Admin.class));
		assertNull(sql.findById("C", Admin.class));
		assertEquals(List.of("D", "A"), owners());
		assertFalse(creditService.check(keyB));
		assertTrue(creditService.check(keyD));
	}

	@Test
	void blockedDelKeepsKeys() {
		String keyA = creditService.make("A");
		String keyB = creditService.make("B");

		for (String ids : new String[] { "A", "B,A" }) {
			JsonResult<?> result = controller.del(ids);
			assertFalse(result.isSuccess());
			assertEquals("adminStr.cannotDelSelf", result.getMsg());
			assertNotNull(sql.findById("A", Admin.class));
			assertNotNull(sql.findById("B", Admin.class));
			assertEquals(List.of("A", "B"), owners());
			assertTrue(creditService.check(keyA));
			assertTrue(creditService.check(keyB));
		}
	}
}
