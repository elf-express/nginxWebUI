package com.cym.utils;

import static com.cym.utils.MessageArgs.fillArgs;
import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class FillArgsTest {
	@Test
	void replacesIndexedArgs() {
		assertEquals("1.2.3.4【a】", fillArgs("{0}【{1}】", "1.2.3.4", "a"));
	}

	@Test
	void substitutedTextIsNotRescanned() {
		assertEquals("{1}-x", fillArgs("{0}-{1}", "{1}", "x"));
		assertEquals("$1\\null", fillArgs("{1}{0}", null, "$1\\"));
	}

	@Test
	void outOfRangeKeptLiteral() {
		assertEquals("{2}", fillArgs("{2}", "a"));
		assertEquals("{999999999999} {} {a}", fillArgs("{999999999999} {} {a}", "a"));
	}

	@Test
	void nullPatternIsEmpty() {
		assertEquals("", fillArgs(null));
	}
}
