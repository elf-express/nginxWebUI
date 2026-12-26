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
			"monitor/index", "login/spa", "login/noServerSpa" })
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

	private static final String MONITOR = "adminPage/monitor/index.html";
	private static final String ECHARTS = "/lib/echarts/echarts.min.js";

	private static Map<String, Object> monitorModel(String isInit) {
		Map<String, Object> model = model();
		model.put("ctx", "");
		model.put("isInit", isInit);
		return model;
	}

	private static String isInitValue(String html) {
		int at = html.indexOf("id=\"isInit\" value=\"");
		assertTrue(at >= 0, "#isInit");
		int start = at + "id=\"isInit\" value=\"".length();
		return html.substring(start, html.indexOf('"', start));
	}

	@Test
	void monitorIndexEscapesPaths() {
		// E-739：舊監控頁的磁碟路徑、nginxExe、nginxDir 照字面輸出
		Map<String, Object> model = monitorModel("true");
		com.cym.ext.DiskInfo disk = new com.cym.ext.DiskInfo();
		disk.setPath("<b>x</b>");
		disk.setUseSpace("1 GiB");
		disk.setTotalSpace("2 GiB");
		disk.setPercent("50%");
		model.put("list", java.util.List.of(disk));
		model.put("nginxExe", "<b>x</b>");
		model.put("nginxDir", "<b>x</b>");
		String html = TemplateRenderer.render(MONITOR, model);
		assertLacks(html, "<b>x</b>");
		assertTrue(html.contains("&lt;b&gt;x&lt;/b&gt;"), "已跳脫");
	}

	@Test
	void echartsOnlyInMonitorIndex() {
		// E-739：echarts 只在舊監控頁載入，位置在 script.html 之後、monitor/index.js 之前
		assertLacks(TemplateRenderer.render("adminPage/script.html", model()), ECHARTS);
		String html = TemplateRenderer.render(MONITOR, monitorModel("true"));
		int echarts = html.indexOf(ECHARTS);
		assertTrue(echarts >= 0, "monitor/index.html 載入 echarts");
		assertEquals(echarts, html.lastIndexOf(ECHARTS), "只載一次");
		assertTrue(html.indexOf("/lib/layui/layui.js") < echarts, "在 script.html 之後");
		assertTrue(echarts < html.indexOf("/js/adminPage/monitor/index.js"), "在 monitor/index.js 之前");
	}

	@Test
	void monitorIndexGuideFollowsRole() {
		// E-739：引導只對超管彈出；本機看 admin.type，節點看主控端轉發帶來的 showAdmin
		Admin root = new Admin();
		root.setName("root");
		root.setType(0);
		Admin limited = new Admin();
		limited.setName("limited");
		limited.setType(1);
		Map<String, Object> model = monitorModel("false");
		model.put("admin", root);
		assertEquals("false", isInitValue(TemplateRenderer.render(MONITOR, model)), "本機超管");
		model.put("admin", limited);
		assertEquals("true", isInitValue(TemplateRenderer.render(MONITOR, model)), "本機受限");
		// 節點收到的是 creditKey 轉發，沒有登入 session，admin 為空
		model.remove("admin");
		model.put("showAdmin", "true");
		assertEquals("false", isInitValue(TemplateRenderer.render(MONITOR, model)), "節點：主控端是超管");
		model.put("showAdmin", "false");
		assertEquals("true", isInitValue(TemplateRenderer.render(MONITOR, model)), "節點：主控端是受限");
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
