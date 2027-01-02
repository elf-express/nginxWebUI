package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.model.AdminGroup;
import com.cym.model.Credit;
import com.cym.model.Setting;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.PasswordVerifier;
import com.cym.service.RemoteCodeStore;
import com.cym.service.SettingService;
import com.cym.service.WafDatabaseFixture;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.TestMessages;
import com.cym.utils.AuthUtils;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;

/** E-933：getCredit 與改密碼同時進行時，改完密碼後不留下以舊密碼取得的 creditKey。 */
class LoginControllerCreditRaceTest {
	private static final String NAME = "admin";
	private static final String OLD_PASS = "OldPass1234";
	private static final String NEW_PASS = "NewPass1234";
	private static final String CAPTCHA = "1234";
	private static final long WAIT_SECONDS = 10;

	private WafDatabaseFixture db;
	private SettingService settingService;
	private AdminService adminService;
	private CreditService creditService;
	private MessageUtils m;
	private LoginController controller;
	private Admin admin;
	private ExecutorService pool;

	/** 設定後，下一次 AdminService.login 回傳前停在這裡 */
	private volatile Gate afterLogin;
	/** 設定後，下一次寫入 Credit 前停在這裡（此時沒有占用資料庫連線） */
	private volatile Gate beforeCreditInsert;

	/** 讓一個執行緒停住，等測試放行 */
	private static final class Gate {
		private final CountDownLatch reached = new CountDownLatch(1);
		private final CountDownLatch released = new CountDownLatch(1);

		void pause() {
			reached.countDown();
			try {
				assertTrue(released.await(WAIT_SECONDS * 2, TimeUnit.SECONDS), "gate was never released");
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
				throw new IllegalStateException(e);
			}
		}

		void awaitReached() throws InterruptedException {
			assertTrue(reached.await(WAIT_SECONDS, TimeUnit.SECONDS), "request never reached the gate");
		}

		void release() {
			released.countDown();
		}
	}

	@BeforeEach
	void setUp() throws Exception {
		db = WafDatabaseFixture.open();
		db.tableUtils.initTable(Admin.class);
		db.tableUtils.initTable(AdminGroup.class);
		db.tableUtils.initTable(Credit.class);
		db.tableUtils.initTable(Setting.class);

		SqlHelper sqlHelper = new SqlHelper() {
			@Override
			public String insertOrUpdate(Object object) {
				Gate gate = beforeCreditInsert;
				if (gate != null && object instanceof Credit) {
					beforeCreditInsert = null;
					gate.pause();
				}
				return super.insertOrUpdate(object);
			}
		};
		ReflectUtil.setFieldValue(sqlHelper, "jdbcTemplate", db.jdbcTemplate);
		ReflectUtil.setFieldValue(sqlHelper, "tableUtils", db.tableUtils);
		ReflectUtil.setFieldValue(sqlHelper, "print", false);

		settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		AuthUtils authUtils = new AuthUtils();

		creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sqlHelper);

		adminService = new AdminService() {
			@Override
			public Admin login(String name, String pass) {
				Admin found = super.login(name, pass);
				Gate gate = afterLogin;
				if (gate != null) {
					afterLogin = null;
					gate.pause();
				}
				return found;
			}
		};
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(adminService, "authUtils", authUtils);
		ReflectUtil.setFieldValue(adminService, "creditService", creditService);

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
		ReflectUtil.setFieldValue(controller, "creditService", creditService);

		admin = new Admin();
		admin.setName(NAME);
		admin.setPass(EncodePassUtils.encode(OLD_PASS));
		admin.setAuth(false);
		admin.setType(1);
		sqlHelper.insertOrUpdate(admin);

