package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

class ListenPortRuleTest {
	@Test
	void acceptsValidPorts() {
		for (String value : new String[] { "80", "80-90", "90-80", "80,81", "1.2.3.4:80", "[::1]:8443",
				"1", "65535", "0.0.0.0:80-90", "80,90-100", "00001" }) {
			assertTrue(ListenPortRule.isValid(value), value);
		}
	}

	@Test
	void rejectsInvalid() {
		for (String value : new String[] { null, "", "abc", "80 ", " 80", "-1", "0", "65536", "0-10", "+80",
				"80,", "80,,", ",80", "80-", "80-90-100", "127.0.0.1", "unix:/tmp/a.sock", "80:", ":",
				"99999999999", "80-65536", "80-0", "80,0", "000080", "80-000090" }) {
			assertFalse(ListenPortRule.isValid(value), value);
		}
	}

	@Test
	void rejectsNonAsciiDigits() {
		for (String value : new String[] { "８０", "٨٠", "1.2.3.4:８０" }) {
			assertFalse(ListenPortRule.isValid(value), value);
		}
	}

	@Test
	void portPartTakesTextAfterLastColon() {
		assertEquals("80", ListenPortRule.portPart("80"));
		assertEquals("443", ListenPortRule.portPart("127.0.0.1:443"));
		assertEquals("8443", ListenPortRule.portPart("[::1]:8443"));
		assertEquals("", ListenPortRule.portPart("80:"));
		assertEquals("c", ListenPortRule.portPart("a:b:c"));
		assertEquals("", ListenPortRule.portPart(null));
	}
}
