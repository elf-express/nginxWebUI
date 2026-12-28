package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.testsupport.TemplateRenderer;

/** 外框、登入與監控頁使用中的模板：網址來源、版本參數與入口名稱都照字面輸出。 */
class AdminTemplateEscapeTest {
	private static Map<String, Object> model() {
		Map<String, Object> model = TemplateRenderer.model("zh");
		model.put("ctx", "//a'\"<b>");
		return model;
	}

	private static void assertLacks(String html, String raw) {
		int at = html.indexOf(raw);
		assertTrue(at < 0, () -> "未跳脫：" + html.substring(Math.max(0, at - 80), Math.min(html.length(), at + 80)));
	}

	@ParameterizedTest
	@ValueSource(strings = { "common", "shell", "spa_mount", "login/spa", "login/noServerSpa" })
	void servedTemplatesEscapeCtx(String name) {
		Map<String, Object> model = model();
		model.put("spaEntry", "basic");
		String html = TemplateRenderer.render("adminPage/" + name + ".html", model);
		// shell.html 只用同源相對路徑，其餘模板要有輸出 ctx
		assertEquals(!"shell".equals(name), html.contains("//a"), "ctx 輸出");
		assertLacks(html, "'\"<b>");
	}

	@Test
	void monitorSpaShellEscapesCtx() {
		// E-739：新殼含 head 的 monitor.css <link>
		String html = TemplateRenderer.render("adminPage/monitor/spa.html", model());
		assertTrue(html.contains("/js/spa/monitor.css"), "monitor.css");
		assertTrue(html.contains("/js/spa/monitor.js"), "monitor 入口");
		assertLacks(html, "'\"<b>");
	}

	@Test
	void monitorSpaShellEscapesJsrandom() {
		Map<String, Object> model = model();
		model.put("ctx", "");
		model.put("jsrandom", "1\"x");
		String html = TemplateRenderer.render("adminPage/monitor/spa.html", model);
		assertTrue(html.contains("monitor.css?v=1&quot;x"), "jsrandom 已跳脫");
		assertLacks(html, "monitor.css?v=1\"x");
	}

	@Test
	void spaMountEscapesEntry() {
		Map<String, Object> model = model();
		model.put("spaEntry", "x\"y");
		assertLacks(TemplateRenderer.render("adminPage/spa_mount.html", model), "x\"y");
	}
}
