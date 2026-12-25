package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.model.Admin;
import com.cym.testsupport.TemplateRenderer;

/** 外框與登入、監控頁的舊模板：網址來源、名稱、logo 網址與 JS 字典值都照字面輸出。 */
class AdminTemplateEscapeTest {
	private static final String HEADER = "adminPage/header.html";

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
	@ValueSource(strings = { "common", "script", "header", "menu", "select_lang", "shell", "spa_mount", "login/index",
			"monitor/index" })
	void nineLegacyTemplatesEscapeCtx(String name) {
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

	@Test
	void headerEscapesAdminNameAndLogoUrl() {
		Map<String, Object> model = model();
		// 種子腳本以 ?js_string 輸出的 ctx 本來就含 \"<b>，這裡只看 logo 網址
		model.put("ctx", "");
		Admin admin = new Admin();
		admin.setName("<img src=x onerror=window.__x=1>");
		admin.setType(0);
		model.put("admin", admin);
		model.put("brandLogoUrl", "/l\"<b>");
		String html = TemplateRenderer.render(HEADER, model);
		assertLacks(html, "<img src=x");
		assertLacks(html, "\"<b>");
		assertTrue(html.contains("&lt;img src=x onerror=window.__x=1&gt;"));
	}

	@Test
	void headerDictionaryUsesJsString() {
		Map<String, Object> model = model();
		@SuppressWarnings("unchecked")
		Map<String, String> nginxStr = (Map<String, String>) model.get("nginxStr");
		for (String key : new String[] { "moduleCount", "modules", "moduleList" }) {
			nginxStr.put(key, "a'</script>");
		}
		assertLacks(TemplateRenderer.render(HEADER, model), "a'</script>");
	}

	@Test
	void headerModuleListHasNoStringHtml() throws IOException {
		String source = Files.readString(Path.of("src/main/resources/WEB-INF/view", HEADER));
		assertFalse(source.contains("'<tr><td>'"));
		assertFalse(source.contains("modules[i] +"));
	}

	@Test
	void langTypeShownInLegacyHeader() {
		Map<String, Object> model = model();
		model.put("langType", "繁體中文");
		assertTrue(TemplateRenderer.render(HEADER, model).contains("<span>繁體中文</span>"));
	}
}
