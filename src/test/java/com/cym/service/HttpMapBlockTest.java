package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Http;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.utils.Condition;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.NginxBlockCodec;

import cn.hutool.core.util.ReflectUtil;

class HttpMapBlockTest {
	private MemorySqlHelper sql;
	private HttpService https;

	@BeforeEach
	void setUp() {
		sql = new MemorySqlHelper();
		https = new HttpService();
		ReflectUtil.setFieldValue(https, "sqlHelper", sql);
	}

	@Test
	void codecAcceptsSingleMapBlockAndRejectsOtherShapes() {
		String body = "\n    default 0;\n    ~*bot 1; # crawler\n    \"a{b}\" 2;\n";
		assertEquals(body, NginxBlockCodec.parseSingleBlock("map $http_user_agent $is_bot {" + body + "}", "http-map").getBody());
		assertEquals("is_bot", NginxBlockCodec.mapOutputVariable("map $http_user_agent $is_bot"));

		assertCode("WRONG_CONTEXT", "server { listen 80; }");
		assertCode("WRONG_CONTEXT", "geo $remote_addr $x { default 0; }");
		assertCode("WRONG_CONTEXT", "map $a $b { inner { x 1; } }");
		assertCode("INVALID_NAME", "map $a { default 0; }");
		assertCode("INVALID_NAME", "map $a b { default 0; }");
		assertCode("INVALID_NAME", "map $a $b/c { default 0; }");
		assertNull(NginxBlockCodec.mapOutputVariable("upstream api"));
	}

	@Test
	void saveMapStoresVerbatimBodyInBlockMode() {
		String raw = "\r\n    default upgrade; # keep\r\n    '' close;\r\n";
		Http saved = https.saveMap(null, " map $http_upgrade $connection_upgrade ", raw);
		Http reloaded = sql.findById(saved.getId(), Http.class);

		assertTrue(reloaded.isBlockMode());
		assertTrue(reloaded.isMapEntry());
		assertEquals("map $http_upgrade $connection_upgrade", reloaded.getName());
		assertEquals(raw, reloaded.getRawContent());
		assertNull(reloaded.getValue());
		assertTrue(reloaded.getEnable());
	}

	@Test
	void systemVariablesAreReserved() {
		for (String variable : new String[] { "nwu_allowlist", "blocked_asn", "geo_block_global", "geo_deny_abc" }) {
			HttpService.MapConflictException ex = assertThrows(HttpService.MapConflictException.class,
					() -> https.saveMap(null, "map $remote_addr $" + variable, "default 0;"));
			assertEquals("reserved", ex.getKind());
			assertEquals(variable, ex.getVariable());
		}
		assertTrue(sql.findAll(Http.class).isEmpty());
	}

	@Test
	void duplicateResultVariableIsRejectedAcrossBlockAndLegacyMaps() {
		legacyMap("$host $site_tier {\r\n    default low;\r\n}\r\n");
		Http block = https.saveMap(null, "map $uri $is_api", "default 0;");

		HttpService.MapConflictException legacyClash = assertThrows(HttpService.MapConflictException.class,
				() -> https.saveMap(null, "map $remote_addr $site_tier", "default x;"));
		assertEquals("duplicate", legacyClash.getKind());
		assertThrows(HttpService.MapConflictException.class, () -> https.saveMap(null, "map $args $is_api", "default 1;"));

		Http edited = https.saveMap(block.getId(), "map $request_uri $is_api", "default 2;");
		assertEquals(block.getId(), edited.getId());
		assertEquals("default 2;", sql.findById(block.getId(), Http.class).getRawContent());
	}

	@Test
	void legacyMapConvertsInPlaceKeepingSeqAndEnable() {
		Http legacy = legacyMap("$host $site_tier {\n    default low;\n}\n");
		legacy.setEnable(false);

		Http converted = https.saveMap(legacy.getId(), "map $host $site_tier", "\n    default high;\n");

		assertEquals(legacy.getId(), converted.getId());
		assertEquals(Long.valueOf(7L), converted.getSeq());
		assertFalse(converted.getEnable());
		assertTrue(converted.isBlockMode());
		assertEquals(1, sql.findAll(Http.class).size());
	}

