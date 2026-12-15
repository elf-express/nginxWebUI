package com.cym.service.ai;

import static org.junit.jupiter.api.Assertions.*;

import java.io.InputStream;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.Properties;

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
		assertNull(service.save(" http://ollama:11434/v1/ ", " qwen2.5-coder:7b ", "sk-1", "30", false));
		AiSettings s = service.load();
		assertTrue(s.configured());
		assertEquals("http://ollama:11434/v1", s.baseUrl());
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

	@Test
	void saveRejectsUserinfoAndFragment() {
		for (String url : List.of("http://u:p@10.0.0.5/v1", "http://10.0.0.5/v1#x")) {
			assertRejected("aiStr.invalidUrl", url);
		}
	}

	@Test
	void saveRejectsUnderscoreHost() {
		assertRejected("aiStr.invalidUrl", "http://ollama_svc:11434/v1");
	}

	@Test
	void saveRejectsBlockedAddress() {
		for (String host : List.of("169.254.169.254", "100.100.100.200")) {
			assertRejected("aiStr.blockedUrl", "http://" + host + "/v1");
		}
	}

	private void assertRejected(String key, String url) {
		AiSettings before = service.load();
		assertEquals(key, service.save(url, "changed", "test-key", "42", false));
		assertEquals(before, service.load());
	}

	@Test
	void saveAllowsUnresolvableAndLoopback() {
		for (String host : List.of("e573-no-such-host.invalid", "127.0.0.1")) {
			String url = "http://" + host + ":11434/v1";
			assertNull(service.save(url, "m", "", "", false));
			assertEquals(url, service.load().baseUrl());
		}
	}

	@Test
	void saveTrailingSlashesAndQuery() {
		String url = "http://127.0.0.1:11434/v1";
		assertNull(service.save(url + "///", "m", "", "", false));
		assertEquals(url, service.load().baseUrl());
		assertNull(service.save(url + "?x=1", "m", "", "", false));
		assertEquals(url + "?x=1", service.load().baseUrl());
	}

	@Test
	void invalidUrlTextMentionsUserinfoAndHash() throws IOException {
		for (String suffix : List.of("", "_zh_TW", "_en_US")) {
			Properties m = new Properties();
			try (InputStream in = getClass().getResourceAsStream("/messages" + suffix + ".properties")) {
				assertNotNull(in);
				m.load(in);
			}
			String invalid = m.getProperty("aiStr.invalidUrl");
			assertTrue(invalid.contains("#"));
			String blocked = m.getProperty("aiStr.blockedUrl");
			assertNotNull(blocked);
			for (String category : List.of("link-local", "0.0.0.0", "::", "multicast", "metadata")) {
				assertTrue(blocked.contains(category), suffix + ": " + category);
			}
			String dnsFailure = switch (suffix) {
			case "_en_US" -> "could not be resolved before sending";
			case "_zh_TW" -> "送出前無法解析";
			default -> "发送前无法解析";
			};
			assertTrue(blocked.contains(dnsFailure), suffix);
			if (suffix.equals("_en_US")) {
				assertTrue(invalid.toLowerCase(java.util.Locale.ROOT).contains("user"));
				assertFalse(blocked.codePoints().anyMatch(c -> Character.UnicodeScript.of(c) == Character.UnicodeScript.HAN));
			} else {
				assertTrue(invalid.contains("帳號") || invalid.contains("账号"));
			}
		}
	}
}
