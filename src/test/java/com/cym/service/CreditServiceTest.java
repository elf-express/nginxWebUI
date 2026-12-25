package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Credit;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** creditKey 認證：空值與未知值拒絕，已知值放行。 */
class CreditServiceTest {
	private static final long T = 1767225600000L;
	private CreditService service;

	@BeforeEach
	void setUp() {
		service = new CreditService();
		ReflectUtil.setFieldValue(service, "sqlHelper", new InMemorySqlHelper());
	}

	@Test
	void nullAndEmptyKeysAreRejected() {
		assertFalse(service.check(null));
		assertFalse(service.check(""));
	}

	@Test
	void unknownKeyIsRejected() {
		service.make("1");
		assertFalse(service.check("not-a-known-key"));
	}

	@Test
	void keyFromMakeIsAccepted() {
		String key = service.make("1");
		assertTrue(service.check(key));
	}

	@Test
	void fillMissingExpiryOnlyTouchesNull() {
		InMemorySqlHelper db = new InMemorySqlHelper();
		ReflectUtil.setFieldValue(service, "sqlHelper", db);
		Credit missing = new Credit();
		String missingId = db.insertOrUpdate(missing);
		Credit filled = new Credit();
		filled.setExpireTime(T + 5);
		String filledId = db.insertOrUpdate(filled);

		// 第二次啟動不得延長第一次補上的期限
		for (long start : new long[] { T, T + 1000 }) {
			service.fillMissingExpiry(start);
			assertEquals(T + 604800000L, db.findById(missingId, Credit.class).getExpireTime());
			assertEquals(T + 5, db.findById(filledId, Credit.class).getExpireTime());
		}
	}

	@Test
	void fillMissingExpiryOnEmptyTable() {
		InMemorySqlHelper db = new InMemorySqlHelper();
		ReflectUtil.setFieldValue(service, "sqlHelper", db);
		service.fillMissingExpiry(T);
		assertEquals(0, db.findAllCount(Credit.class));
	}
}