	@Test
	void editingANonMapRowThroughTheMapEditorIsRejected() {
		Http gzip = new Http("gzip", "on", 1L);
		sql.insertOrUpdate(gzip);
		assertThrows(IllegalArgumentException.class, () -> https.saveMap(gzip.getId(), "map $a $b", "default 0;"));
		assertEquals("gzip", sql.findById(gzip.getId(), Http.class).getName());
	}

	@Test
	void webSocketWizardKeepsUserMapsAndAddsItsOwnOnce() {
		Http custom = legacyMap("$host $site_tier {\n    default low;\n}\n");
		String customValue = custom.getValue();

		assertTrue(https.ensureConnectionUpgradeMap());
		assertFalse(https.ensureConnectionUpgradeMap());

		assertEquals(customValue, sql.findById(custom.getId(), Http.class).getValue());
		List<Http> maps = https.findMaps();
		assertEquals(2, maps.size());
		assertEquals(1, maps.stream().filter(m -> "connection_upgrade".equals(HttpService.mapOutputVariable(m))).count());
	}

	@Test
	void webSocketWizardRecognisesAnExistingLegacyConnectionUpgradeMap() {
		legacyMap("$http_upgrade $connection_upgrade {\r\n    default upgrade;\r\n    '' close;\r\n}\r\n");
		assertFalse(https.ensureConnectionUpgradeMap());
		assertEquals(1, sql.findAll(Http.class).size());
	}

	@Test
	void legacyHeaderWithBracedVariableIsParsedBraceAware() {
		Http legacy = legacyMap("${http_host}_x $e494_host {\n    default 0;\n}\n");
		assertEquals("map ${http_host}_x $e494_host", HttpService.legacyMapHeader(legacy.getValue()));
		assertEquals("e494_host", HttpService.mapOutputVariable(legacy));
		assertThrows(HttpService.MapConflictException.class, () -> https.saveMap(null, "map $uri $e494_host", "default 1;"));
	}

	@Test
	void wizardCannotTargetAnExistingMapById() {
		Http block = https.saveMap(null, "map $uri $e494_keep", "default 0;");
		Http forged = new Http();
		forged.setId(block.getId());
		forged.setName("map");
		forged.setValue("$x $y { default 1; }");
		forged.setUnit("");
		https.setAll(new ArrayList<>(List.of(forged)));

		Http kept = sql.findById(block.getId(), Http.class);
		assertTrue(kept.isBlockMode());
		assertEquals("default 0;", kept.getRawContent());
		assertNotEquals(block.getId(), forged.getId());
	}

	@Test
	void importedBlockMapsAreFilteredLikeSaves() {
		Http good = blockRow("map $uri $e494_ok", "default 0;");
		Http invalid = blockRow("server", "listen 80;");
		Http reserved = blockRow("map $remote_addr $nwu_allowlist", "default 0;");
		Http duplicate = blockRow("map $args $e494_ok", "default 1;");
		Http legacy = new Http("gzip", "on", 1L);

		List<Http> accepted = HttpService.filterImportedMaps(List.of(good, invalid, reserved, duplicate, legacy));
		assertEquals(List.of(good, legacy), accepted);
	}

	@Test
	void importedBlockMapLosesToALaterLegacyMapWithTheSameVariable() {
		Http block = blockRow("map $uri $e494_same", "default 0;");
		Http legacy = new Http("map", "$host $e494_same {\n    default 1;\n}\n", 2L);

		assertEquals(List.of(legacy), HttpService.filterImportedMaps(List.of(block, legacy)));
	}

	private static Http blockRow(String header, String body) {
		Http http = new Http();
		http.setName(header);
		http.setRawContent(body);
		http.setConfigMode("block");
		return http;
	}

	@Test
	void groupedLegacyMapsStillCountForConflictsAndTheWizard() {
		Http grouped = new Http("map", "$http_upgrade $connection_upgrade {\n    default upgrade;\n}\n", 4L, "headers");
		sql.insertOrUpdate(grouped);

		assertFalse(https.ensureConnectionUpgradeMap());
		assertThrows(HttpService.MapConflictException.class,
				() -> https.saveMap(null, "map $http_upgrade $connection_upgrade", "default close;"));
		assertEquals(1, sql.findAll(Http.class).size());
	}

