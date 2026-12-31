package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.model.OperateLog;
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
				with(OK, "lastSuccessAt", "x"),
				OK + "x",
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

	private static final String T1 = "2026-12-30T19:12:00Z";
	private static final String T2 = "2026-12-31T19:12:00Z";
	private static final String T3 = "2027-01-01T19:12:00Z";
	private static final String NEW_RULE = "crowdsecurity/vpatch-new";
	private static final String NEWER_RULE = "crowdsecurity/vpatch-newer";

	/** 規則目錄帶產生時間；crowdsec 容器的 watcher 由測試代替，寫 result.json 與 last-good.yaml */
	private static class HubEnv extends WafTuningServiceTest.Env {
		final CrowdSecHubService hub = new CrowdSecHubService();
		long now = 1_800_000_000_000L;

		HubEnv(Path home) {
			super(home);
			SettingService settings = new SettingService();
			settings.sqlHelper = db;
			HaService ha = new HaService();
			ha.homeConfig = service.homeConfig;
			ha.settingService = settings;
			hub.wafTuningService = service;
			hub.haService = ha;
			hub.sqlHelper = db;
			hub.clock = () -> now;
		}

		/** 分類 vpatch:_other 關閉並已生效，T1 已檢查過 */
		static HubEnv tunedAtT1(Path home) throws Exception {
			HubEnv env = new HubEnv(home);
			env.catalog(T1);
			env.service.apply(List.of(WafTuningServiceTest.s("category", "vpatch:_other", "off", "")), "admin");
			env.answer(env.request(), "ok");
			env.sync();
			String request = env.request();
			assertFalse(env.hub.recheckCatalog(), "T1 is already in sync");
			assertEquals(request, env.request());
			return env;
		}

		/** 換成新的規則目錄；extraRules 沒有產品名稱，都歸在 vpatch:_other */
		void catalog(String generatedAt, String... extraRules) throws Exception {
			writeCatalog();
			Path catalog = wafDir.resolve("catalog");
			StringBuilder vpatch = new StringBuilder(Files.readString(catalog.resolve("vpatch.json")));
			for (String rule : extraRules) {
				vpatch.insert(vpatch.length() - 1, ",{\"name\":\"" + rule + "\",\"label\":\"New rule\"}");
			}
			Files.writeString(catalog.resolve("vpatch.json"), vpatch);
			Files.writeString(catalog.resolve("meta.json"), "{\"generatedAt\":\"" + generatedAt + "\",\"crowdsec\":\"v1.7.0\"}");
		}

		void answer(String id, String status) throws Exception {
			Files.writeString(wafDir.resolve("result.json"), "{\"id\":\"" + id + "\",\"status\":\"" + status + "\",\"message\":\"\",\"at\":\"" + T2 + "\"}");
		}

		void sync() throws Exception {
			Files.copy(wafDir.resolve("custom.yaml"), wafDir.resolve("last-good.yaml"), StandardCopyOption.REPLACE_EXISTING);
		}

		String request() throws Exception {
			return Files.readString(wafDir.resolve("request")).trim();
		}

		/** file 是 custom.yaml（送出的）或 last-good.yaml（生效的） */
		boolean turnedOff(String file, String rule) throws Exception {
			return Files.readString(wafDir.resolve(file)).contains("RemoveInBandRuleByName(\"" + rule + "\")");
		}
	}

	@Test
	void withoutStoredSettingsNothingIsReapplied(@TempDir Path home) throws Exception {
		HubEnv env = new HubEnv(home);
		env.catalog(T1);
		assertFalse(env.hub.recheckCatalog());
		env.catalog(T2, NEW_RULE);
		assertFalse(env.hub.recheckCatalog());
		assertFalse(Files.exists(env.wafDir.resolve("custom.yaml")));
	}

	@Test
	void withoutACatalogTimeNothingIsReapplied(@TempDir Path home) throws Exception {
		HubEnv env = new HubEnv(home);
		env.catalog("");
		env.service.apply(List.of(WafTuningServiceTest.s("category", "vpatch:_other", "off", "")), "admin");
		String request = env.request();
		assertFalse(env.service.inSync());
		assertFalse(env.hub.recheckCatalog(), "blank generatedAt");
		assertEquals(request, env.request());

		Files.delete(env.wafDir.resolve("catalog/meta.json"));
		assertFalse(env.hub.recheckCatalog(), "no meta.json");
		assertEquals(request, env.request());

		Files.delete(env.wafDir.resolve("catalog/vpatch.json"));
		assertNull(env.service.catalog());
		assertFalse(env.hub.recheckCatalog(), "no catalog");
		assertEquals(request, env.request());
	}

	@Test
	void aNewCatalogIsReappliedOnlyWhenTheRenderDiffers(@TempDir Path home) throws Exception {
		HubEnv env = HubEnv.tunedAtT1(home);
		int logs = env.db.findAll(OperateLog.class).size();

		env.catalog(T2, NEW_RULE);
		assertTrue(env.hub.recheckCatalog());
		assertTrue(env.turnedOff("custom.yaml", NEW_RULE));
		List<OperateLog> after = env.db.findAll(OperateLog.class);
		assertEquals(logs + 1, after.size());
		assertEquals("", after.get(logs).getAdminName());

		String id = env.request();
		assertFalse(env.hub.recheckCatalog(), "waiting for the watcher");
		assertEquals(id, env.request());

		env.answer(id, "ok");
		env.sync();
		assertFalse(env.hub.recheckCatalog(), "confirmed");
		assertFalse(env.hub.recheckCatalog(), "already done");
		assertEquals(id, env.request());

		// 不同步但目錄沒有換新：這時只有「這一版已完成」擋得住重套
		env.db.insert(WafTuningServiceTest.s("category", "crs-sqli", "log", ""));
		assertFalse(env.service.inSync());
		assertFalse(env.hub.recheckCatalog(), "this catalog is already done");
		assertEquals(id, env.request());
	}

	@Test
	void aWatcherFailureIsRetriedForTheSameCatalog(@TempDir Path home) throws Exception {
		HubEnv env = HubEnv.tunedAtT1(home);
		env.catalog(T2, NEW_RULE);
		assertTrue(env.hub.recheckCatalog());
		String id1 = env.request();

		env.answer(id1, "failed");
		assertTrue(env.hub.recheckCatalog());
		String id2 = env.request();
		assertNotEquals(id1, id2);

		env.answer(id1, "ok");
		assertFalse(env.hub.recheckCatalog(), "a late answer to id1 says nothing about id2");
		assertEquals(id2, env.request());

		env.answer(id2, "ok");
		env.sync();
		assertFalse(env.hub.recheckCatalog(), "confirmed");
		assertFalse(env.hub.recheckCatalog(), "already done");
		assertEquals(id2, env.request());
		assertTrue(env.turnedOff("last-good.yaml", NEW_RULE));
		assertTrue(env.service.inSync());
	}

	@Test
	void aPendingRequestTimesOutAndIsRetried(@TempDir Path home) throws Exception {
		HubEnv env = HubEnv.tunedAtT1(home);
		env.catalog(T2, NEW_RULE);
		assertTrue(env.hub.recheckCatalog());
		String id1 = env.request();

		env.now += 599_000;
		assertFalse(env.hub.recheckCatalog(), "9:59");
		assertEquals(id1, env.request());

		env.now += 1_000;
		assertTrue(env.hub.recheckCatalog(), "10:00");
		assertNotEquals(id1, env.request());
	}

	@Test
	void aFailedWriteIsRetriedOnTheNextCheck(@TempDir Path home) throws Exception {
		HubEnv env = HubEnv.tunedAtT1(home);
		String before = env.request();
		Path request = env.wafDir.resolve("request");
		Files.delete(request);
		Path blocker = Files.createDirectory(request).resolve("x");
		Files.writeString(blocker, "");

		env.catalog(T2, NEW_RULE);
		assertFalse(env.hub.recheckCatalog());

		Files.delete(blocker);
		Files.delete(request);
		Files.writeString(request, before + "\n");
		assertTrue(env.hub.recheckCatalog());
		assertNotEquals(before, env.request());
	}

	@Test
	void aCatalogReplacedWhilePendingIsNotConfirmedByTheOldRequest(@TempDir Path home) throws Exception {
		HubEnv env = HubEnv.tunedAtT1(home);
		env.catalog(T2, NEW_RULE);
		assertTrue(env.hub.recheckCatalog());
		String id1 = env.request();

		env.catalog(T3, NEW_RULE, NEWER_RULE);
		assertFalse(env.hub.recheckCatalog(), "id1 is still pending");
		assertEquals(id1, env.request());

		// custom.yaml 還是 id1 送出的 T2 內容
		env.answer(id1, "ok");
		env.sync();
		assertTrue(env.turnedOff("last-good.yaml", NEW_RULE));
		assertFalse(env.turnedOff("last-good.yaml", NEWER_RULE));
		assertTrue(env.hub.recheckCatalog(), "T3 needs its own request");
		String id2 = env.request();
		assertNotEquals(id1, id2);
		assertFalse(env.hub.recheckCatalog(), "id2 is still pending");
		assertFalse(env.service.inSync());

		env.answer(id2, "ok");
		env.sync();
		assertFalse(env.hub.recheckCatalog(), "confirmed");
		assertTrue(env.service.inSync());
		assertTrue(env.turnedOff("last-good.yaml", NEWER_RULE));
		assertFalse(env.hub.recheckCatalog(), "already done");
		assertEquals(id2, env.request());
	}

	@Test
	void startWritesTheSlot(@TempDir Path home) throws Exception {
		HubEnv env = HubEnv.tunedAtT1(home);
		Path slot = env.wafDir.resolve("hub-slot");
		env.hub.start();
		assertEquals("0\n", Files.readString(slot));

		// 每 5 分鐘的 tick 也補寫，並檢查規則目錄
		Files.delete(slot);
		String before = env.request();
		env.catalog(T2, NEW_RULE);
		env.hub.tick();
		assertEquals("0\n", Files.readString(slot));
		assertNotEquals(before, env.request());
	}
}
