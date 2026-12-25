package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

import cn.hutool.http.HtmlUtil;

/**
 * 釘住 hutool {@link HtmlUtil} 的實際輸出。CmdOutputHtml 與前端還原表都依賴這些值，
 * 升級 hutool 後若有變動，這裡會先失敗。
 */
class HutoolHtmlEscapePinTest {

	private static final String SPECIALS = "<>&\"'\u00A0";

	@Test
	void escapesFiveCharacters() {
		assertEquals("&lt;", HtmlUtil.escape("<"));
		assertEquals("&gt;", HtmlUtil.escape(">"));
		assertEquals("&amp;", HtmlUtil.escape("&"));
		assertEquals("&quot;", HtmlUtil.escape("\""));
		assertEquals("&#039;", HtmlUtil.escape("'"));
		assertEquals("&lt;&gt;&amp;&quot;&#039;", HtmlUtil.escape("<>&\"'"));
	}

	@Test
	void nonBreakingSpaceBecomesNbsp() {
		assertEquals("&nbsp;", HtmlUtil.escape("\u00A0"));
	}

	@Test
	void ordinaryWhitespaceIsKept() {
		assertEquals("a  b\tc\nd", HtmlUtil.escape("a  b\tc\nd"));
	}

	@Test
	void literalEntityIsEscapedAgain() {
		assertEquals("&amp;lt;", HtmlUtil.escape("&lt;"));
	}

	@Test
	void cjkIsKept() {
		assertEquals("設定檔 測試", HtmlUtil.escape("設定檔 測試"));
	}

	@Test
	void emptyIsEmpty() {
		assertEquals("", HtmlUtil.escape(""));
	}

	@Test
	void unescapeRestoresOneLayer() {
		assertEquals("a &lt; b", HtmlUtil.unescape("a &amp;lt; b"));
		assertEquals(SPECIALS, HtmlUtil.unescape(HtmlUtil.escape(SPECIALS)));
		String s = "x<y>&\"z\" 'w'\u00A0&lt;end";
		assertEquals(s, HtmlUtil.unescape(HtmlUtil.escape(s)));
	}
}
