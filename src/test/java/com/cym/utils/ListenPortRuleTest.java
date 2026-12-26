package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

import com.cym.model.Server;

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

	@Test
	void maxPortsIs4096() {
		assertEquals(4096, ListenPortRule.MAX_PORTS);
	}

	@Test
	void countPortsCountsWithoutExpanding() {
		assertEquals(1, ListenPortRule.countPorts("80"));
		assertEquals(2, ListenPortRule.countPorts("80,81"));
		assertEquals(2, ListenPortRule.countPorts("80,80"));
		assertEquals(4096, ListenPortRule.countPorts("1-4096"));
		assertEquals(4096, ListenPortRule.countPorts("4096-1"));
		assertEquals(4097, ListenPortRule.countPorts("1-2000,3000-5096"));
		assertEquals(4097, ListenPortRule.countPorts("127.0.0.1:1-4097"));
		assertEquals(65535, ListenPortRule.countPorts("1-65535"));
	}

	@Test
	void countPortsKeepsLegacyLeniency() {
		assertEquals(1, ListenPortRule.countPorts("80,"));
		assertEquals(1, ListenPortRule.countPorts("+80"));
		assertEquals(1, ListenPortRule.countPorts("８０"));
		assertEquals(1, ListenPortRule.countPorts("٨٠"));
	}

	@Test
	void countPortsRejectsBadEndpointsAndEmpty() {
		for (String value : new String[] { "70000", "1-70000", ",", "", "abc", "80,abc", "1-2000000000",
				"1-2147483648", "1-2-3", "5-", "80:", "0-10", "0", "10-0", "80,0", null }) {
			assertThrows(IllegalArgumentException.class, () -> ListenPortRule.countPorts(value), String.valueOf(value));
		}
	}

	private static Server http(String listen) {
		Server server = new Server();
		server.setProxyType(0);
		server.setListen(listen);
		return server;
	}

	@Test
	void canGenerateAppliesCapAndRewriteTail() {
		assertTrue(ListenPortRule.canGenerate(http("1-4096")));
		assertFalse(ListenPortRule.canGenerate(http("1-4097")));
		assertFalse(ListenPortRule.canGenerate(http("70000")));
		assertFalse(ListenPortRule.canGenerate(http(",")));
		assertFalse(ListenPortRule.canGenerate(http(null)));
		assertFalse(ListenPortRule.canGenerate(null));

		Server redirect = http("443");
		redirect.setSsl(1);
		redirect.setRewrite(1);
		redirect.setIpv6(1);
		redirect.setRewriteListen("80:");
		assertFalse(ListenPortRule.canGenerate(redirect));
		redirect.setProxyType(1);
		assertTrue(ListenPortRule.canGenerate(redirect));
		redirect.setProxyType(0);
		redirect.setIpv6(0);
		assertFalse(ListenPortRule.canGenerate(redirect));
	}

	@Test
	void rewriteListenValidFollowsRuleTable() {
		assertTrue(ListenPortRule.rewriteListenValid(null, false));
		assertTrue(ListenPortRule.rewriteListenValid(null, true));
		assertTrue(ListenPortRule.rewriteListenValid("", false));
		assertTrue(ListenPortRule.rewriteListenValid("", true));
		for (String value : new String[] { "80", "00080", "80-90", "127.0.0.1:80", "[::1]:80", "*:80", "localhost:80",
				"80 default_server", "80;", "1", "65535", "80-80", " 127.0.0.1:80", "my_host.test:80", "[fe80::1%eth0]:80" }) {
			assertTrue(ListenPortRule.rewriteListenValid(value, false), value);
			assertTrue(ListenPortRule.rewriteListenValid(value, true), value);
		}
		for (String value : new String[] { "127.0.0.1", "*", "localhost", "[::1]", "unix:/tmp/x.sock", "UNIX:/tmp/y", " 80",
				"\t\r\n80", "0.0.0.0", "255.255.255.255" }) {
			assertTrue(ListenPortRule.rewriteListenValid(value, false), value);
			assertFalse(ListenPortRule.rewriteListenValid(value, true), value);
		}
		for (String value : new String[] { "65536", "0", "0-10", "+80", "\uFF18\uFF10", "80,", "80,81", "90-80", "80-", "80:",
				"127.0.0.1:65536", "[::1]:0", "abc", "::1", ":80", "a:b:80", "[zz]:80", "[]:80", "[::1]:80:80", "999.1.1.1",
				"unix:", "   ", "127.1", "000080", "\"80\"", "Localhost", "unix: /tmp/x", ";80", "80-90-100", "-80",
				"[zz]", "256.0.0.1", "1.2.3.4.5", "80\u3000", "80\u000B" }) {
			assertFalse(ListenPortRule.rewriteListenValid(value, false), value);
			assertFalse(ListenPortRule.rewriteListenValid(value, true), value);
		}
	}
}
