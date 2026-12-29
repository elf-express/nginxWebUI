package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.concurrent.Callable;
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
import com.cym.service.AdminService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-769：初始化要驗證碼、同時送出也只會有一個超管，名稱照管理員名稱規則。 */
class LoginControllerInitTest {
	/** 有大寫、小寫、數字且超過 8 字 */
	private static final String PASS = TestEnv.get("NWU_TEST_ADMIN_PASS");
	private static final String CAPTCHA = "1234";

	private InMemorySqlHelper sqlHelper;
	private MessageUtils m;
	private LoginController controller;
	private FakeContext ctx;

	@BeforeEach
	void setUp() {
		useSqlHelper(new InMemorySqlHelper());
		ctx = initContext();
		ContextHolder.currentSet(ctx);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private void useSqlHelper(InMemorySqlHelper helper) {
		sqlHelper = helper;
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		AdminService adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sqlHelper);

		controller = new LoginController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(controller, "adminService", adminService);
		ReflectUtil.setFieldValue(controller, "settingService", settingService);
		ReflectUtil.setFieldValue(controller, "m", m);
	}

	private static FakeContext initContext() {
		return new FakeContext("/adminPage/login/addAdmin").method("POST").session("captcha", CAPTCHA);
	}

	private void assertRejected(String messageKey, JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertNotNull(m.get(messageKey), messageKey);
		assertEquals(m.get(messageKey), result.getMsg());
	}

	private long adminCount() {
		return sqlHelper.findAllCount(Admin.class);
	}

	@Test
	void addAdminWithoutCodeIsBackError1() {
		assertRejected("loginStr.backError1", controller.addAdmin("bob", PASS, null));

		assertEquals(0, adminCount());
	}

	/** 沒要過驗證碼也沒帶 code：兩邊都是 null 不算相符 */
	@Test
	void addAdminWithoutCaptchaIsBackError1() {
		ctx.sessionRemove("captcha");

		assertRejected("loginStr.backError1", controller.addAdmin("bob", PASS, null));

		assertEquals(0, adminCount());
	}

	@Test
	void addAdminWithCodeSucceeds() {
		JsonResult<?> result = controller.addAdmin("bob", PASS, CAPTCHA);

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(1, adminCount());
		Admin admin = sqlHelper.findAll(Admin.class).get(0);
		assertEquals("bob", admin.getName());
		assertEquals(0, admin.getType());
		assertEquals(Boolean.FALSE, admin.getAuth());
		assertTrue(EncodePassUtils.matches(PASS, admin.getPass()));
		assertNull(ctx.session("captcha"), "比對後銷毀");
	}

	@Test
	void codeDestroyedAfterCompare() {
		assertRejected("loginStr.backError1", controller.addAdmin("bob", PASS, "9999"));

		assertNull(ctx.session("captcha"));
		assertEquals(0, adminCount());
	}

	/** E-906（E-828 條件 91）：已有管理員時仍先比驗證碼；兩種都被擋，原本那一位不變 */
	@Test
	void addAdminChecksCaptchaBeforeExistingAdmin() {
		String hash = EncodePassUtils.encode(TestEnv.fixturePass("e897-root"));
		Admin existing = new Admin();
		existing.setName("e897-root");
		existing.setPass(hash);
		existing.setType(0);
		sqlHelper.insertOrUpdate(existing);

		assertRejected("loginStr.backError1", controller.addAdmin("bob", PASS, null));
		assertOnlyAdminIs("e897-root", hash);

		// 上一次比對後驗證碼已銷毀，重新放才走得到「已有管理員」的檢查
		ctx.session("captcha", CAPTCHA);
		assertRejected("loginStr.backError4", controller.addAdmin("bob", PASS, CAPTCHA));
		assertOnlyAdminIs("e897-root", hash);
	}

	private void assertOnlyAdminIs(String name, String hash) {
		assertEquals(1, adminCount());
		Admin admin = sqlHelper.findAll(Admin.class).get(0);
		assertEquals(name, admin.getName());
		assertEquals(hash, admin.getPass());
	}

	/**
	 * 查完筆數就等另一條執行緒也查完：查詢若在鎖外，兩邊都會看到 0 筆而各建一個；在鎖內時另一條進不來，等到逾時就繼續。
	 * 逾時只影響「鎖壞掉時抓不抓得到」，不影響正確程式的結果。
	 */
	@Test
	void concurrentAddAdminCreatesOne() throws Exception {
		CountDownLatch counted = new CountDownLatch(2);
		useSqlHelper(new InMemorySqlHelper() {
			@Override
			public Long findAllCount(Class<?> type) {
				Long count = super.findAllCount(type);
				counted.countDown();
				try {
					counted.await(500, TimeUnit.MILLISECONDS);
				} catch (InterruptedException e) {
					Thread.currentThread().interrupt();
				}
				return count;
			}
		});
		CountDownLatch ready = new CountDownLatch(2);
		CountDownLatch start = new CountDownLatch(1);
		ExecutorService pool = Executors.newFixedThreadPool(2);
		try {
			Future<JsonResult<?>> first = pool.submit(addAdminTogether("bob", ready, start));
			Future<JsonResult<?>> second = pool.submit(addAdminTogether("carol", ready, start));
			assertTrue(ready.await(10, TimeUnit.SECONDS));
			start.countDown();
			List<JsonResult<?>> results = List.of(first.get(30, TimeUnit.SECONDS), second.get(30, TimeUnit.SECONDS));

			assertEquals(1, sqlHelper.findAll(Admin.class).size());
			assertEquals(1, results.stream().filter(JsonResult::isSuccess).count());
			assertRejected("loginStr.backError4", results.stream().filter(r -> !r.isSuccess()).findFirst().orElseThrow());
		} finally {
			pool.shutdownNow();
		}
	}

	/** 每條執行緒有自己的請求與驗證碼 */
	private Callable<JsonResult<?>> addAdminTogether(String name, CountDownLatch ready, CountDownLatch start) {
		return () -> {
			ContextHolder.currentSet(initContext());
			try {
				ready.countDown();
				start.await();
				return controller.addAdmin(name, PASS, CAPTCHA);
			} finally {
				ContextHolder.currentRemove();
			}
		};
	}

	@Test
	void addAdminRejectsInvalidName() {
		assertRejected("adminStr.nameInvalid", controller.addAdmin("<img src=x>", PASS, CAPTCHA));

		assertEquals(0, adminCount());
	}

	@Test
	void addAdminTrimsName() {
		assertTrue(controller.addAdmin("  bob  ", PASS, CAPTCHA).isSuccess());

		assertEquals("bob", sqlHelper.findAll(Admin.class).get(0).getName());
	}
}
