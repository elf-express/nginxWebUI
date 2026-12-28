package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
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

	/** 走訪 adminPage/ 底下每一個模板（相對路徑），之後新增的模板自動納入 */
	static Stream<String> templates() throws IOException {
		Path root = Path.of("src/main/resources/WEB-INF/view/adminPage");
		try (Stream<Path> files = Files.walk(root)) {
			return files.filter(Files::isRegularFile).map(file -> root.relativize(file).toString().replace('\\', '/'))
					.filter(name -> name.endsWith(".html")).sorted().toList().stream();
		}
	}

	@ParameterizedTest
	@MethodSource("templates")
	void everyTemplateEscapesCtx(String name) {
		Map<String, Object> model = model();
		model.put("spaEntry", "basic");
		assertLacks(TemplateRenderer.render("adminPage/" + name, model), "'\"<b>");

		// 這兩個模板只用同源相對路徑，不輸出 ctx
		if (!List.of("index.html", "shell.html").contains(name)) {
			model.put("ctx", "//a.test:8080");
			assertTrue(TemplateRenderer.render("adminPage/" + name, model).contains("//a.test:8080/"), "一般網址的 ctx 輸出");
		}
	}

	@Test
	void templateWalkFindsNestedTemplates() throws IOException {
		List<String> names = templates().toList();
		assertTrue(names.containsAll(List.of("common.html", "log/tailSpa.html", "crowdsecGuard/index.html")), "子目錄的模板");
		assertTrue(names.stream().allMatch(name -> name.endsWith(".html")), "只收 .html");
	}

	@Test
	void logTailImportEscapesCtxAsJavaScript() {
		String html = TemplateRenderer.render("adminPage/log/tailSpa.html", model());
		assertTrue(html.contains("//a\\'\\\"<b"), "import 的網址照 JavaScript 字串跳脫");
	}
}
