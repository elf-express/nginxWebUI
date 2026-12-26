package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.SettingService;
import com.cym.service.TokenAttemptLimiter;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.bean.BeanUtil;
import cn.hutool.core.bean.copier.CopyOptions;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** 取得 API token：帳密錯誤或沒有接口權限都不發 token，有權限才發。 */
class TokenControllerTest {
	private InMemorySqlHelper sqlHelper;
	private AdminService adminService;
	private MessageUtils m;
	private TokenController controller;
	private long[] now;

	/** 與正式 SqlHelper 相同，updateById 只寫入非 null 欄位（makeToken 依賴這個行為）。 */
	static class PartialUpdateSqlHelper extends InMemorySqlHelper {
		@Override
		public void updateById(Object object) {
			Object existing = findById((String) ReflectUtil.getFieldValue(object, "id"), object.getClass());
			if (existing == null) {
				return;
			}
			BeanUtil.copyProperties(object, existing, CopyOptions.create().ignoreNullValue());
		}
	}

	@BeforeEach
	void setUp() {
		now = new long[] { 1_000_000L };
		sqlHelper = new PartialUpdateSqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);

		adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sqlHelper);

		controller = new TokenController();
		ReflectUtil.setFieldValue(controller, "adminService", adminService);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sqlHelper);
		controller.names = new TokenAttemptLimiter(() -> now[0], TokenAttemptLimiter.MAX_NAMES);
		controller.accounts = new TokenAttemptLimiter(() -> now[0], 0);
	}

	private Admin admin(String name, String pass, boolean api) {
		Admin admin = new Admin();
		admin.setName(name);
		admin.setPass(EncodePassUtils.encode(pass));
		admin.setApi(api);
		sqlHelper.insertOrUpdate(admin);
		return admin;
	}

	private static String json(JsonResult r) {
		return JSONUtil.toJsonStr(r);
	}

	private void wrong(String name, int times) {
		for (int i = 0; i < times; i++) {
			assertRejected(controller.getToken(name, "wrong"));
		}
	}

	private void assertRejected(JsonResult result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("loginStr.backError2"), result.getMsg());
	}

	private static void assertHasToken(JsonResult result) {
		assertTrue(result.isSuccess());
		assertNotNull(((Map<?, ?>) result.getObj()).get("token"));
	}

	@Test
	void wrongPasswordGetsNoToken() {
		admin("api", "secret", true);

		JsonResult result = controller.getToken("api", "wrong");

		assertFalse(result.isSuccess());
		assertEquals(m.get("loginStr.backError2"), result.getMsg());
		assertNull(sqlHelper.findAll(Admin.class).get(0).getToken());
	}

	@Test
	void adminWithoutApiPermissionGetsNoToken() {
		admin("noapi", "secret", false);

		JsonResult result = controller.getToken("noapi", "secret");

		assertFalse(result.isSuccess());
		assertEquals(m.get("loginStr.backError2"), result.getMsg());
		assertNull(sqlHelper.findAll(Admin.class).get(0).getToken());
	}

	@Test
	@SuppressWarnings("unchecked")
	void adminWithApiPermissionGetsWorkingToken() {
		Admin admin = admin("api", "secret", true);
		long before = System.currentTimeMillis();

		JsonResult result = controller.getToken("api", "secret");

		assertTrue(result.isSuccess());
		Map<String, Object> obj = (Map<String, Object>) result.getObj();
		String token = (String) obj.get("token");
		assertNotNull(token);
		assertTrue((Long) obj.get("tokenTimeout") > before);

		Admin byToken = adminService.getByToken(token);
		assertNotNull(byToken);
		assertEquals(admin.getId(), byToken.getId());
		assertTrue(byToken.getApi());
	}

	@Test
	void expiredTokenIsNotFound() {
		Admin admin = admin("api", "secret", true);
		admin.setToken("old-token");
		admin.setTokenTimeout(System.currentTimeMillis() - 1000);

		assertNull(adminService.getByToken("old-token"));
		assertNull(adminService.getByToken(null));
	}

	@Test
	void lockedAfterFiveWrongPasswords() {
		Admin admin = admin("api", "secret", true);
		wrong("api", 5);

		assertRejected(controller.getToken("api", "secret"));
		assertNull(sqlHelper.findById(admin.getId(), Admin.class).getToken());

		now[0] += 900_000;
		assertHasToken(controller.getToken("api", "secret"));
	}

	@Test
	void fifthAttemptWithCorrectPasswordSucceedsAndResets() {
		admin("api", "secret", true);
		wrong("api", 4);
		assertHasToken(controller.getToken("api", "secret"));
		wrong("api", 4);
		assertHasToken(controller.getToken("api", "secret"));
	}

	@Test
	void noApiCorrectPasswordLooksLikeWrongPassword() {
		admin("noapi", "secret", false);

		JsonResult wrong = controller.getToken("noapi", "wrong");
		JsonResult correct = controller.getToken("noapi", "secret");

		assertEquals(json(wrong), json(correct));
		assertRejected(correct);
	}

	@Test
	void noApiCorrectPasswordCountsAsAttempt() {
		Admin admin = admin("noapi", "secret", false);
		for (int i = 0; i < 5; i++) {
			assertRejected(controller.getToken("noapi", "secret"));
		}

		admin.setApi(true);
		assertRejected(controller.getToken("noapi", "secret"));

		now[0] += 900_000;
		assertHasToken(controller.getToken("noapi", "secret"));
	}

	@Test
	void paddedNameSharesNameCounter() {
		admin("api", "secret", true);
		wrong(" api", 5);
		assertRejected(controller.getToken("api", "secret"));
	}

	@Test
	void accountLockAppliesWhenNameIsNotLocked() {
		Admin a = admin("api", "secret", true);
		for (int i = 0; i < 5; i++) {
			controller.accounts.attempt(a.getId());
		}

		assertRejected(controller.getToken("api", "secret"));
		assertNull(sqlHelper.findById(a.getId(), Admin.class).getToken());
	}

	@Test
	void fullNameTableStillLocksAccount() {
		admin("api", "secret", true);
		for (int i = 0; i < 10_000; i++) {
			controller.names.attempt("n" + i);
		}
		wrong("api", 5);
		assertRejected(controller.getToken("api", "secret"));
	}

	/** 回歸測試 */
	@Test
	void otherAccountUnaffected() {
		admin("api", "secret", true);
		admin("api2", "secret", true);
		wrong("api", 5);
		assertHasToken(controller.getToken("api2", "secret"));
	}

	/** 回歸測試：第 6 次是鎖定的回應，仍要相同 */
	@Test
	void unknownNameSameResponsesAsKnown() {
		admin("api", "secret", true);
		for (int i = 0; i < 6; i++) {
			assertEquals(json(controller.getToken("api", "wrong")), json(controller.getToken("ghost", "wrong")));
		}
	}

	/** 回歸測試：啟用兩步驗證的帳號維持只憑帳密取得 token */
	@Test
	void twoStepAccountStillGetsTokenByPassword() {
		admin("totp", "secret", true).setAuth(true);
		assertHasToken(controller.getToken("totp", "secret"));
	}
}