		pool = Executors.newCachedThreadPool();
	}

	@AfterEach
	void tearDown() throws Exception {
		pool.shutdownNow();
		assertTrue(pool.awaitTermination(WAIT_SECONDS, TimeUnit.SECONDS), "request threads did not stop");
		db.close();
	}

	private static String b64(String value) {
		return Base64.encode(Base64.encode(value));
	}

	/** 目前的請求內容是 thread-local，每個執行緒各自設定 */
	private JsonResult<?> getCredit(String pass) {
		ContextHolder.currentSet(new FakeContext("/adminPage/login").method("POST"));
		try {
			settingService.set("remoteCode", CAPTCHA);
			return controller.getCredit(b64(NAME), b64(pass), b64(CAPTCHA), "");
		} finally {
			ContextHolder.currentRemove();
		}
	}

	private void changePassword() {
		Admin form = new Admin();
		form.setId(admin.getId());
		form.setAuth(false);
		form.setPass(NEW_PASS);
		adminService.changePassOver(form);
	}

	private long keyCount() {
		return db.sqlHelper.findCountByQuery(new ConditionAndWrapper().eq("adminId", admin.getId()), Credit.class);
	}

	private String storedPass() {
		return db.sqlHelper.findById(admin.getId(), Admin.class).getPass();
	}

	private static String creditKey(JsonResult<?> result) {
		return result.getObj() instanceof Map<?, ?> map ? (String) map.get("creditKey") : null;
	}

	private void assertUsableKey(JsonResult<?> result) {
		assertTrue(result.isSuccess(), result.getMsg());
		assertTrue(creditService.check(creditKey(result)));
	}

	/** 等到執行緒卡在鎖上或已結束 */
	private static void awaitBlockedOrDone(Thread thread) throws InterruptedException {
		long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(WAIT_SECONDS);
		while (thread.getState() != Thread.State.BLOCKED && thread.getState() != Thread.State.TERMINATED) {
			assertTrue(System.nanoTime() < deadline, "password change neither blocked nor finished: " + thread.getState());
			Thread.sleep(5);
		}
	}

	@Test
	void passwordChangedBeforeIssueGetsNoKey() throws Exception {
		Gate gate = new Gate();
		afterLogin = gate;
		JsonResult<?> result;
		try {
			Future<JsonResult<?>> request = pool.submit(() -> getCredit(OLD_PASS));
			gate.awaitReached();
			changePassword();
			gate.release();
			result = request.get(WAIT_SECONDS, TimeUnit.SECONDS);
		} finally {
			gate.release();
		}

		assertFalse(result.isSuccess());
		assertNotNull(m.get("loginStr.backError2"));
		assertEquals(m.get("loginStr.backError2"), result.getMsg());
		assertEquals(0, keyCount());

		assertUsableKey(getCredit(NEW_PASS));
	}

	@Test
	void passwordChangeDuringIssueRevokesTheKey() throws Exception {
		Gate gate = new Gate();
		beforeCreditInsert = gate;
		Thread change = new Thread(this::changePassword, "change-password");
		change.setDaemon(true);
		JsonResult<?> result;
		try {
			Future<JsonResult<?>> request = pool.submit(() -> getCredit(OLD_PASS));
			gate.awaitReached();
			change.start();
			awaitBlockedOrDone(change);
			gate.release();
			result = request.get(WAIT_SECONDS, TimeUnit.SECONDS);
			change.join(TimeUnit.SECONDS.toMillis(WAIT_SECONDS));
			assertFalse(change.isAlive(), "password change did not finish");
		} finally {
			gate.release();
		}

		assertEquals(0, keyCount());
		String key = creditKey(result);
		if (key != null) {
			assertFalse(creditService.check(key));
		}
		assertTrue(EncodePassUtils.matches(NEW_PASS, storedPass()));
	}

	@Test
	void legacyHashAccountStillGetsKey() {
		admin.setPass(EncodePassUtils.encodeLegacy(OLD_PASS));
		db.sqlHelper.updateById(admin);
		assertTrue(EncodePassUtils.needsUpgrade(storedPass()));

		assertUsableKey(getCredit(OLD_PASS));
		assertFalse(EncodePassUtils.needsUpgrade(storedPass()));
	}
}
