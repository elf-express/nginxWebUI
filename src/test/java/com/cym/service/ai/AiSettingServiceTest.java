package com.cym.service.ai;

import static org.junit.jupiter.api.Assertions.*;

import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

class AiSettingServiceTest {
	private AiSettingService service;

	@BeforeEach
	void setUp() {
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		service = new AiSettingService();
		ReflectUtil.setFieldValue(service, "settingService", settings);
	}

	@Test
	void unsetByDefault() {
		AiSettings s = service.load();
		assertFalse(s.configured());
		assertEquals(120, s.timeoutSeconds());
		assertEquals("", s.apiKey());
	}

	@Test
	void savesTrimmedValuesWithoutTrailingSlash() {
		assertNull(service.save(" http://ollama_svc:11434/v1/ ", " qwen2.5-coder:7b ", "sk-1", "30", false));
		AiSettings s = service.load();
		assertTrue(s.configured());
		assertEquals("http://ollama_svc:11434/v1", s.baseUrl());
		assertEquals("qwen2.5-coder:7b", s.model());
		assertEquals("sk-1", s.apiKey());
		assertEquals(30, s.timeoutSeconds());
	}

	@Test
	void publicViewNeverContainsTheKey() {
		assertNull(service.save("http://ai.local/v1", "m", "sk-secret-value", "", false));
		Map<String, Object> view = service.publicView();
		assertEquals(Boolean.TRUE, view.get("hasApiKey"));
		assertEquals(Boolean.TRUE, view.get("configured"));
		assertEquals(120, view.get("timeoutSeconds"));
		assertFalse(view.containsKey("apiKey"));
		assertFalse(view.toString().contains("sk-secret-value"));
	}

	@Test
	void blankKeyKeepsExistingAndClearRemovesIt() {
		service.save("http://ai.local/v1", "m", "sk-1", "", false);
		service.save("http://ai.local/v1", "m2", "", "", false);
		assertEquals("sk-1", service.load().apiKey());
		assertEquals("m2", service.load().model());
		service.save("http://ai.local/v1", "m2", "", "", true);
		assertEquals("", service.load().apiKey());
		assertEquals(Boolean.FALSE, service.publicView().get("hasApiKey"));
	}

	@Test
	void rejectsInvalidInputWithoutSaving() {
		assertEquals("aiStr.invalidUrl", service.save("ftp://ai.local", "m", "", "", false));
		assertEquals("aiStr.invalidUrl", service.save("not a url", "m", "", "", false));
		assertEquals("aiStr.invalidPair", service.save("http://ai.local/v1", "", "", "", false));
		assertEquals("aiStr.invalidPair", service.save("", "m", "", "", false));
		assertEquals("aiStr.invalidTimeout", service.save("http://ai.local/v1", "m", "", "9", false));
		assertEquals("aiStr.invalidTimeout", service.save("http://ai.local/v1", "m", "", "601", false));
		assertEquals("aiStr.invalidTimeout", service.save("http://ai.local/v1", "m", "", "abc", false));
		assertFalse(service.load().configured());
	}

	@Test
	void bothBlankDisables() {
		service.save("http://ai.local/v1", "m", "k", "", false);
		assertNull(service.save("", "", "", "", false));
		assertFalse(service.load().configured());
	}
}
