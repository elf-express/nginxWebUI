package com.cym.utils;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import org.junit.jupiter.api.Test;

class TimeExeUtilsTest {
	@Test
	void buildsExactArgumentsAndKeepsEmptyAndPaddedEnvironmentValues() {
		List<String> args = List.of("sh", "/fixture with spaces/acme.sh", "--renew", "-d", "*.example.com");
		ProcessBuilder builder = TimeExeUtils.processBuilder(args, new String[] {"TEST_TOKEN=abc==", "TEST_EMPTY="});
		assertEquals(args, builder.command());
		assertEquals("abc==", builder.environment().get("TEST_TOKEN"));
		assertEquals("", builder.environment().get("TEST_EMPTY"));
	}
}
