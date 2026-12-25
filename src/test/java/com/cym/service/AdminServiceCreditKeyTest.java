package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import org.junit.jupiter.api.Test;

import com.cym.model.Admin;
import com.cym.testsupport.InMemorySqlHelper;

/** getByCreditKey 與 CreditService.check 用同一個有效判斷。 */
class AdminServiceCreditKeyTest {
	private static final long T = 1767225600000L;
	private static final long TTL = 604800000L;

	@Test
	void getByCreditKeyUsesSameRule() {
		InMemorySqlHelper db = new InMemorySqlHelper();
		long[] now = { T };
		CreditService credits = new CreditService();
		credits.sqlHelper = db;
		credits.clock = () -> now[0];
		AdminService admins = new AdminService();
		admins.sqlHelper = db;
		admins.creditService = credits;
		for (String id : new String[] { "a", "b" }) {
			Admin admin = new Admin();
			admin.setId(id);
			db.insertOrUpdate(admin);
		}
		String keyA = credits.make("a");
		String keyB = credits.make("b");

		assertNull(admins.getByCreditKey(null));
		assertNull(admins.getByCreditKey(""));
		assertNull(admins.getByCreditKey("unknown"));
		assertEquals("a", admins.getByCreditKey(keyA).getId());
		assertEquals("b", admins.getByCreditKey(keyB).getId());

		db.deleteById("b", Admin.class);
		assertNull(admins.getByCreditKey(keyB));
		now[0] = T + TTL - 1;
		assertEquals("a", admins.getByCreditKey(keyA).getId());
		now[0] = T + TTL;
		assertNull(admins.getByCreditKey(keyA));
	}
}