	@Test
	void setAllNoLongerOverwritesMapsByName() {
		Http custom = legacyMap("$host $site_tier {\n    default low;\n}\n");
		Http keepalive = new Http("keepalive_timeout", "60s", 1L);
		sql.insertOrUpdate(keepalive);

		Http map = new Http();
		map.setName("map");
		map.setValue("$uri $other {\n default 0;\n}\n");
		map.setUnit("");
		Http timeout = new Http();
		timeout.setName("keepalive_timeout");
		timeout.setValue("75");
		timeout.setUnit("s");
		timeout.setConfigMode("block");
		timeout.setRawContent("injected;");
		https.setAll(new ArrayList<>(List.of(map, timeout)));

		assertEquals("$host $site_tier {\n    default low;\n}\n", sql.findById(custom.getId(), Http.class).getValue());
		assertNotEquals(custom.getId(), map.getId());
		assertEquals(keepalive.getId(), timeout.getId());
		assertEquals("75s", sql.findById(keepalive.getId(), Http.class).getValue());
		assertFalse(sql.findById(keepalive.getId(), Http.class).isBlockMode());
		assertNull(sql.findById(keepalive.getId(), Http.class).getRawContent());
	}

	@Test
	void groupedLegacyMapsStayInTheirParameterGroup() {
		Http asn = new Http("map", "$geoip2_data_asn $blocked_asn { default 0; }", 3L, "geoip");
		sql.insertOrUpdate(asn);
		assertFalse(asn.isMapEntry());
		assertTrue(https.findMaps().isEmpty());
	}

	private Http legacyMap(String value) {
		Http http = new Http("map", value, 7L);
		http.setEnable(true);
		sql.insertOrUpdate(http);
		return http;
	}

	private static void assertCode(String code, String text) {
		NginxBlockCodec.BlockException ex = assertThrows(NginxBlockCodec.BlockException.class,
				() -> NginxBlockCodec.parseSingleBlock(text, "http-map"));
		assertEquals(code, ex.getCode(), text);
	}

	/** Small in-memory SqlHelper for HttpService. */
	private static class MemorySqlHelper extends SqlHelper {
		private final Map<Class<?>, LinkedHashMap<String, Object>> rows = new LinkedHashMap<>();
		private long nextId = 1;

		@Override public String insertOrUpdate(Object object) {
			String id = (String) ReflectUtil.getFieldValue(object, "id");
			if (id == null) {
				id = Long.toString(nextId++);
				ReflectUtil.setFieldValue(object, "id", id);
			}
			rows.computeIfAbsent(object.getClass(), ignored -> new LinkedHashMap<>()).put(id, object);
			return id;
		}

		@Override @SuppressWarnings("unchecked") public <T> T findById(String id, Class<T> type) {
			return (T) rows.getOrDefault(type, new LinkedHashMap<>()).get(id);
		}

		@Override @SuppressWarnings("unchecked") public <T> List<T> findAll(Sort sort, Class<T> type) {
			return new ArrayList<>((List<T>) rows.getOrDefault(type, new LinkedHashMap<>()).values().stream().toList());
		}

		@Override public <T> List<T> findAll(Class<T> type) { return findAll((Sort) null, type); }

		@Override public <T> List<T> findListByQuery(ConditionWrapper conditions, Sort sort, Class<T> type) {
			return findAll(sort, type).stream().filter(row -> matches(row, conditions)).toList();
		}

		@Override public <T> T findOneByQuery(ConditionWrapper conditions, Class<T> type) {
			return findListByQuery(conditions, null, type).stream().findFirst().orElse(null);
		}

		private boolean matches(Object row, ConditionWrapper wrapper) {
			if (wrapper == null) return true;
			@SuppressWarnings("unchecked") List<Object> conditions = (List<Object>) ReflectUtil.getFieldValue(wrapper, "list");
			for (Object item : conditions) {
				if (!(item instanceof Condition condition)) continue;
				Object actual = ReflectUtil.getFieldValue(row, condition.getColumn());
				if ("=".equals(condition.getOperation()) && !java.util.Objects.equals(actual, condition.getValue())) return false;
			}
			return true;
		}
	}
}
