package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.IntStream;

import org.junit.jupiter.api.Test;

import com.cym.service.CrowdSecTargetService.Parsed;
import com.cym.service.CrowdSecTargetService.Target;

class CrowdSecTargetServiceTest {
	private static void assertItems(String targets, Target... expected) {
		Parsed p = CrowdSecTargetService.parse(targets);
		assertNull(p.invalidLine());
		assertFalse(p.tooMany());
		assertEquals(List.of(expected), p.items());
	}

	private static void assertInvalid(int line, String targets) {
		Parsed p = CrowdSecTargetService.parse(targets);
		assertEquals(Integer.valueOf(line), p.invalidLine());
		assertFalse(p.tooMany());
		assertTrue(p.items().isEmpty());
	}

	/** 10.0.0.1 起連續 n 個不同的 IP（n 不超過 254），一行一個 */
	private static String distinctIps(int n) {
		return IntStream.rangeClosed(1, n).mapToObj(i -> "10.0.0." + i).collect(Collectors.joining("\n"));
	}

	@Test
	void parseSkipsBlankLinesAndTrims() {
		Target ip = new Target("198.51.100.24", "ip");
		Target range = new Target("203.0.113.0/28", "range");
		assertItems("198.51.100.24\n\n  203.0.113.0/28  ", ip, range);
		assertItems("198.51.100.24\r\n\r\n  203.0.113.0/28  \r\n", ip, range);
		assertItems("");
		assertItems(null);
	}

	@Test
	void parseReportsFirstInvalidLine() {
		assertInvalid(2, "198.51.100.24\n203.0.113.999\nexample.com");
		// 空行也算行號
		assertInvalid(3, "198.51.100.24\n\n203.0.113.999");
		// ConfService 收、但 IpMatch 無法處理的寫法也算無效
		assertInvalid(1, "203.0.113.0/+24");
		assertInvalid(1, "::ffff:102:304");
	}

	@Test
	void parseRejectsZeroPrefix() {
		assertInvalid(1, "10.0.0.0/0");
		assertInvalid(1, "2001:db8::/0");
	}

	@Test
	void parseDedupesSameAddress() {
		assertItems("198.51.100.24\n198.51.100.24/32", new Target("198.51.100.24", "ip"));
		// 保留第一次出現的寫法
		assertItems("2001:DB8::1\n2001:db8::1", new Target("2001:DB8::1", "ip"));
	}

	@Test
	void parseDedupesSameNetwork() {
		assertItems("203.0.113.5/28\n203.0.113.0/28", new Target("203.0.113.0/28", "range"));
		assertItems("2001:db8:0:0::/64\n2001:DB8::/64", new Target("2001:db8:0:0:0:0:0:0/64", "range"));
	}

	@Test
	void parseTreatsHostPrefixAsSingleIp() {
		assertItems("198.51.100.24/32", new Target("198.51.100.24", "ip"));
		assertItems("2001:db8::1\n2001:db8::1/128", new Target("2001:db8::1", "ip"));
		assertItems("2001:db8::1/128", new Target("2001:db8::1", "ip"));
		// IPv6 的 /32 是網段，不是單一 IP
		assertItems("2001:db8::/32", new Target("2001:db8:0:0:0:0:0:0/32", "range"));
	}

	@Test
	void parseFailsOverTwoHundred() {
		Parsed over = CrowdSecTargetService.parse(distinctIps(201));
		assertTrue(over.tooMany());
		assertNull(over.invalidLine());
		assertTrue(over.items().isEmpty());

		Parsed max = CrowdSecTargetService.parse(distinctIps(200));
		assertFalse(max.tooMany());
		assertEquals(200, max.items().size());

		// 上限算去重後的項目；無效行優先於過量
		assertFalse(CrowdSecTargetService.parse(distinctIps(200) + "\n10.0.0.1/32").tooMany());
		assertInvalid(202, distinctIps(201) + "\n203.0.113.999");
	}

	@Test
	void coversNeedsShorterPrefix() {
		assertFalse(CrowdSecTargetService.covers("203.0.113.0/28", "203.0.113.0/24"));
		assertTrue(CrowdSecTargetService.covers("203.0.113.0/24", "203.0.113.0/28"));
		assertTrue(CrowdSecTargetService.covers("203.0.113.0/24", "203.0.113.0/24"));
		assertTrue(CrowdSecTargetService.covers("203.0.113.0/24", "203.0.113.9"));
		assertFalse(CrowdSecTargetService.covers("203.0.113.0/24", "203.0.114.0/28"));
		// 單一 IP 的行不涵蓋網段；不同位址族不涵蓋
		assertFalse(CrowdSecTargetService.covers("203.0.113.0", "203.0.113.0/28"));
		assertFalse(CrowdSecTargetService.covers("203.0.113.0/24", "2001:db8::/64"));
		assertTrue(CrowdSecTargetService.covers("2001:db8::/32", "2001:DB8:1::/48"));
	}
}
