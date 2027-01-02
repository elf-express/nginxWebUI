package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.LongSupplier;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.LoginAttemptLimiter;
import com.cym.service.PasswordVerifier;
import com.cym.service.RemoteCodeStore;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.AuthUtils;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.warrenstrange.googleauth.GoogleAuthenticator;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** E-768：login、getAuth、getCredit 合計連續 5 次失敗鎖 15 分鐘，兩步驗證碼同一時間窗只收一次。 */
class LoginControllerLockTest {
	private static final String NAME = "admin";
	private static final String PASS = TestEnv.get("NWU_TEST_ADMIN_PASS");
	private static final String CAPTCHA = "1234";
	private static final long FIFTEEN_MINUTES = 900_000L;

	/** 測試時鐘 */
	private long now = 1_800_000_000_000L;
	/** 實際做了幾次密碼比對 */
	private final AtomicInteger passwordChecks = new AtomicInteger();

	private InMemorySqlHelper sqlHelper;
	private SettingService settingService;
	private MessageUtils m;
	private LoginController controller;
	private LoginAttemptLimiter attempts;
	private FakeContext ctx;
	private Admin admin;

	@BeforeEach
	void setUp() {
		sqlHelper = new InMemorySqlHelper();
		settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);

		AdminService adminService = new AdminService() {
			@Override
			public Admin login(String name, String pass) {
				passwordChecks.incrementAndGet();
				return super.login(name, pass);
			}
		};
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sqlHelper);
		AuthUtils authUtils = new AuthUtils();

		controller = new LoginController();
		controller.remoteCodeStore = new RemoteCodeStore();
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
		LongSupplier testClock = () -> now;
		ReflectUtil.setFieldValue(controller, "clock", testClock);
		ReflectUtil.setFieldValue(passwordVerifier, "clock", testClock);
		attempts = (LoginAttemptLimiter) ReflectUtil.getFieldValue(passwordVerifier, "attempts");

		admin = store(NAME);
		admin.setAuth(true);
		admin.setKey(authUtils.makeKey());
		sqlHelper.updateById(admin);

		ctx = new FakeContext("/adminPage/login").method("POST");
		ContextHolder.currentSet(ctx);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	/** 新增一個密碼是 PASS、沒啟用兩步驗證的帳號 */
	private Admin store(String name) {
		Admin account = new Admin();
		account.setName(name);
		account.setPass(EncodePassUtils.encode(PASS));
		account.setAuth(false);
		account.setType(0);
		sqlHelper.insertOrUpdate(account);
		return account;
	}

	private static String b64(String value) {
		return Base64.encode(Base64.encode(value));
	}

	/** 驗證碼比對失敗或用過就銷毀，每次呼叫端點前都要重設 */
	private void freshCaptcha() {
		ctx.session("captcha", CAPTCHA);
		settingService.set("remoteCode", CAPTCHA);
	}

	private JsonResult<?> getAuth(String name, String pass) {
		freshCaptcha();
		return controller.getAuth(b64(name), b64(pass), b64(CAPTCHA), null);
	}

	private JsonResult<?> login(String name, String pass, String totp) {
		freshCaptcha();
		return controller.submitLogin(b64(name), b64(pass), b64(CAPTCHA), b64(totp), null);
	}

	private JsonResult<?> getCredit(String name, String pass, String totp) {
		freshCaptcha();
		return controller.getCredit(b64(name), b64(pass), b64(CAPTCHA), totp);
	}

	/** 以測試時鐘算兩步驗證碼；authUtils.getCode 讀的是系統時間 */
	private String totpAt(long millis) {
		return String.valueOf(new GoogleAuthenticator().getTotpPassword(admin.getKey(), millis));
	}

	private void wrongPasswords(String name, int times) {
		for (int i = 0; i < times; i++) {
			assertRejected("loginStr.backError2", getAuth(name, "wrong"));
		}
	}

	/** 把名稱表記滿 */
	private void fillNames() {
		for (int i = 0; i < LoginAttemptLimiter.MAX_NAMES; i++) {
			attempts.recordFailure(null, "n" + i, null);
		}
	}

	private void assertRejected(String messageKey, JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertNotNull(m.get(messageKey), messageKey);
		assertEquals(m.get(messageKey), result.getMsg());
	}

	private String lockedMessage(int minutes) {
		return m.get("loginStr.locked").replace("{0}", String.valueOf(minutes));
	}

	private void assertLocked(int minutes, JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(lockedMessage(minutes), result.getMsg());
		assertNull(result.getObj());
	}

	private static void assertSuccess(JsonResult<?> result) {
		assertTrue(result.isSuccess(), result.getMsg());
	}

	/** 三個端點輪流各送錯密碼，回傳逐次回應 */
	private List<String> wrongResponses(String name, int times) {
		List<String> responses = new ArrayList<>();
		for (int i = 0; i < times; i++) {
			JsonResult<?> result = switch (i % 3) {
			case 0 -> getAuth(name, "wrong");
			case 1 -> login(name, "wrong", "");
			default -> getCredit(name, "wrong", "");
			};
			responses.add(JSONUtil.toJsonStr(result));
		}
		return responses;
	}

	private String errorJson(String msg) {
		JsonResult<Object> result = new JsonResult<>();
		result.setSuccess(false);
		result.setStatus("500");
		result.setMsg(msg);
		return JSONUtil.toJsonStr(result);
	}

	@Test
	void lockedAfterFiveWrongPasswords() {
		wrongPasswords(NAME, 5);

		assertLocked(15, getAuth(NAME, PASS));

		now += FIFTEEN_MINUTES;
		assertSuccess(getAuth(NAME, PASS));
	}

	@Test
	void lockCheckedAfterCaptcha() {
		wrongPasswords(NAME, 5);

		freshCaptcha();
		assertRejected("loginStr.backError1", controller.getAuth(b64(NAME), b64(PASS), b64("9999"), null));
		freshCaptcha();
		assertRejected("loginStr.backError1", controller.submitLogin(b64(NAME), b64(PASS), b64("9999"), b64(totpAt(now)), null));
		freshCaptcha();
		assertRejected("loginStr.backError1", controller.getCredit(b64(NAME), b64(PASS), b64("9999"), totpAt(now)));
	}

	@Test
	void wrongCaptchaNotCounted() {
		for (int i = 0; i < 10; i++) {
			freshCaptcha();
			assertRejected("loginStr.backError1", controller.getAuth(b64(NAME), b64(PASS), b64("9999"), null));
		}

		assertSuccess(login(NAME, PASS, totpAt(now)));
	}

	@Test
	void otherAccountUnaffected() {
		store("other");
		wrongPasswords(NAME, 5);

		assertLocked(15, getAuth(NAME, PASS));
		assertSuccess(login("other", PASS, ""));
	}

	@Test
	void paddedNameSharesNameCounter() {
		wrongPasswords(" " + NAME, 5);

		assertLocked(15, getAuth(NAME, PASS));
	}

	/** 鎖定的回應也銷毀驗證碼，三種來源都一樣 */
	@Test
	void lockedResponseDestroysCaptcha() {
		String codeId = "a".repeat(32);
		wrongPasswords(NAME, 5);

		assertLocked(15, getAuth(NAME, PASS));
		assertNull(ctx.session("captcha"));

		freshCaptcha();
		assertLocked(15, controller.getAuth(b64(NAME), b64(PASS), b64(CAPTCHA), 1));
		assertNull(settingService.get("remoteCode"));

		controller.remoteCodeStore.put(codeId, CAPTCHA);
		assertLocked(15, controller.getAuth(b64(NAME), b64(PASS), b64(CAPTCHA), 1, codeId));
		assertNull(controller.remoteCodeStore.get(codeId));
	}

	/** 名稱表滿時不擠掉既有鎖定；沒記到名稱的帳號仍由帳號表擋住，回應同密碼錯 */
	@Test
	void fullTableKeepsLocks() {
		String fresh = "fresh";
		store(fresh);
		wrongPasswords(NAME, 5);
		fillNames();

		assertLocked(15, getAuth(NAME, PASS));

		assertSuccess(getAuth(fresh, PASS));
		wrongPasswords(fresh, 5);
		assertRejected("loginStr.backError2", login(fresh, PASS, ""));
		assertRejected("loginStr.backError2", getAuth(fresh, PASS));
		assertRejected("loginStr.backError2", getCredit(fresh, PASS, ""));
		assertNull(ctx.session("isLogin"));

		now += FIFTEEN_MINUTES;
		assertSuccess(login(fresh, PASS, ""));
	}

	/** 相同的失敗歷程，回應看不出帳號存不存在 */
	@Test
	void sameHistorySameResponse() {
		String wrong = errorJson(m.get("loginStr.backError2"));
		String locked = errorJson(lockedMessage(15));
		List<String> lockedAtSixth = List.of(wrong, wrong, wrong, wrong, wrong, locked);

		store("known");
		assertEquals(lockedAtSixth, wrongResponses("known", 6));
		assertEquals(lockedAtSixth, wrongResponses("unknown", 6));

		fillNames();
		store("known2");
		assertEquals(Collections.nCopies(6, wrong), wrongResponses("known2", 6));
		assertEquals(Collections.nCopies(6, wrong), wrongResponses("unknown2", 6));

		now += FIFTEEN_MINUTES;
		assertEquals(lockedAtSixth, wrongResponses("known2", 6));
		assertEquals(lockedAtSixth, wrongResponses("unknown2", 6));
	}

	@Test
	void loginSuccessResets() {
		wrongPasswords(NAME, 4);
		assertSuccess(login(NAME, PASS, totpAt(now)));
		wrongPasswords(NAME, 4);

		assertSuccess(getAuth(NAME, PASS));
	}

	@Test
	void creditSuccessResets() {
		wrongPasswords(NAME, 4);
		JsonResult<?> credit = getCredit(NAME, PASS, totpAt(now));
		assertSuccess(credit);
		assertNotNull(((Map<?, ?>) credit.getObj()).get("creditKey"));
		wrongPasswords(NAME, 4);

		assertSuccess(getAuth(NAME, PASS));
	}

	@Test
	void nameLockAppliesToLoginAndCredit() {
		wrongPasswords(NAME, 5);

		assertLocked(15, login(NAME, PASS, totpAt(now)));
		assertNull(ctx.session("isLogin"));

		assertLocked(15, getCredit(NAME, PASS, totpAt(now)));
		assertNull(settingService.get("remoteCode"));
	}

	@Test
	void getAuthSuccessDoesNotReset() {
		wrongPasswords(NAME, 4);
		assertSuccess(getAuth(NAME, PASS));
		wrongPasswords(NAME, 1);

		assertLocked(15, getAuth(NAME, PASS));
	}

	@Test
	void totpReplayRejectedAndCounted() {
		String totp = totpAt(now);
		assertSuccess(login(NAME, PASS, totp));

		assertRejected("loginStr.backError6", login(NAME, PASS, totp));

		wrongPasswords(NAME, 3);
		assertSuccess(getAuth(NAME, PASS));
		wrongPasswords(NAME, 1);
		assertLocked(15, getAuth(NAME, PASS));
	}

	@Test
	void creditTotpReplayRejected() {
		String totp = totpAt(now);
		assertSuccess(getCredit(NAME, PASS, totp));

		assertRejected("loginStr.backError6", getCredit(NAME, PASS, totp));

		wrongPasswords(NAME, 3);
		assertSuccess(getAuth(NAME, PASS));
		wrongPasswords(NAME, 1);
		assertLocked(15, getAuth(NAME, PASS));
	}

	@Test
	void nextWindowAccepted() {
		assertSuccess(login(NAME, PASS, totpAt(now)));

		now += 30_000;
		assertSuccess(login(NAME, PASS, totpAt(now)));
	}

	/** 密碼比對很慢，同時送出的請求若都先看到「未鎖」，實際能試的密碼就不只 5 組 */
	@Test
	void parallelWrongPasswordsStopAtFive() throws Exception {
		int threads = 12;
		CountDownLatch ready = new CountDownLatch(threads);
		CountDownLatch start = new CountDownLatch(1);
		ExecutorService pool = Executors.newFixedThreadPool(threads);
		try {
			List<Future<JsonResult<?>>> futures = new ArrayList<>();
			for (int i = 0; i < threads; i++) {
				futures.add(pool.submit(() -> {
					// 每條執行緒有自己的請求與驗證碼
					ContextHolder.currentSet(new FakeContext("/adminPage/login/getAuth").method("POST").session("captcha", CAPTCHA));
					try {
						ready.countDown();
						start.await();
						return controller.getAuth(b64(NAME), b64("wrong"), b64(CAPTCHA), null);
					} finally {
						ContextHolder.currentRemove();
					}
				}));
			}
			assertTrue(ready.await(10, TimeUnit.SECONDS));
			start.countDown();
			List<String> messages = new ArrayList<>();
			for (Future<JsonResult<?>> future : futures) {
				messages.add(future.get(60, TimeUnit.SECONDS).getMsg());
			}

			assertEquals(5, passwordChecks.get());
			assertEquals(5, Collections.frequency(messages, m.get("loginStr.backError2")));
			assertEquals(threads - 5, Collections.frequency(messages, lockedMessage(15)));
		} finally {
			pool.shutdownNow();
		}
	}
}
