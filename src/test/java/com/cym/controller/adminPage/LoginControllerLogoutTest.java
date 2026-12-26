package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** E-625：登出清掉記住我與整個 session；noServer、getLocalType 沒登入時不給內容。 */
class LoginControllerLogoutTest {
	private InMemorySqlHelper sqlHelper;
	private LoginController controller;

	@BeforeEach
	void setUp() {
		sqlHelper = new InMemorySqlHelper();
		controller = new LoginController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sqlHelper);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private static FakeContext request(String action) {
		FakeContext ctx = new FakeContext("/adminPage/login/" + action);
		ContextHolder.currentSet(ctx);
		return ctx;
	}

	@Test
	void logoutClearsAutoKeyAndSession() {
		Admin stored = new Admin();
		stored.setName("root");
		stored.setAutoKey("K");
		stored.setAutoKeyTime(1L);
		sqlHelper.insertOrUpdate(stored);
		Admin sessionAdmin = new Admin();
		sessionAdmin.setId(stored.getId());

		FakeContext ctx = request("loginOut").method("POST").session("isLogin", true).session("admin", sessionAdmin)
				.session("csrfToken", "tok-1").session("localType", "remote");
		controller.loginOut(ctx);

		Admin after = sqlHelper.findById(stored.getId(), Admin.class);
		assertNull(after.getAutoKey());
		assertNull(after.getAutoKeyTime());
		assertEquals("root", after.getName());
		for (String key : List.of("isLogin", "admin", "csrfToken", "localType")) {
			assertNull(ctx.session(key), key);
		}
		assertEquals("/adminPage/login", ctx.redirectUrl());
	}

	@Test
	void logoutWithoutSessionRedirects() {
		FakeContext ctx = request("loginOut").method("POST");
		controller.loginOut(ctx);
		assertEquals("/adminPage/login", ctx.redirectUrl());
	}

	/** 登入後帳號被刪除：DB 找不到那筆也要能登出 */
	@Test
	void logoutOfDeletedAccountStillClearsSession() {
		Admin gone = new Admin();
		gone.setId("gone");
		FakeContext ctx = request("loginOut").method("POST").session("isLogin", true).session("admin", gone);
		controller.loginOut(ctx);
		assertNull(ctx.session("isLogin"));
		assertNull(ctx.session("admin"));
		assertEquals("/adminPage/login", ctx.redirectUrl());
	}

	@Test
	void noServerRequiresLogin() {
		FakeContext anonymous = request("noServer");
		assertNull(controller.noServer(new ModelAndView(), null));
		assertEquals("/adminPage/login", anonymous.redirectUrl());

		FakeContext loggedIn = request("noServer").session("isLogin", true);
		assertEquals("/adminPage/login/noServer.html", controller.noServer(new ModelAndView(), "1").view());
		assertNull(loggedIn.redirectUrl());
	}

	@Test
	void localTypeRequiresLogin() {
		request("getLocalType");
		JsonResult<?> anonymous = controller.getLocalType();
		assertFalse(anonymous.isSuccess());
		assertNull(anonymous.getObj());

		Remote remote = new Remote();
		remote.setDescr("node-a");
		request("getLocalType").session("localType", "remote").session("remote", remote);
		JsonResult<?> leftover = controller.getLocalType();
		assertFalse(leftover.isSuccess());
		assertFalse(JSONUtil.toJsonStr(leftover).contains("node-a"));
	}
}
