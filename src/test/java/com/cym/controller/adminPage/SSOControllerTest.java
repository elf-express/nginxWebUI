package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

class SSOControllerTest {
	private final SSOController controller = new SSOController();

	@BeforeEach
	void setUp() {
		controller.settingService = new SettingService();
		ReflectUtil.setFieldValue(controller.settingService, "sqlHelper", new InMemorySqlHelper());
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
	void saveKeepsSecretWhenBlank() {
		controller.settingService.set("sso_clientSecret", "s3cr3t");
		for (String secret : new String[] { "", null }) {
			controller.save("code", "token", "user", "$.name", "id", secret, "callback");
			assertEquals("s3cr3t", controller.settingService.get("sso_clientSecret"));
			assertEquals("token", controller.settingService.get("sso_tokenUrl"));
		}
	}

	@Test
	void saveUpdatesSecretWhenGiven() {
		controller.settingService.set("sso_clientSecret", "s3cr3t");
		controller.save("code", "token", "user", "$.name", "id", "changed", "callback");
		assertEquals("changed", controller.settingService.get("sso_clientSecret"));
	}
}
