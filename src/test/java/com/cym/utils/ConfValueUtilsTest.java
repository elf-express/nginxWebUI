package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class ConfValueUtilsTest {

	@Test
	void stripsTrailingSemicolonsAndWhitespace() {
		assertEquals("a b always", ConfValueUtils.stripTrailingSemicolons("a b always;"));
		assertEquals("xxx", ConfValueUtils.stripTrailingSemicolons("xxx;;"));
		assertEquals("xxx", ConfValueUtils.stripTrailingSemicolons("xxx ;"));
		assertEquals("xxx", ConfValueUtils.stripTrailingSemicolons("  xxx ; ;\n"));
		assertEquals("xxx", ConfValueUtils.stripTrailingSemicolons("xxx"));
	}

	@Test
	void keepsSemicolonsBeforeTheLastLine() {
		assertEquals("525M;\nproxy_http_version 1.1;\nadd_header X \"a;b\" always",
				ConfValueUtils.stripTrailingSemicolons("525M;\nproxy_http_version 1.1;\nadd_header X \"a;b\" always;"));
	}

	@Test
	void emptyAndNullValuesBecomeEmpty() {
		assertEquals("", ConfValueUtils.stripTrailingSemicolons(null));
		assertEquals("", ConfValueUtils.stripTrailingSemicolons(" ; "));
	}

	@Test
	void normalizesServerNameWhitespace() {
		assertEquals("vault.8591.cc.cd", ConfValueUtils.normalizeServerName(" vault.8591.cc.cd "));
		assertEquals("a.test b.test", ConfValueUtils.normalizeServerName("a.test \t  b.test\n"));
		assertEquals("", ConfValueUtils.normalizeServerName("   "));
		assertEquals("", ConfValueUtils.normalizeServerName(null));
	}
}
