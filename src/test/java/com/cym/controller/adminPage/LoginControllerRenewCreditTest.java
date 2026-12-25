package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.model.Credit;
import com.cym.service.CreditService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** renewCredit：只收 POST 內容裡的 creditKey，失敗一律回 loginStr.creditInvalid 且不改任何 key。 */
class LoginControllerRenewCreditTest {
	private static final String KEY = "k1";

	private InMemorySqlHelper sqlHelper;
	private MessageUtils m;
	private LoginController controller;
	private String adminId;

	/** 補上查詢字串：FakeContext 沿用 ContextEmpty，queryString() 固定回 null */
	private static class QueryContext extends FakeContext {
		private final String query;

		QueryContext(String query) {
			super("/adminPage/login/renewCredit");
			this.query = query;
		}

		@Override
		public String queryString() {
			return query;
		}
	}

	@BeforeEach
	void setUp() {
		sqlHelper = new InMemorySqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		CreditService creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sqlHelper);
		controller = new LoginController();
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "creditService", creditService);

		adminId = sqlHelper.insertOrUpdate(new Admin());
		store(KEY, System.currentTimeMillis() + 86400000L);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private void store(String key, long expireTime) {
		Credit credit = new Credit();
		credit.setKey(key);
		credit.setAdminId(adminId);
		credit.setExpireTime(expireTime);
		sqlHelper.insertOrUpdate(credit);
	}

	private JsonResult<?> renew(String method, String query, String key) {
		ContextHolder.currentSet(new QueryContext(query).method(method));
		return controller.renewCredit(key);
	}

	private List<String> snapshot() {
		return sqlHelper.findAll(Credit.class).stream()
				.map(row -> row.getKey() + "|" + row.getExpireTime() + "|" + row.getReplacedBy()).toList();
	}

	private void assertRejected(String method, String query, String key) {
		List<String> before = snapshot();
		JsonResult<?> result = renew(method, query, key);
		assertFalse(result.isSuccess());
		assertNotNull(result.getMsg());
		assertEquals(m.get("loginStr.creditInvalid"), result.getMsg());
		assertNull(result.getObj());
		assertEquals(before, snapshot());
	}

	@Test
	void postValidKeyReturnsNewKey() {
		JsonResult<?> result = renew("POST", null, KEY);

		assertTrue(result.isSuccess());
		assertEquals(2, sqlHelper.findAllCount(Credit.class));
		Credit added = sqlHelper.findAll(Credit.class).get(1);
		assertNotEquals(KEY, added.getKey());
		assertEquals(adminId, added.getAdminId());
		// 只回 creditKey，不像 getCredit 另外回 system
		assertEquals(Map.of("creditKey", added.getKey()), result.getObj());
	}

	@Test
	void getIsRejected() {
		assertRejected("GET", null, KEY);
		assertRejected("GET", "creditKey=" + KEY, KEY);
	}

	@Test
	void postWithQueryCreditKeyIsRejected() {
		assertRejected("POST", "creditKey=" + KEY, KEY);
		assertRejected("POST", "a=1&%63reditKey", KEY);
		// 對照：查詢字串沒有 creditKey 就照常換新
		assertTrue(renew("POST", "a=1", KEY).isSuccess());
	}

	@Test
	void invalidKeyIsRejected() {
		store("expired", System.currentTimeMillis() - 1000);
		for (String key : new String[] { null, "", "k9", "expired" }) {
			assertRejected("POST", null, key);
		}
	}

	@Test
	void queryCreditKeyVariants() {
		for (String query : new String[] { "creditKey", "creditKey=", "a=1&creditKey=x", "creditKey=x&a=1", "%63reditKey=x",
				"%zz=1&creditKey=x" }) {
			assertTrue(LoginController.queryHasCreditKey(query), query);
		}
		// 解不開的 % 序列不丟例外，也不算 creditKey
		for (String query : new String[] { null, "", "&", "=x", "xcreditKey=1", "creditKeyx=1", "a=creditKey", "%zz=1", "%",
				"creditKey%=x" }) {
			assertFalse(LoginController.queryHasCreditKey(query), query);
		}
	}
}
