package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.VersionConfig;
import com.cym.model.Admin;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** E-625：登入頁的公開資料，未登入可讀，只有四個鍵、不帶版號。 */
class LoginControllerPageDataTest {
	private static final List<String> PREFIXES = List.of("loginStr.", "commonStr.", "spaStr.", "shellStr.");

	private InMemorySqlHelper sqlHelper;
	private SettingService settingService;
	private MessageUtils m;
	private LoginController controller;
	private FakeContext ctx;

	@BeforeEach
	void setUp() {
		sqlHelper = new InMemorySqlHelper();
		settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		VersionConfig versionConfig = new VersionConfig();
		versionConfig.currentVersion = "9.8.7-test";

		controller = new LoginController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(controller, "settingService", settingService);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "versionConfig", versionConfig);

		ctx = new FakeContext("/adminPage/login/pageData");
		ContextHolder.currentSet(ctx);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private Map<?, ?> pageData() {
		JsonResult<?> result = controller.pageData();
		assertTrue(result.isSuccess());
		return (Map<?, ?>) result.getObj();
	}

	@Test
	void pageDataHasFourKeys() {
		assertEquals(Set.of("initialized", "lang", "ssoConfigured", "messages"), pageData().keySet());
	}

	@Test
	void messagesUseFourPrefixes() {
		Map<?, ?> messages = (Map<?, ?>) pageData().get("messages");
		for (Object key : messages.keySet()) {
			assertTrue(PREFIXES.stream().anyMatch(key.toString()::startsWith), key.toString());
		}
		assertTrue(messages.containsKey("loginStr.title1"));
		assertTrue(messages.containsKey("commonStr.submit"));
	}

	@Test
	void messagesFollowLang() {
		assertEquals("zh", pageData().get("lang"));
		Map<String, String> submit = Map.of(
				"en_US", m.getPropertiesEN().getProperty("commonStr.submit"),
				"zh_TW", m.getPropertiesTW().getProperty("commonStr.submit"),
				"xx", m.getProperties().getProperty("commonStr.submit"));
		submit.forEach((lang, text) -> {
			settingService.set("lang", lang);
			Map<?, ?> data = pageData();
			assertEquals("xx".equals(lang) ? "zh" : lang, data.get("lang"));
			assertEquals(text, ((Map<?, ?>) data.get("messages")).get("commonStr.submit"), lang);
		});
	}

	@Test
	void noVersionInPageData() {
		assertFalse(JSONUtil.toJsonStr(controller.pageData()).contains("9.8.7-test"));
	}

	@Test
	void ssoConfiguredFollowsSettings() {
		assertEquals(false, pageData().get("ssoConfigured"));
		for (String key : List.of("codeUrl", "tokenUrl", "userinfoUrl", "jsonpath", "clientID", "callbackUrl")) {
			assertEquals(false, pageData().get("ssoConfigured"), "還缺 " + key);
			settingService.set("sso_" + key, "x");
		}
		assertEquals(true, pageData().get("ssoConfigured"));
		settingService.set("sso_needsResave", "1");
		assertEquals(false, pageData().get("ssoConfigured"));
	}

	@Test
	void initializedFollowsAdminCount() {
		assertEquals(false, pageData().get("initialized"));
		sqlHelper.insertOrUpdate(new Admin());
		assertEquals(true, pageData().get("initialized"));
	}

	@Test
	void pageDataIssuesCsrfCookie() {
		pageData();
		String token = ctx.session("csrfToken", String.class);
		assertNotNull(token);
		assertEquals(token, ctx.setCookie("NWUI_CSRF").value);
	}
}
