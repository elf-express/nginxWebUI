package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.ModelAndView;
import com.cym.service.ServerService;
import com.cym.service.UpstreamService;
import com.cym.sqlhelper.bean.Page;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import cn.hutool.core.util.ReflectUtil;

class ServerControllerIndexTest {
	private final FakeContext ctx = new FakeContext("/adminPage/server").session("limit", "10");
	private final ServerController controller = new ServerController();

	@BeforeEach
	void setUp() {
		ContextHolder.currentSet(ctx);
		InMemorySqlHelper sql = new InMemorySqlHelper();
		controller.serverService = new ServerService();
		controller.upstreamService = new UpstreamService();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller.serverService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller.upstreamService, "sqlHelper", sql);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private String view(String legacy) {
		return controller.index(new ModelAndView(), new Page<>(), "", legacy).view();
	}

	@Test void spaParamHasNoEffect() {
		ctx.param("spa", "1");
		assertEquals("/adminPage/server/spa.html", view(null));
		ctx.param("spa", "0");
		assertEquals("/adminPage/server/spa.html", view(null));
	}

	@Test void legacyOneReturnsLegacy() {
		ctx.param("spa", "1");
		assertEquals("/adminPage/server/index.html", view("1"));
	}

	@Test void defaultReturnsShell() {
		controller.serverService = null;
		assertEquals("/adminPage/server/spa.html", view(null));
	}

	@Test void legacyFormPostReturnsLegacy() {
		ctx.method("POST").param("curr", "2").param("limit", "10").param("_csrf", "token");
		assertEquals("/adminPage/server/index.html", view(null));
	}

	@Test void postWithoutCsrfReturnsShell() {
		ctx.method("POST").param("curr", "2").param("limit", "10");
		assertEquals("/adminPage/server/spa.html", view(null));
	}

	@Test void getWithPagingParamsReturnsShell() {
		ctx.method("GET").param("curr", "2").param("limit", "10").param("_csrf", "token");
		assertEquals("/adminPage/server/spa.html", view(null));
	}
}
