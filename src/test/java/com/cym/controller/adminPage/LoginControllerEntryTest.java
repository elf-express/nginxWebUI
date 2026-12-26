package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.util.Arrays;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.config.AdminCsrfGuard;
import com.cym.model.Admin;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** E-625：登入頁與 noServer 預設回 Vue 殼，只有 legacy=1 回舊頁。 */
class LoginControllerEntryTest {
	private static final String LOGIN = "/adminPage/login";

	private LoginController controller;

	@BeforeEach
	void setUp() {
		InMemorySqlHelper sqlHelper = new InMemorySqlHelper();
		sqlHelper.insertOrUpdate(new Admin());
		controller = new LoginController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sqlHelper);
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
		// 沒有 sqlHelper 也要能回殼：預設分支不可以查管理員筆數
		ReflectUtil.setFieldValue(controller, "sqlHelper", null);
		for (String legacy : Arrays.asList(null, "", "0")) {
			FakeContext ctx = request(LOGIN);
			ModelAndView page = controller.admin(new ModelAndView(), legacy);
			assertEquals("/adminPage/login/spa.html", page.view(), legacy);
			assertFalse(page.model().containsKey("adminCount"), legacy);
			assertNotNull(ctx.setCookie(AdminCsrfGuard.COOKIE), legacy);
		}
	}

	@Test
	void adminLegacyOneReturnsLegacy() {
		FakeContext ctx = request(LOGIN);
		ModelAndView page = controller.admin(new ModelAndView(), "1");
		assertEquals("/adminPage/login/index.html", page.view());
		assertEquals(1L, page.model().get("adminCount"));
		assertNotNull(ctx.setCookie(AdminCsrfGuard.COOKIE));
	}

	@Test
	void noServerDefaultReturnsShell() {
		for (String legacy : Arrays.asList(null, "", "0")) {
			FakeContext ctx = request(LOGIN + "/noServer").session("isLogin", true);
			assertEquals("/adminPage/login/noServerSpa.html", controller.noServer(new ModelAndView(), legacy).view(), legacy);
			assertNull(ctx.redirectUrl(), legacy);
		}
	}

	@Test
	void noServerLegacyOneReturnsLegacy() {
		FakeContext ctx = request(LOGIN + "/noServer").session("isLogin", true);
		assertEquals("/adminPage/login/noServer.html", controller.noServer(new ModelAndView(), "1").view());
		assertNull(ctx.redirectUrl());
	}

	@Test
	void noServerWithoutSessionRedirectsToLogin() {
		for (String legacy : Arrays.asList(null, "1")) {
			FakeContext ctx = request(LOGIN + "/noServer");
			assertNull(controller.noServer(new ModelAndView(), legacy), legacy);
			assertEquals(LOGIN, ctx.redirectUrl(), legacy);
		}
	}
}
