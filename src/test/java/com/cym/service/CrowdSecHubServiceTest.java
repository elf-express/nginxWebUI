package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

class CrowdSecHubServiceTest {
	static final String OK = "{\"checkedAt\":\"2026-12-31T19:12:00Z\",\"result\":\"ok\",\"reason\":\"\",\"changed\":true,"
			+ "\"lastSuccessAt\":\"2026-12-31T19:12:00Z\",\"rulesChangedAt\":\"2026-12-31\"}";
	static final String FAILED = "{\"checkedAt\":\"2026-12-31T19:12:00Z\",\"result\":\"failed\",\"reason\":\"unreachable\",\"changed\":false,"
			+ "\"lastSuccessAt\":null,\"rulesChangedAt\":\"2026-12-30\"}";
	private static final ObjectMapper MAPPER = new ObjectMapper();

	static Map<String, Object> expected(String result, String reason, boolean changed, String lastSuccessAt, String rulesChangedAt) {
		Map<String, Object> map = new HashMap<>();
		map.put("checkedAt", "2026-12-31T19:12:00Z");
		map.put("result", result);
		map.put("reason", reason);
		map.put("changed", changed);
		map.put("lastSuccessAt", lastSuccessAt);
		map.put("rulesChangedAt", rulesChangedAt);
		return map;
	}

	/** 只改一個欄位，其他欄位都合格，才知道是哪個欄位被擋下 */
	static String with(String json, String key, String value) throws Exception {
		return ((ObjectNode) MAPPER.readTree(json)).put(key, value).toString();
	}

	@Test
	void parsesAValidStatusFile() {
		Map<String, Object> ok = CrowdSecHubService.parseRuleUpdate(OK);
		assertEquals(expected("ok", "", true, "2026-12-31T19:12:00Z", "2026-12-31"), ok);
		assertEquals(List.of("checkedAt", "result", "reason", "changed", "lastSuccessAt", "rulesChangedAt"), List.copyOf(ok.keySet()));

		Map<String, Object> failed = CrowdSecHubService.parseRuleUpdate(FAILED);
		assertEquals(expected("failed", "unreachable", false, null, "2026-12-30"), failed);
		assertTrue(failed.containsKey("lastSuccessAt"));
	}

	@ParameterizedTest
	@ValueSource(strings = { "checkedAt", "result", "reason", "changed", "lastSuccessAt", "rulesChangedAt" })
	void aMissingFieldGivesNull(String key) throws Exception {
		ObjectNode node = (ObjectNode) MAPPER.readTree(OK);
		assertNotNull(node.remove(key));
		assertNull(CrowdSecHubService.parseRuleUpdate(node.toString()));
	}

	static Stream<String> invalidStatusFiles() throws Exception {
		return Stream.of("{", "[]",
				with(OK, "result", "x"),
				with(OK, "changed", "true"),
				with(OK, "rulesChangedAt", "2026/12/31"),
				with(OK, "checkedAt", "x"),
				with(OK, "reason", "unreachable"),
				with(FAILED, "reason", "other"));
	}

	@ParameterizedTest
	@MethodSource("invalidStatusFiles")
	void anInvalidStatusFileGivesNull(String json) {
		assertNull(CrowdSecHubService.parseRuleUpdate(json));
	}

	@Test
	void ruleUpdateReadsOnlyARegularFile(@TempDir Path home) throws Exception {
		WafTuningServiceTest.Env env = new WafTuningServiceTest.Env(home);
		CrowdSecHubService service = new CrowdSecHubService();
		service.wafTuningService = env.service;
		Path file = Files.createDirectories(env.wafDir).resolve("hub-update.json");
		assertNull(service.ruleUpdate(), "no file");

		Files.createDirectory(file);
		assertNull(service.ruleUpdate(), "directory");
		Files.delete(file);

		Files.writeString(file, OK);
		assertEquals(expected("ok", "", true, "2026-12-31T19:12:00Z", "2026-12-31"), service.ruleUpdate());
		Files.delete(file);

		// 連結指向合格的內容：回 null 只可能是因為它是連結
		WafTuningServiceTest.symlink(file, Files.writeString(home.resolve("outside.json"), OK));
		assertNull(service.ruleUpdate(), "symlink");
	}
}
