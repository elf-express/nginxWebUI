package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.config.HomeConfig;

import cn.hutool.core.util.ReflectUtil;

class ConfControllerPageDataTest {
	private static class Settings extends ConfControllerPathGuardTest.Settings {
		int writes;

		@Override public void set(String key, String value) {
			writes++;
			super.set(key, value);
		}
	}

	private final Settings settings = new Settings();
	private final ConfController controller = new ConfController();

	@BeforeEach
	void setUp() {
		controller.settingService = settings;
		HomeConfig home = new HomeConfig();
		home.home = "/h/";
		ReflectUtil.setFieldValue(controller, "homeConfig", home);
	}

	@SuppressWarnings("unchecked")
	private Map<String, Object> data() {
		return (Map<String, Object>) controller.pageData().getObj();
	}

	@Test
	void exactlyFiveKeys() {
		assertEquals(List.of("nginxPath", "nginxExe", "nginxDir", "decompose", "tmp"), List.copyOf(data().keySet()));
	}

	@Test
	void decomposeOnlyExactTrue() {
		for (String value : new String[]{null, "", "TRUE", "false", "1", "true"}) {
			settings.values.put("decompose", value);
			assertEquals("true".equals(value), data().get("decompose"), value);
		}
	}

	@Test
	void doesNotWriteSettings() {
		for (String key : List.of("nginxPath", "nginxExe", "nginxDir")) {
			settings.values.put(key, "/tmp/conf};/nginx.conf");
			assertEquals("/tmp/conf  }/nginx.conf", data().get(key));
			assertEquals("/tmp/conf};/nginx.conf", settings.get(key));
		}
		assertEquals(0, settings.writes);
	}

	@Test
	void nullSettingsBecomeEmptyStrings() {
		var result = data();
		for (String key : List.of("nginxPath", "nginxExe", "nginxDir")) {
			assertEquals("", result.get(key));
		}
	}

	@Test
	void tmpUnderHome() {
		assertEquals("/h/temp/nginx.conf", data().get("tmp"));
	}
}
