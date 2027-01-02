package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;

import com.cym.testsupport.TemplateRenderer;

/** 登入頁的 Vue 外殼與 noServer 過渡頁：網址來源與版本參數照字面輸出。 */
class LoginTemplateTest {
	private static String find(String html, String regex) {
		Matcher matcher = Pattern.compile(regex, Pattern.DOTALL).matcher(html);
		assertTrue(matcher.find(), () -> "找不到 " + regex);
		return matcher.group();
	}

	private static String render(String template) {
		Map<String, Object> model = TemplateRenderer.model("zh");
		model.put("ctx", "//a'\"<b>");
		model.put("jsrandom", "1\"x");
		String html = TemplateRenderer.render("adminPage/" + template, model);
		assertFalse(html.contains("'\"<b>"), "ctx 未跳脫");
		return html;
	}

	@Test
	void loginShellEscapesCtx() {
		String html = render("login/spa.html");

		// jsrandom 先看樣式這一行：spa_mount.html 的入口腳本另有自己的 ?v=，在最後一行驗
		String link = find(html.substring(0, html.indexOf("</head>")), "<link[^>]*/js/spa/[^>]*>");
		assertTrue(link.contains("/js/spa/login.css?v=1&quot;x\""), link);
		assertFalse(html.contains(".css?v=1\"x"), "jsrandom 未跳脫");
		assertTrue(html.contains("/js/spa/login.js?v=1&quot;x\""), "入口 login");
	}

	@Test
	void noServerLoadsNoSpaAssetsAndEscapesCtx() {
		String html = render("login/noServerSpa.html");

		assertFalse(html.contains("/js/spa/"), "過渡頁不載入 Vite 資源");
		assertFalse(html.contains("javascript:"), "不用 javascript: 連結");
		// 屬性與腳本各用自己的跳脫
		String form = find(html, "<form data-noserver-logout.*?</form>");
		assertTrue(form.contains("&quot;&lt;b&gt;/adminPage/login/loginOut\""), form);
		assertTrue(form.contains("<button type=\"button\">"), form);
		String change = find(html, "post\\('[^\\n]*/adminPage/remote/change'");
		assertTrue(change.contains("//a\\'\\\"<b"), change);
	}
}
