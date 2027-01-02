package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.util.function.LongSupplier;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.AuthUtils;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.MessageUtils;
import com.warrenstrange.googleauth.GoogleAuthenticator;

import cn.hutool.core.util.ReflectUtil;

/** E-1014：登入與線上升版共用的帳密檢查；登入端點的完整行為在 LoginControllerLockTest。 */
class PasswordVerifierTest {
	private static final String NAME = "root";
	private static final String PASS = java.util.UUID.randomUUID() + "Aa1";

	private long now = 1_800_000_000_000L;
	private final PasswordVerifier verifier = new PasswordVerifier();
	private MessageUtils m;
	private Admin admin;

	@BeforeEach
	void setUp() {
		InMemorySqlHelper sqlHelper = new InMemorySqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		m = TestMessages.load();
		m.setSettingService(settingService);
		AdminService adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sqlHelper);
		verifier.adminService = adminService;
		verifier.authUtils = new AuthUtils();
		verifier.m = m;
		LongSupplier clock = () -> now;
		ReflectUtil.setFieldValue(verifier, "clock", clock);

		admin = new Admin();
		admin.setName(NAME);
		admin.setPass(EncodePassUtils.encode(PASS));
		admin.setAuth(true);
		admin.setKey(verifier.authUtils.makeKey());
		admin.setType(0);
		sqlHelper.insertOrUpdate(admin);
		ContextHolder.currentSet(new FakeContext("/"));
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private String totp() {
		return String.valueOf(new GoogleAuthenticator().getTotpPassword(admin.getKey(), now));
	}

	private void assertRejected(String message, PasswordVerifier.Result result) {
		assertEquals(message, result.error());
		assertNull(result.admin());
	}

	private void wrong(int times) {
		for (int i = 0; i < times; i++) {
			assertRejected(m.get("loginStr.backError2"), verifier.verify(NAME, PASS + "-wrong", totp(), true));
		}
	}

	@Test
	void returnsTheAccountOrTheReason() {
		assertRejected(m.get("loginStr.backError2"), verifier.verify("nobody-" + java.util.UUID.randomUUID(), PASS, totp(), true));
		assertRejected(m.get("loginStr.backError6"), verifier.verify(NAME, PASS, "", true));
		assertRejected(m.get("loginStr.backError6"), verifier.verify(NAME, PASS, null, true));

		PasswordVerifier.Result passed = verifier.verify(NAME, PASS, totp(), true);
		assertNull(passed.error());
		assertEquals(admin.getId(), passed.admin().getId());
	}

	@Test
	void fiveFailuresLockForFifteenMinutes() {
		wrong(5);
		assertRejected(m.get("loginStr.locked").replace("{0}", "15"), verifier.verify(NAME, PASS, totp(), true));

		now += LoginAttemptLimiter.LOCK_MILLIS;
		assertNull(verifier.verify(NAME, PASS, totp(), true).error());
	}

	@Test
	void aCodeWorksOnce() {
		String code = totp();
		assertNull(verifier.verify(NAME, PASS, code, true).error());
		assertRejected(m.get("loginStr.backError6"), verifier.verify(NAME, PASS, code, true));
	}

	/** 只問要不要兩步驗證時，不用掉驗證碼，也不把失敗次數歸零 */
	@Test
	void withoutTotpNothingIsConsumed() {
		String code = totp();
		assertNull(verifier.verify(NAME, PASS, code, false).error());
		assertNull(verifier.verify(NAME, PASS, code, true).error());

		wrong(4);
		assertNull(verifier.verify(NAME, PASS, null, false).error());
		wrong(1);
		assertRejected(m.get("loginStr.locked").replace("{0}", "15"), verifier.verify(NAME, PASS, totp(), true));
	}
}
