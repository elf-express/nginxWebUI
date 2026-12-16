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
	private final ServerController controller = new ServerController();

	@BeforeEach
	void setUp() {
		ContextHolder.currentSet(new FakeContext("/adminPage/server").session("limit", "10"));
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

	private String view(String legacy, String spa) {
		return controller.index(new ModelAndView(), new Page<>(), "", legacy, spa).view();
	}

	@Test void spaOneReturnsShell() {
		controller.serverService = null;
		assertEquals("/adminPage/server/spa.html", view(null, "1"));
	}

	@Test void legacyWinsOverSpa() {
		assertEquals("/adminPage/server/index.html", view("1", "1"));
	}

	@Test void defaultIsLegacy() {
		assertEquals("/adminPage/server/index.html", view(null, null));
	}
}
