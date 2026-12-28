package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import com.cym.testsupport.TemplateRenderer;

/** 登入頁與 noServer 頁的 Vue 外殼：網址來源與版本參數照字面輸出。 */
class LoginTemplateTest {
	private static String find(String html, String regex) {
		Matcher matcher = Pattern.compile(regex, Pattern.DOTALL).matcher(html);
		assertTrue(matcher.find(), () -> "找不到 " + regex);
		return matcher.group();
	}

	@ParameterizedTest
	@CsvSource({ "login/spa.html, login", "login/noServerSpa.html, noServer" })
	void shellsEscapeCtx(String template, String entry) {
		Map<String, Object> model = TemplateRenderer.model("zh");
		model.put("ctx", "//a'\"<b>");
		model.put("jsrandom", "1\"x");

		String html = TemplateRenderer.render("adminPage/" + template, model);

		assertFalse(html.contains("'\"<b>"), "ctx 未跳脫");
		// jsrandom 只看這一行：noServerSpa.html include 的 script.html、select_lang.html 另有自己的 ?v=
		String link = find(html.substring(0, html.indexOf("</head>")), "<link[^>]*/js/spa/[^>]*>");
		assertTrue(link.contains("/js/spa/" + entry + ".css?v=1&quot;x\""), link);
		assertFalse(html.contains(".css?v=1\"x"), "jsrandom 未跳脫");
		assertTrue(html.contains("/js/spa/" + entry + ".js?v=1&quot;x\""), "入口 " + entry);
	}
}
