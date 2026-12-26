package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import com.cym.testsupport.TemplateRenderer;

/** E-627：舊登入頁的初始化表單有驗證碼欄；session 只記最後一張圖的驗證碼，所以只載入顯示中表單的那張。 */
class LoginTemplateTest {
	private static final String CAPTCHA_SRC = " src=\"/adminPage/login/getCode?t=";

	private static String render(long adminCount) {
		Map<String, Object> model = TemplateRenderer.model("zh");
		model.put("adminCount", adminCount);
		return TemplateRenderer.render("adminPage/login/index.html", model);
	}

	private static String find(String html, String regex) {
		Matcher matcher = Pattern.compile(regex, Pattern.DOTALL).matcher(html);
		assertTrue(matcher.find(), () -> "找不到 " + regex);
		return matcher.group();
	}

	private static String img(String html, String id) {
		return find(html, "<img[^>]*\\bid=\"" + id + "\"[^>]*>");
	}

	@Test
	void initFormHasCaptcha() {
		String form = find(render(0), "<form id=\"adminForm\">.*?</form>");

		String input = find(form, "<input[^>]*\\bid=\"adminCode\"[^>]*>");
		assertTrue(input.contains("name=\"code\""), input);
		assertTrue(form.indexOf("id=\"repeatPass\"") < form.indexOf(input), "驗證碼在重複密碼之後");

		String button = find(form, "<button[^>]*refreshCode\\('adminCodeImg'\\)[^>]*>\\s*<img[^>]*id=\"adminCodeImg\"[^>]*>\\s*</button>");
		assertTrue(button.contains("class=\"captcha-btn\""), button);
		assertTrue(Pattern.compile("aria-label=\"[^\"]+\"").matcher(button).find(), button);
		assertTrue(img(form, "adminCodeImg").contains(CAPTCHA_SRC), button);
	}

	@Test
	void onlyVisibleFormLoadsCaptcha() {
		String init = render(0);
		assertFalse(img(init, "codeImg").contains(" src="), "初始化時登入圖不載入");
		assertTrue(img(init, "adminCodeImg").contains(CAPTCHA_SRC), "初始化時載入初始化圖");

		String login = render(1);
		assertTrue(img(login, "codeImg").contains(CAPTCHA_SRC), "登入時載入登入圖");
		assertFalse(img(login, "adminCodeImg").contains(" src="), "登入時初始化圖不載入");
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
