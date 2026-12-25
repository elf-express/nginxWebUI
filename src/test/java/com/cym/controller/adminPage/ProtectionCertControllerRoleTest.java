package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;

/** E-554：protectionCert/role 只看本機 session 的帳號，不看 creditKey 或 token。 */
class ProtectionCertControllerRoleTest {
	private static final String PATH = "/adminPage/protectionCert/role";

	@AfterEach
	void clear() {
		ContextHolder.currentRemove();
	}

	private static Admin admin(int type) {
		Admin admin = new Admin();
		admin.setId("a-" + type);
		admin.setName("role-" + type);
		admin.setType(type);
		return admin;
	}

	private Map<?, ?> roleFor(FakeContext ctx) {
		return roleFor(ctx, new ProtectionCertController());
	}

	private Map<?, ?> roleFor(FakeContext ctx, ProtectionCertController controller) {
		ContextHolder.currentSet(ctx);
		JsonResult result = controller.role();
		assertTrue(result.isSuccess());
		return (Map<?, ?>) result.getObj();
	}

	@Test
	void superAdminSessionIsSuper() {
		assertEquals(Map.of("superAdmin", true), roleFor(new FakeContext(PATH).session("isLogin", true).session("admin", admin(0))));
	}

	@Test
	void restrictedSessionIsNotSuper() {
		assertEquals(Map.of("superAdmin", false), roleFor(new FakeContext(PATH).session("isLogin", true).session("admin", admin(1))));
	}

	@Test
	void noSessionIsNotSuper() {
		assertEquals(Map.of("superAdmin", false), roleFor(new FakeContext(PATH)));
	}

	@Test
	void creditKeyAndTokenWithoutSessionAreIgnored() {
		// 超管的 creditKey 與 token 都查得到帳號：若 role 改走 getAdmin() 這裡就會變成 true
		InMemorySqlHelper sql = new InMemorySqlHelper();
		Admin root = new Admin();
		root.setName("role-root");
		root.setType(0);
		root.setApi(true);
		root.setToken("super-token");
		root.setTokenTimeout(System.currentTimeMillis() + 3600_000L);
		sql.insertOrUpdate(root);
		CreditService creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sql);
		String key = creditService.make(root.getId());
		AdminService adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(adminService, "creditService", creditService);
		assertEquals(0, adminService.getByCreditKey(key).getType());
		assertEquals(0, adminService.getByToken("super-token").getType());

		ProtectionCertController controller = new ProtectionCertController();
		ReflectUtil.setFieldValue(controller, "adminService", adminService);
		assertEquals(Map.of("superAdmin", false),
				roleFor(new FakeContext(PATH).param("creditKey", key).header("token", "super-token"), controller));
	}
}
