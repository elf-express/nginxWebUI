package com.cym.config;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;

import org.junit.jupiter.api.Test;

import com.cym.model.Admin;
import com.cym.model.Credit;
import com.cym.service.CreditService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.EncodePassUtils;

import cn.hutool.core.util.ReflectUtil;

/** 啟動時替沒有到期時間的 creditKey 補 7 天；找回密碼時刪除全部 creditKey。 */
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

	@Test
	void resetAllPasswordsRevokesAllKeys() {
		InMemorySqlHelper db = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", db);
		InitConfig config = new InitConfig();
		config.sqlHelper = db;
		config.m = TestMessages.load();
		config.m.setSettingService(settings);
		config.creditService = new CreditService();
		ReflectUtil.setFieldValue(config.creditService, "sqlHelper", db);
		String[] ids = new String[2];
		for (int i = 0; i < ids.length; i++) {
			Admin admin = new Admin();
			admin.setName("user" + i);
			admin.setPass("old-hash");
			admin.setAuth(true);
			ids[i] = db.insertOrUpdate(admin);
			config.creditService.make(ids[i]);
		}
		db.insertOrUpdate(new Credit());

		// 新密碼會印到標準輸出，接住它才不會進測試記錄
		PrintStream stdout = System.out;
		ByteArrayOutputStream printed = new ByteArrayOutputStream();
		System.setOut(new PrintStream(printed, true, StandardCharsets.UTF_8));
		try {
			config.resetAllPasswords();
		} finally {
			System.setOut(stdout);
		}

		assertEquals(0, db.findAllCount(Credit.class));
		assertEquals(2, db.findAllCount(Admin.class));
		for (int i = 0; i < ids.length; i++) {
			Admin admin = db.findById(ids[i], Admin.class);
			assertFalse(admin.getAuth());
			assertFalse("old-hash".equals(admin.getPass()));
			String prefix = config.m.get("adminStr.name") + ":user" + i + " " + config.m.get("adminStr.pass") + ":";
			String newPass = printed.toString(StandardCharsets.UTF_8).lines().filter(line -> line.startsWith(prefix))
					.map(line -> line.substring(prefix.length())).findFirst().orElseThrow();
			assertTrue(EncodePassUtils.matches(newPass, admin.getPass()));
		}
	}
}
