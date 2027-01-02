package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.PasswordVerifier;
import com.cym.service.SettingService;
import com.cym.sqlhelper.bean.Sort;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.bean.BeanUtil;
import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;

/** E-769：記住我只在勾選時核發，7 天內沿用同一把，過期或沒有時間紀錄就失效。 */
class LoginControllerAutoKeyTest {
	private static final String NAME = "admin";
	private static final String PASS = TestEnv.get("NWU_TEST_ADMIN_PASS");
	private static final String CAPTCHA = "1234";
	private static final long NOW = 1_790_000_000_000L;

	private InMemorySqlHelper sqlHelper;
	private LoginController controller;
	private FakeContext ctx;
	private String adminId;

	/** 讀出來的是複本：改了卻沒寫回的欄位不會被當成已存檔 */
	private static final class DetachedSqlHelper extends InMemorySqlHelper {
		@Override
		public <T> T findById(String id, Class<T> type) {
			T row = super.findById(id, type);
			return row == null ? null : BeanUtil.copyProperties(row, type);
		}

		@Override
		public <T> List<T> findAll(Sort sort, Class<T> type) {
			return super.findAll(sort, type).stream().map(row -> BeanUtil.copyProperties(row, type)).toList();
		}
	}

	@BeforeEach
	void setUp() {
		sqlHelper = new DetachedSqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		MessageUtils m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		AdminService adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sqlHelper);

		controller = new LoginController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(controller, "adminService", adminService);
		ReflectUtil.setFieldValue(controller, "settingService", settingService);
		ReflectUtil.setFieldValue(controller, "m", m);
		PasswordVerifier passwordVerifier = new PasswordVerifier();
		ReflectUtil.setFieldValue(passwordVerifier, "adminService", adminService);
		ReflectUtil.setFieldValue(passwordVerifier, "m", m);
		ReflectUtil.setFieldValue(controller, "passwordVerifier", passwordVerifier);
		LongSupplier fixed = () -> NOW;
		ReflectUtil.setFieldValue(controller, "clock", fixed);

		Admin admin = new Admin();
		admin.setName(NAME);
		admin.setPass(EncodePassUtils.encode(PASS));
		admin.setAuth(false);
		admin.setType(0);
		adminId = sqlHelper.insertOrUpdate(admin);

		ctx = new FakeContext("/adminPage/login/login").method("POST");
		ContextHolder.currentSet(ctx);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private static String b64(String value) {
		return Base64.encode(Base64.encode(value));
	}

	private static Long daysAgo(int days) {
		return NOW - TimeUnit.DAYS.toMillis(days);
	}

	private Admin stored() {
		return sqlHelper.findById(adminId, Admin.class);
	}

	private void store(String autoKey, Long autoKeyTime) {
		Admin admin = stored();
		admin.setAutoKey(autoKey);
		admin.setAutoKeyTime(autoKeyTime);
		sqlHelper.updateAllColumnById(admin);
	}

	/** 登入成功，回傳回應的 obj；驗證碼比對後就銷毀，每次都要重設 */
	private Map<?, ?> login(String remember) {
		ctx.session("captcha", CAPTCHA);
		JsonResult<?> result = controller.submitLogin(b64(NAME), b64(PASS), b64(CAPTCHA), null, remember);
		assertTrue(result.isSuccess(), result.getMsg());
		return (Map<?, ?>) result.getObj();
	}

	private void assertAutoLoginRejected(String autoKey) {
		assertFalse(controller.autoLogin(autoKey).isSuccess());
		assertNull(ctx.session("isLogin"));
		assertNull(ctx.session("admin"));
	}

	@Test
	void noRememberNoAutoKey() {
		store("K", daysAgo(1));

		assertFalse(login(null).containsKey("autoKey"));

		assertEquals("K", stored().getAutoKey());
		assertEquals(daysAgo(1), stored().getAutoKeyTime());
	}

	@Test
	void rememberIssuesAndStamps() {
		String autoKey = (String) login("1").get("autoKey");

		assertEquals(autoKey, UUID.fromString(autoKey).toString());
		assertEquals(autoKey, stored().getAutoKey());
		assertEquals(NOW, stored().getAutoKeyTime());
	}

	@Test
	void rememberReusesValidKey() {
		store("K", daysAgo(1));

		assertEquals("K", login("1").get("autoKey"));

		assertEquals("K", stored().getAutoKey());
		assertEquals(NOW, stored().getAutoKeyTime());
	}

	@Test
	void rememberReplacesExpiredKey() {
		for (Long time : new Long[] { daysAgo(8), null }) {
			store("K", time);

			Object autoKey = login("1").get("autoKey");

			assertNotEquals("K", autoKey, "autoKeyTime=" + time);
			assertEquals(autoKey, stored().getAutoKey());
			assertEquals(NOW, stored().getAutoKeyTime());
		}
	}

	@Test
	void autoLoginRejectsEightDaysOld() {
		store("K", daysAgo(8));

		assertAutoLoginRejected("K");

		assertEquals(daysAgo(8), stored().getAutoKeyTime());
	}

	@Test
	void autoLoginAcceptsSixDaysAndRestamps() {
		store("K", daysAgo(6));

		assertTrue(controller.autoLogin("K").isSuccess());

		assertEquals(Boolean.TRUE, ctx.session("isLogin"));
		assertEquals("K", stored().getAutoKey());
		assertEquals(NOW, stored().getAutoKeyTime());
	}

	/** 剛好 7 天還算有效，多 1 毫秒就過期 */
	@Test
	void autoLoginLimitIsSevenDaysInclusive() {
		store("K", daysAgo(7) - 1);
		assertAutoLoginRejected("K");

		store("K", daysAgo(7));
		assertTrue(controller.autoLogin("K").isSuccess());
	}

	@Test
	void autoLoginRejectsNullTime() {
		store("K", null);

		assertAutoLoginRejected("K");
	}

	/** 登出後 autoKey 是 null，空白的 key 不能配到這種帳號 */
	@Test
	void blankAutoKeyNeverMatches() {
		for (String stored : new String[] { null, "" }) {
			store(stored, NOW);
			assertAutoLoginRejected("");
			assertAutoLoginRejected(null);
		}
	}
}
