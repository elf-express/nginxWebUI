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

	@Test
	void buildParamLineOmitsTrailingSpaceWhenValueIsEmpty() {
		// E-535: 逐行批量輸入的 "}" 值為空，過去會組成 "} " 再補分號變 "} ;"
		assertEquals("}", ConfValueUtils.buildParamLine("}", ""));
		assertEquals("}", ConfValueUtils.buildParamLine(" } ", null));
		assertEquals("}", ConfValueUtils.buildParamLine("}", " ; "));
	}

	@Test
	void buildParamLineJoinsNameAndValue() {
		assertEquals("if ($a = 1) {", ConfValueUtils.buildParamLine("if", "($a = 1) {"));
		assertEquals("proxy_set_header X-Real-IP $remote_addr",
				ConfValueUtils.buildParamLine(" proxy_set_header ", "X-Real-IP $remote_addr;"));
		assertEquals("return 401", ConfValueUtils.buildParamLine("return", "401;;"));
	}

	@Test
	void buildParamLineWithEmptyNameReturnsValueOnly() {
		assertEquals("gzip on", ConfValueUtils.buildParamLine("", "gzip on;"));
		assertEquals("gzip on", ConfValueUtils.buildParamLine(null, "gzip on"));
		assertEquals("", ConfValueUtils.buildParamLine(null, null));
	}
}
