package com.cym.config;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import com.cym.model.Credit;
import com.cym.service.CreditService;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** 啟動時替沒有到期時間的 creditKey 補 7 天。 */
class InitConfigCreditTest {
	private static final long WEEK = 604800000L;

	@Test
	void startupFillsMissingExpiry() {
		InMemorySqlHelper db = new InMemorySqlHelper();
		InitConfig config = new InitConfig();
		config.creditService = new CreditService();
		ReflectUtil.setFieldValue(config.creditService, "sqlHelper", db);
		String missingId = db.insertOrUpdate(new Credit());
		Credit filled = new Credit();
		filled.setExpireTime(1767225600000L);
		String filledId = db.insertOrUpdate(filled);

		long before = System.currentTimeMillis();
		config.fillCreditExpiry();
		long after = System.currentTimeMillis();

		Long expire = db.findById(missingId, Credit.class).getExpireTime();
		assertNotNull(expire);
		assertTrue(expire >= before + WEEK && expire <= after + WEEK);
		assertEquals(1767225600000L, db.findById(filledId, Credit.class).getExpireTime());

		config.fillCreditExpiry();
		assertEquals(expire, db.findById(missingId, Credit.class).getExpireTime());
		assertEquals(1767225600000L, db.findById(filledId, Credit.class).getExpireTime());
	}
}
