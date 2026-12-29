package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

class SSOControllerTest {
	private final SSOController controller = new SSOController();

	private final MessageUtils messages = TestMessages.load();
	private static final String AUTH = "http://127.0.0.1/auth";
	private static final String TOKEN = "http://127.0.0.1/token";
	private static final String USER = "http://127.0.0.1/user";
	private static final String CALLBACK = "http://127.0.0.1/adminPage/sso/code";

	@BeforeEach
	void setUp() {
		controller.settingService = new SettingService();
		ReflectUtil.setFieldValue(controller.settingService, "sqlHelper", new InMemorySqlHelper());
		messages.setSettingService(controller.settingService);
		ReflectUtil.setFieldValue(controller, "m", messages);
	}

	@Test
	void pageDataHidesClientSecret() {
		assertFalse(JSONUtil.parseObj(controller.pageData().getObj()).getBool("clientSecretSet"));
		controller.settingService.set("sso_clientSecret", "s3cr3t");
		var result = controller.pageData();
		JSONObject obj = JSONUtil.parseObj(result.getObj());
		assertFalse(obj.containsKey("clientSecret"));
		assertFalse(JSONUtil.toJsonStr(result).contains("s3cr3t"));
		assertTrue(obj.getBool("clientSecretSet"));
	}

	@Test
	void pageDataReturnsSavedCallback() {
		assertEquals("", JSONUtil.parseObj(controller.pageData().getObj()).getStr("callbackUrl"));
		assertTrue(controller.save(AUTH, TOKEN, USER, "$.name", "id", "", CALLBACK).isSuccess());
		assertEquals(CALLBACK, JSONUtil.parseObj(controller.pageData().getObj()).getStr("callbackUrl"));
		String padded = " " + CALLBACK + " ";
		controller.settingService.set("sso_callbackUrl", padded);
		JSONObject obj = JSONUtil.parseObj(controller.pageData().getObj());
		assertEquals(padded, obj.getStr("callbackUrl"));
		assertFalse(obj.containsKey("clientSecret"));
	}

	@Test
	void saveKeepsSecretWhenBlank() {
		controller.settingService.set("sso_clientSecret", "s3cr3t");
		for (String secret : new String[] { "", null }) {
			assertTrue(controller.save(AUTH, TOKEN, USER, "$.name", "id", secret, CALLBACK).isSuccess());
			assertEquals("s3cr3t", controller.settingService.get("sso_clientSecret"));
			assertEquals(TOKEN, controller.settingService.get("sso_tokenUrl"));
		}
	}

	@Test
	void saveUpdatesSecretWhenGiven() {
		controller.settingService.set("sso_clientSecret", "s3cr3t");
		controller.save(AUTH, TOKEN, USER, "$.name", "id", "changed", CALLBACK);
		assertEquals("changed", controller.settingService.get("sso_clientSecret"));
	}

	@Test
	void saveRejectsBlockedTokenUrl() {
		controller.save(AUTH, TOKEN, USER, "$.name", "id", "secret", CALLBACK);
		var result = controller.save(AUTH + "2", "http://0.0.0.0/t", USER + "2", "$.other", "new", "changed", CALLBACK + "2");
		assertFalse(result.isSuccess());
		assertEquals(messages.get("ssoStr.urlInvalid").replace("{0}", messages.get("ssoStr.tokenAddr")), result.getMsg());
		String[] keys = {"codeUrl", "tokenUrl", "userinfoUrl", "jsonpath", "clientID", "clientSecret", "callbackUrl"};
		String[] expected = {AUTH, TOKEN, USER, "$.name", "id", "secret", CALLBACK};
		for (int i = 0; i < keys.length; i++) {
			assertEquals(expected[i], controller.settingService.get("sso_" + keys[i]));
		}
	}

	@Test
	void saveRejectsJavascriptCodeUrl() {
		var result = controller.save("javascript:alert(1)", TOKEN, USER, "", "", "", CALLBACK);
		assertFalse(result.isSuccess());
		assertTrue(result.getMsg().contains(messages.get("ssoStr.codeAddr")));
		assertNull(controller.settingService.get("sso_codeUrl"));
	}

	@Test
	void saveRejectsUserinfoWithCredentials() {
		var result = controller.save(AUTH, TOKEN, "http://u:p@127.0.0.1/u", "", "", "", CALLBACK);
		assertFalse(result.isSuccess());
		assertTrue(result.getMsg().contains(messages.get("ssoStr.userinfoAddr")));
	}

	@Test
	void saveRejectsInvalidCallback() {
		var result = controller.save(AUTH, TOKEN, USER, "", "", "", "invalid");
		assertFalse(result.isSuccess());
		assertTrue(result.getMsg().contains(messages.get("ssoStr.callbackAddr")));
		assertNull(controller.settingService.get("sso_codeUrl"));
	}

