package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.SettingService;
import com.cym.service.ai.AiException;
import com.cym.service.ai.AiSettingService;
import com.cym.service.ai.AiSettings;
import com.cym.service.ai.OpenAiCompatClient;
import com.cym.service.ai.OpenAiCompatClient.ChatMessage;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

class AdminControllerAiTest {
	AdminController controller;
	MessageUtils m;

	@BeforeEach
	void setUp() {
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		AiSettingService ai = new AiSettingService();
		ReflectUtil.setFieldValue(ai, "settingService", settings);
		controller = new AdminController();
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "aiSettingService", ai);
	}

	@Test
	void getAiSettingHidesTheKey() {
		assertTrue(controller.updateAiSetting("http://ai.local/v1", "m", "sk-hidden", "60", false).isSuccess());
		JsonResult r = controller.getAiSetting();
		Map<?, ?> obj = (Map<?, ?>) r.getObj();
		assertEquals(Boolean.TRUE, obj.get("hasApiKey"));
		assertFalse(obj.toString().contains("sk-hidden"));
	}

	@Test
	void updateAiSettingReturnsTranslatedError() {
		JsonResult r = controller.updateAiSetting("http://ai.local/v1", "m", "", "5", false);
		assertFalse(r.isSuccess());
		assertEquals(m.get("aiStr.invalidTimeout"), r.getMsg());
	}

	private void useClient(OpenAiCompatClient client) {
		ReflectUtil.setFieldValue(controller, "aiClient", client);
	}

	@Test
	void testAiReturnsTheReply() {
		controller.updateAiSetting("http://ai.local/v1", "m", "sk-hidden", "", false);
		useClient(new OpenAiCompatClient() {
			@Override
			public String chat(AiSettings s, List<ChatMessage> messages, Integer maxTokens) {
				return "OK";
			}
		});
		JsonResult r = controller.testAi();
		assertTrue(r.isSuccess());
		assertEquals("OK", r.getObj());
	}

	@Test
	void testAiReportsTranslatedErrorWithoutKey() {
		controller.updateAiSetting("http://ai.local/v1", "m", "sk-hidden", "", false);
		useClient(new OpenAiCompatClient() {
			@Override
			public String chat(AiSettings s, List<ChatMessage> messages, Integer maxTokens) throws AiException {
				throw new AiException(AiException.Code.HTTP_STATUS, 401, "");
			}
		});
		JsonResult r = controller.testAi();
		assertFalse(r.isSuccess());
		assertEquals(m.get("aiStr.errHttp").replace("{0}", "401"), r.getMsg());
		assertFalse(r.getMsg().contains("sk-hidden"));
	}
}
