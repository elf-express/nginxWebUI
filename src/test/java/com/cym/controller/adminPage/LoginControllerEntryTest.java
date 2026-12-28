package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.config.AdminCsrfGuard;
import com.cym.testsupport.FakeContext;

/** E-625、E-823：登入頁與 noServer 一律回 Vue 殼，legacy=1 不起作用。 */
class LoginControllerEntryTest {
	private static final String LOGIN = "/adminPage/login";

	private LoginController controller;

	@BeforeEach
	void setUp() {
		controller = new LoginController();
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private static FakeContext request(String path) {
		FakeContext ctx = new FakeContext(path);
		ContextHolder.currentSet(ctx);
		return ctx;
	}

	@Test
	void adminDefaultReturnsShell() {
		// controller 沒有 sqlHelper 也要能回殼：不可以查管理員筆數
		FakeContext ctx = request(LOGIN).param("legacy", "1");
		ModelAndView page = controller.admin(new ModelAndView());
		assertEquals("/adminPage/login/spa.html", page.view());
		assertFalse(page.model().containsKey("adminCount"));
		assertNotNull(ctx.setCookie(AdminCsrfGuard.COOKIE));
	}

	@Test
	void noServerDefaultReturnsShell() {
		FakeContext ctx = request(LOGIN + "/noServer").session("isLogin", true).param("legacy", "1");
		assertEquals("/adminPage/login/noServerSpa.html", controller.noServer(new ModelAndView()).view());
		assertNull(ctx.redirectUrl());
	}

	@Test
	void noServerWithoutSessionRedirectsToLogin() {
		for (boolean legacy : new boolean[] { false, true }) {
			FakeContext ctx = request(LOGIN + "/noServer");
			if (legacy) {
				ctx.param("legacy", "1");
			}
			assertNull(controller.noServer(new ModelAndView()), "legacy=" + legacy);
			assertEquals(LOGIN, ctx.redirectUrl(), "legacy=" + legacy);
		}
	}
}