	@Test
	void saveRejectsBlankCallback() {
		controller.save(AUTH, TOKEN, USER, "$.name", "id", "secret", CALLBACK);
		controller.settingService.set("sso_needsResave", "1");
		String required = messages.get("ssoStr.callbackRequired");
		String tokenInvalid = messages.get("ssoStr.urlInvalid").replace("{0}", messages.get("ssoStr.tokenAddr"));
		String[][] cases = {
				{TOKEN + "2", "", required},
				{TOKEN + "2", "   ", required},
				{TOKEN + "2", null, required},
				{"http://0.0.0.0/t", "", tokenInvalid}};
		String[] keys = {"codeUrl", "tokenUrl", "userinfoUrl", "jsonpath", "clientID", "clientSecret", "callbackUrl"};
		String[] expected = {AUTH, TOKEN, USER, "$.name", "id", "secret", CALLBACK};
		for (String[] c : cases) {
			String label = c[0] + " [" + c[1] + "]";
			var result = controller.save(AUTH + "2", c[0], USER + "2", "$.other", "new", "changed", c[1]);
			assertFalse(result.isSuccess(), label);
			assertEquals(c[2], result.getMsg(), label);
			for (int i = 0; i < keys.length; i++) {
				assertEquals(expected[i], controller.settingService.get("sso_" + keys[i]), label + " " + keys[i]);
			}
			assertEquals("1", controller.settingService.get("sso_needsResave"), label);
		}
	}

	@Test
	void saveAllowsPrivateAndLoopback() {
		assertTrue(controller.save("http://10.0.0.5/auth", TOKEN, USER, "", "", "",
				"http://10.0.0.6/adminPage/sso/code").isSuccess());
	}

	@Test
	void saveAllowsUnresolvableServerUrls() {
		assertTrue(controller.save(AUTH, "http://e573-idp.invalid/token", USER, "", "", "", CALLBACK).isSuccess());
	}

	@Test
	void saveAllowsBlankFieldsExceptCallback() {
		assertTrue(controller.save(AUTH, TOKEN, USER, "$.name", "id", "existing", CALLBACK).isSuccess());
		assertTrue(SSOController.configured(controller.settingService));
		assertTrue(controller.save("", "", "", "", "", "", CALLBACK + "2").isSuccess());
		for (String key : new String[] {"codeUrl", "tokenUrl", "userinfoUrl", "jsonpath", "clientID"}) {
			assertEquals("", controller.settingService.get("sso_" + key), key);
		}
		assertEquals(CALLBACK + "2", controller.settingService.get("sso_callbackUrl"));
		assertEquals("existing", controller.settingService.get("sso_clientSecret"));
		assertFalse(SSOController.configured(controller.settingService));
	}

	@Test
	void pageDataReportsNeedsResave() {
		assertEquals(Boolean.FALSE, JSONUtil.parseObj(controller.pageData().getObj()).getBool("needsResave"));
		controller.settingService.set("sso_needsResave", "1");
		assertEquals(Boolean.TRUE, JSONUtil.parseObj(controller.pageData().getObj()).getBool("needsResave"));
	}

	@Test
	void saveClearsNeedsResave() {
		controller.settingService.set("sso_needsResave", "1");
		assertFalse(controller.save(AUTH, "invalid", USER, "$.name", "id", "", CALLBACK).isSuccess());
		assertEquals("1", controller.settingService.get("sso_needsResave"));
		assertTrue(controller.save(AUTH, TOKEN, USER, "$.name", "id", "", CALLBACK).isSuccess());
		assertEquals("", controller.settingService.get("sso_needsResave"));
		assertEquals(Boolean.FALSE, JSONUtil.parseObj(controller.pageData().getObj()).getBool("needsResave"));
	}

	@Test
	void localizedRecoveryInstructionsIdentifyFieldsAndLoginPage() throws Exception {
		for (var locale : java.util.Map.of("", "登录页", "_en_US", "sign-in page", "_zh_TW", "登入頁").entrySet()) {
			var properties = new java.util.Properties();
			try (var input = getClass().getResourceAsStream("/messages" + locale.getKey() + ".properties")) {
				properties.load(input);
			}
			String warning = properties.getProperty("ssoStr.needsResave");
			for (String field : new String[]{"token", "userinfo", "JSONPath"}) {
				assertTrue(warning.contains(field), locale.getKey() + " " + field);
			}
			assertTrue(properties.getProperty("ssoStr.stateInvalid").contains(locale.getValue()));
		}
	}

	@Test
	void b2I18nKeysPresent() throws Exception {
		for (String suffix : new String[] {"", "_en_US", "_zh_TW"}) {
			var properties = new java.util.Properties();
			try (var input = getClass().getResourceAsStream("/messages" + suffix + ".properties")) {
				properties.load(input);
			}
			for (String key : new String[] {"urlInvalid", "notConfigured", "stateInvalid", "loginFailed", "needsResave", "callbackRequired"}) {
				String value = properties.getProperty("ssoStr." + key);
				assertNotNull(value, suffix + " " + key);
				if ("_en_US".equals(suffix)) {
					assertFalse(value.codePoints().anyMatch(c -> Character.UnicodeScript.of(c) == Character.UnicodeScript.HAN));
				}
			}
			assertTrue(properties.getProperty("ssoStr.urlInvalid").contains("{0}"));
		}
	}
}
