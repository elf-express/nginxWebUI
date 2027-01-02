package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.Set;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HaPortGuard;
import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;

/** E-769：登入成功換 session 識別碼與 CSRF token；缺 code、auth 為 null 都不丟例外。每案一次請求。 */
class LoginControllerSessionTest {
	private static final String NAME = "admin";
	private static final String PASS = TestEnv.get("NWU_TEST_ADMIN_PASS");
	private static final String CAPTCHA = "1234";

	private InMemorySqlHelper sqlHelper;
	private SettingService settingService;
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
		CreditService creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sqlHelper);

		controller = new LoginController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(controller, "adminService", adminService);
		ReflectUtil.setFieldValue(controller, "creditService", creditService);
		ReflectUtil.setFieldValue(controller, "settingService", settingService);
		ReflectUtil.setFieldValue(controller, "m", m);

		admin = new Admin();
		admin.setName(NAME);
		admin.setPass(EncodePassUtils.encode(PASS));
		admin.setAuth(false);
		admin.setType(0);
		sqlHelper.insertOrUpdate(admin);

		ctx = new FakeContext("/adminPage/login/login").method("POST").session("csrfToken", "old").cookie("NWUI_CSRF", "old");
		ContextHolder.currentSet(ctx);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private static String b64(String value) {
		return Base64.encode(Base64.encode(value));
	}

	private JsonResult<?> login() {
		ctx.session("captcha", CAPTCHA);
		return controller.submitLogin(b64(NAME), b64(PASS), b64(CAPTCHA), null, null);
	}

	private void assertSessionRenewed() {
		String token = (String) ctx.session("csrfToken");
		assertNotNull(token);
		assertNotEquals("old", token);
		assertEquals(token, ctx.setCookie("NWUI_CSRF").value);
		assertEquals(1, ctx.sessionIdChanges());
		assertEquals("local", ctx.session("localType"));
		assertEquals(Boolean.TRUE, ctx.session("isLogin"));
		assertEquals(admin.getId(), ((Admin) ctx.session("admin")).getId());
	}

	private void assertLoginRejected(String messageKey, JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get(messageKey), result.getMsg());
		assertNull(ctx.session("isLogin"));
		assertEquals("old", ctx.session("csrfToken"));
		assertEquals(0, ctx.sessionIdChanges(), "登入失敗不換識別碼");
	}

	@Test
	void loginRenewsCsrfTokenAndCookie() {
		assertTrue(login().isSuccess());

		assertSessionRenewed();
	}

	@Test
	void autoLoginRenewsCsrfToken() {
		admin.setAutoKey("K");
		admin.setAutoKeyTime(System.currentTimeMillis());
		sqlHelper.updateById(admin);

		assertTrue(controller.autoLogin("K").isSuccess());

		assertSessionRenewed();
	}

	/** Solon 換識別碼不會清掉舊識別碼的資料，已登入時重新登入要先清空，舊識別碼才會失效 */
	@Test
	void loginDropsPreviousSessionData() {
		ctx.session("remote", "node-a");

		assertTrue(login().isSuccess());

		assertNull(ctx.session("remote"));
	}

	/** E-1018：備機關閉過一次，之前登入的就不算；開放後重新登入的照常使用 */
	@Test
	void sessionFromBeforeTheCloseIsSignedOut() throws Throwable {
		HaPortGuard guard = new HaPortGuard();
		ReflectUtil.setFieldValue(guard, "settingService", settingService);
		guard.refresh();
		assertTrue(guard.admit(ctx));
		assertTrue(login().isSuccess());
		assertTrue(guard.admit(ctx));
		assertEquals(Boolean.TRUE, ctx.session("isLogin"));

		closeAndReopen(guard);

		assertTrue(guard.admit(ctx));
		assertNull(ctx.session("isLogin"));
		assertNull(ctx.session("admin"));

		// 關閉當下還在登入的請求：進來時是舊的識別，登入完也不算
		guard.admit(ctx);
		closeAndReopen(guard);
		assertTrue(login().isSuccess());
		assertTrue(guard.admit(ctx));
		assertNull(ctx.session("isLogin"));

		assertTrue(login().isSuccess());
		assertTrue(guard.admit(ctx));
		assertEquals(Boolean.TRUE, ctx.session("isLogin"));
	}

	private void closeAndReopen(HaPortGuard guard) {
		settingService.set("ha.enabled", "true");
		settingService.set("ha.role", "backup");
		guard.refresh();
		settingService.applyChanges(Map.of(), Set.of("ha.enabled", "ha.role"));
		guard.refresh();
	}

	@Test
	void missingCodeIsBackError1() {
		ctx.session("captcha", CAPTCHA);

		assertLoginRejected("loginStr.backError1", controller.submitLogin(b64(NAME), b64(PASS), null, null, null));

		assertNull(ctx.session("captcha"), "比對後照舊銷毀");
	}

	/** 沒要過驗證碼也沒帶 code：兩邊都是 null 不算相符 */
	@Test
	void missingCodeWithoutCaptchaIsBackError1() {
		assertLoginRejected("loginStr.backError1", controller.submitLogin(b64(NAME), b64(PASS), null, null, null));
	}

	@Test
	void nullAuthMeansNoTotp() {
		admin.setAuth(null);

		assertTrue(login().isSuccess());

		assertEquals(Boolean.TRUE, ctx.session("isLogin"));
	}

	@Test
	void creditNullAuthMeansNoTotp() {
		admin.setAuth(null);
		settingService.set("remoteCode", CAPTCHA);

		JsonResult<?> result = controller.getCredit(b64(NAME), b64(PASS), b64(CAPTCHA), null);

		assertTrue(result.isSuccess(), result.getMsg());
		assertNotNull(((Map<?, ?>) result.getObj()).get("creditKey"));
	}

	/** 沒人寫 imgCode（驗證碼存在 captcha），adminId 也沒用到 */
	@Test
	void noDeadSessionKeyOrParam() throws IOException {
		String source = Files.readString(Path.of("src/main/java/com/cym/controller/adminPage/LoginController.java"));

		assertFalse(source.contains("sessionRemove(\"imgCode\")"));
		assertFalse(source.contains("String adminId"));
	}
}
