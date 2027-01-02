package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.PasswordVerifier;
import com.cym.service.RemoteCodeStore;
import com.cym.service.CreditService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.AuthUtils;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;
import com.cym.testsupport.TestEnv;

class LoginControllerCodeIdTest {
	private static final String A = "a".repeat(32);
	private static final String B = "b".repeat(32);
	private final RemoteCodeStore store = new RemoteCodeStore();
	private static final String NAME = "admin";
	private static final String PASS = TestEnv.get("NWU_TEST_ADMIN_PASS");
	private static final String CAPTCHA = "1234";

	private InMemorySqlHelper sqlHelper;
	private SettingService settingService;
	private AuthUtils authUtils;
	private MessageUtils m;
	private LoginController controller;
	private FakeContext ctx;
	private Admin admin;

	@BeforeEach
	void setUp() {
		sqlHelper = new InMemorySqlHelper();
		settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);

		AdminService adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sqlHelper);
		authUtils = new AuthUtils();

		controller = new LoginController();
		controller.remoteCodeStore = store;
		ReflectUtil.setFieldValue(controller, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(controller, "adminService", adminService);
		ReflectUtil.setFieldValue(controller, "settingService", settingService);
		ReflectUtil.setFieldValue(controller, "m", m);
		PasswordVerifier passwordVerifier = new PasswordVerifier();
		ReflectUtil.setFieldValue(passwordVerifier, "adminService", adminService);
		ReflectUtil.setFieldValue(passwordVerifier, "authUtils", authUtils);
		ReflectUtil.setFieldValue(passwordVerifier, "m", m);
		ReflectUtil.setFieldValue(controller, "passwordVerifier", passwordVerifier);
		CreditService creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(controller, "creditService", creditService);

		admin = new Admin();
		admin.setName(NAME);
		admin.setPass(EncodePassUtils.encode(PASS));
		admin.setAuth(true);
		admin.setKey(authUtils.makeKey());
		admin.setType(0);
		sqlHelper.insertOrUpdate(admin);

		ctx = new FakeContext("/adminPage/login");
		ContextHolder.currentSet(ctx);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private static String b64(String value) {
		return Base64.encode(Base64.encode(value));
	}

	private void readCode(String id, String answer) throws Exception {
		ctx.param("codeId", id);
		ReflectUtil.setFieldValue(controller, "testCaptcha", answer);
		controller.getRemoteCode();
	}

	private String totp() {
		return String.valueOf(authUtils.getCode(admin.getKey()));
	}

	@Test
	void remoteCodeWithCodeIdSkipsSetting() throws Exception {
		readCode(A, "a");
		assertEquals("a", store.get(A));
		assertNull(settingService.get("remoteCode"));
	}

	@Test
	void creditUsesOwnCode() throws Exception {
		readCode(A, "a");
		readCode(B, "b");
		JsonResult<?> result = controller.getCredit(b64(NAME), b64(PASS), b64("a"), totp(), A);
		assertTrue(result.isSuccess());
		assertNotNull(((Map<?, ?>) result.getObj()).get("creditKey"));
		assertEquals("b", store.get(B));
		assertNull(settingService.get("remoteCode"));
	}

	@Test
	void otherRequestsDoNotDisturb() throws Exception {
		readCode(A, "a");
		readCode(null, "b");
		assertTrue(controller.getAuth(b64(NAME), b64(PASS), b64("a"), 1, A).isSuccess());
		assertEquals("b", settingService.get("remoteCode"));
	}

	@Test
	void unknownCodeIdNeverFallsBack() {
		settingService.set("remoteCode", CAPTCHA);
		String unknown = "c".repeat(32);
		assertEquals(m.get("loginStr.backError1"),
				controller.getAuth(b64(NAME), b64(PASS), b64(CAPTCHA), 1, unknown).getMsg());
		assertEquals(m.get("loginStr.backError1"),
				controller.getCredit(b64(NAME), b64(PASS), b64(CAPTCHA), null, unknown).getMsg());
		assertEquals(CAPTCHA, settingService.get("remoteCode"));
	}

	@Test
	void creditConsumesCode() {
		store.put(A, CAPTCHA);
		String auth = totp();
		assertTrue(controller.getCredit(b64(NAME), b64(PASS), b64(CAPTCHA), auth, A).isSuccess());
		assertEquals(m.get("loginStr.backError1"),
				controller.getCredit(b64(NAME), b64(PASS), b64(CAPTCHA), auth, A).getMsg());
	}

	@Test
	void authFailureDestroysCode() {
		store.put(A, CAPTCHA);
		assertFalse(controller.getAuth(b64(NAME), b64(PASS), b64("wrong"), 1, A).isSuccess());
		assertNull(store.get(A));
	}

	@Test
	void authSuccessKeepsCodeForCredit() {
		store.put(A, "a");
		assertTrue(controller.getAuth(b64(NAME), b64(PASS), b64("A"), 1, A).isSuccess());
		assertEquals("a", store.get(A));
		assertTrue(controller.getCredit(b64(NAME), b64(PASS), b64("A"), totp(), A).isSuccess());
	}

	@Test
	void wrongPasswordDestroysCode() {
		store.put(A, CAPTCHA);
		assertFalse(controller.getAuth(b64(NAME), b64("wrong"), b64(CAPTCHA), 1, A).isSuccess());
		assertNull(store.get(A));
		store.put(A, CAPTCHA);
		assertFalse(controller.getCredit(b64(NAME), b64("wrong"), b64(CAPTCHA), null, A).isSuccess());
		assertNull(store.get(A));
	}

	@Test
	void overlongInputDestroysCode() {
		store.put(A, CAPTCHA);
		assertFalse(controller.getAuth("n".repeat(1001), b64(PASS), b64(CAPTCHA), 1, A).isSuccess());
		assertNull(store.get(A));
		store.put(A, CAPTCHA);
		assertFalse(controller.getCredit("n".repeat(1001), b64(PASS), b64(CAPTCHA), null, A).isSuccess());
		assertNull(store.get(A));
	}

	@Test
	void malformedCodeIdFallsBackToSetting() throws Exception {
		readCode("xyz", CAPTCHA);
		assertEquals(CAPTCHA, settingService.get("remoteCode"));
		assertEquals(0, ReflectUtil.<Integer>invoke(store, "size").intValue());
		assertTrue(controller.getCredit(b64(NAME), b64(PASS), b64(CAPTCHA), totp(), "xyz").isSuccess());
		assertNull(settingService.get("remoteCode"));
	}

	@Test
	void legacyFlowUnchanged() throws Exception {
		readCode(null, CAPTCHA);
		assertEquals(CAPTCHA, settingService.get("remoteCode"));
		assertTrue(controller.getCredit(b64(NAME), b64(PASS), b64(CAPTCHA), totp()).isSuccess());
		assertNull(settingService.get("remoteCode"));
	}
}
