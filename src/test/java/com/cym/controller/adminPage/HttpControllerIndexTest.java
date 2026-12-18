package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.model.Http;
import com.cym.service.HttpService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import cn.hutool.core.util.ReflectUtil;

class HttpControllerIndexTest {
	private final HttpController controller = new HttpController() {
		@Override boolean linux() { return false; }
	};

	@Test
	void defaultReturnsShell() {
		for (String legacy : new String[] { null, "", "0" }) {
			assertEquals("/adminPage/http/spa.html", controller.index(new ModelAndView(), legacy).view());
		}
	}

	@Test
	void legacyOneReturnsLegacy() {
		var sql = new InMemorySqlHelper();
		sql.insert(new Http("gzip", "on", 1L, "gzip"));
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		controller.m = TestMessages.load();
		ReflectUtil.setFieldValue(controller.m, "settingService", settings);
		controller.httpService = new HttpService();
		ReflectUtil.setFieldValue(controller.httpService, "sqlHelper", sql);
		var result = controller.index(new ModelAndView(), "1");
		assertEquals("/adminPage/http/index.html", result.view());
		assertFalse(((List<?>) result.model().get("groupList")).isEmpty());
	}

	@Test
	void shellBranchDoesNotQuery() {
		var service = new HttpService() {
			int calls;
			@Override public List<Http> findAll() { calls++; return List.of(); }
		};
		controller.httpService = service;
		controller.index(new ModelAndView(), null);
		assertEquals(0, service.calls);
	}
}
