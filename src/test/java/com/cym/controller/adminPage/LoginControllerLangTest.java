package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.HashMap;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.ViewConfig;
import com.cym.model.Admin;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import cn.hutool.core.util.ReflectUtil;

class LoginControllerLangTest {
	private final LoginController controller = new LoginController();
	private final Map<String, String> settings = new HashMap<>();

	@BeforeEach
	void setUp() {
		ViewConfig.lang = null;
		InMemorySqlHelper sql = new InMemorySqlHelper();
		sql.insertOrUpdate(new Admin());
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "settingService", new SettingService() {
			@Override
			public void set(String key, String value) {
				settings.put(key, value);
			}
		});
		FakeContext ctx = new FakeContext("/adminPage/login/changeLang");
		ctx.sessionSet("isLogin", true);
		ContextHolder.currentSet(ctx);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		ViewConfig.lang = null;
	}

	@Test
	void changeLangRejectsUnknown() {
		for (String lang : new String[]{"xx", "en_us", "../x"}) {
			assertTrue(controller.changeLang(lang).isSuccess());
			assertFalse(settings.containsKey("lang"));
			assertNull(ViewConfig.lang);
		}
	}

	@Test
	void changeLangAcceptsKnown() {
		for (String lang : new String[]{"en_US", "zh", "zh_TW", ""}) {
			assertTrue(controller.changeLang(lang).isSuccess());
			String expected = "zh".equals(lang) ? "" : lang;
			assertEquals(expected, settings.get("lang"));
			assertEquals(expected, ViewConfig.lang);
		}
	}

	@Test
	void changeLangNullIsIgnored() {
		assertTrue(controller.changeLang(null).isSuccess());
		assertFalse(settings.containsKey("lang"));
		assertNull(ViewConfig.lang);
	}
}
