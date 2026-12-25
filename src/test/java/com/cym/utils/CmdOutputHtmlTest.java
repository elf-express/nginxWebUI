package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Constructor;
import java.lang.reflect.Modifier;

import org.junit.jupiter.api.Test;

class CmdOutputHtmlTest {

	@Test
	void escapeOfNullIsEmpty() {
		assertEquals("", CmdOutputHtml.escape(null));
	}

	@Test
	void escapeMatchesHutool() {
		assertEquals("&lt;b&gt;&quot;x&quot;&amp;&#039;y&#039;", CmdOutputHtml.escape("<b>\"x\"&'y'"));
	}

	@Test
	void linesEscapesThenBreaks() {
		assertEquals("a&lt;br&gt;b<br>&lt;i&gt;c&lt;/i&gt;<br>", CmdOutputHtml.lines("a<br>b\n<i>c</i>\n"));
	}

	@Test
	void linesOfNullIsEmpty() {
		assertEquals("", CmdOutputHtml.lines(null));
	}

	@Test
	void blueWrapsEscapedCommand() {
		assertEquals("<span class='blue'>nginx -c /a&lt;b&gt;/x</span>", CmdOutputHtml.blue("nginx -c /a<b>/x"));
		assertEquals("<span class='blue'></span>", CmdOutputHtml.blue(null));
	}

	@Test
	void utilityClassShape() {
		assertTrue(Modifier.isFinal(CmdOutputHtml.class.getModifiers()));
		Constructor<?>[] ctors = CmdOutputHtml.class.getDeclaredConstructors();
		assertEquals(1, ctors.length);
		assertTrue(Modifier.isPrivate(ctors[0].getModifiers()));
	}
}
