package com.cym.ext;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;
import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.model.Upstream;
import cn.hutool.core.convert.ConvertException;
import cn.hutool.json.JSONUtil;

/** Pin Hutool's conversions independently of the import guard. */
class AsycPackBindingTest {
	private AsycPack bind(String json) {
		return JSONUtil.toBean(JSONUtil.parseObj(json), AsycPack.class);
	}

	@Test
	void unsupportedShapesThrow() {
		for (String value : new String[] {"[1]", "[\"x\"]", "\"x\"", "5"}) {
			assertThrows(RuntimeException.class, () -> bind("{\"upstreamList\":" + value + "}"), value);
		}
	}

	@Test
	void malformedBasicListFailsDuringBinding() {
		var raw = JSONUtil.parseObj("{\"basicList\":\"x\"}");
		assertThrows(ConvertException.class, () -> JSONUtil.toBean(raw, AsycPack.class));
	}

	@Test
	void emptyAndDecimalProxyTypesLoseTheirOriginalForm() {
		var rows = bind("""
			{"upstreamList":[{"proxyType":""},{"proxyType":1.0}]}
			""").getUpstreamList();
		assertNull(rows.get(0).getProxyType());
		assertEquals(1, rows.get(1).getProxyType());
	}

	@Test
	void malformedRowsCanBindToEmptyBeansOrNull() {
		var rows = bind("{\"upstreamList\":[\"\",[1],null]}").getUpstreamList();
		assertEquals(3, rows.size());
		for (Upstream row : rows.subList(0, 2)) {
			assertNotNull(row);
			assertNull(row.getName());
			assertNull(row.getProxyType());
			assertEquals("legacy", row.getConfigMode());
			assertNull(row.getId());
		}
		assertNull(rows.get(2));
	}

	@Test
	void stringsCanClearAListAndObjectsBecomeSingleRows() {
		assertTrue(bind("{\"upstreamList\":\"\"}").getUpstreamList().isEmpty());
		assertTrue(bind("{\"upstreamList\":\"[]\"}").getUpstreamList().isEmpty());
		var rows = bind("{\"upstreamList\":{\"name\":\"a\"}}").getUpstreamList();
		assertEquals(1, rows.size());
		assertEquals("a", rows.get(0).getName());
	}

	@Test
	void aliasesBindInInputOrderButCaseOnlyChangesAreIgnored() {
		assertNull(bind("{\"UpstreamList\":[]}").getUpstreamList());
		var pack = bind("""
			{"upstream_list":[{"NAME":"ignored","proxy_type":1}],
			 "upstreamServerList":[{"port_":80,"max_fails":2}]}
			""");
		assertNull(pack.getUpstreamList().get(0).getName());
		assertEquals(1, pack.getUpstreamList().get(0).getProxyType());
		assertEquals(80, pack.getUpstreamServerList().get(0).getPort());
		assertEquals(2, pack.getUpstreamServerList().get(0).getMaxFails());
		assertTrue(bind("{\"upstreamList\":[{}],\"upstream_list\":[]}").getUpstreamList().isEmpty());
		assertTrue(bind("{\"upstream_list\":[{}],\"upstreamList\":[]}").getUpstreamList().isEmpty());
	}

	@Test
	void invalidNumbersCanBindAsNullOrLoseTheirSuffix() {
		var pack = bind("""
			{"upstreamList":[{"proxyType":"abc"}],"upstreamServerList":[{"port":"80abc"}]}
			""");
		assertNull(pack.getUpstreamList().get(0).getProxyType());
		assertEquals(80, pack.getUpstreamServerList().get(0).getPort());
	}

	@Test
	void checkedRowsRetainTheirOrderAndValues() {
		var raw = JSONUtil.parseObj("""
			{"upstreamList":[{"name":"one","proxyType":"1"},{"name":"two","proxyType":0}],
			 "upstreamServerList":[{"server":"a","port":80},{"server":"b","port":"81"}]}
			""");
		assertNull(com.cym.utils.UpstreamPackValidator.checkRaw(raw));
		var pack = JSONUtil.toBean(raw, AsycPack.class);
		var upstreams = raw.getJSONArray("upstreamList");
		var servers = raw.getJSONArray("upstreamServerList");
		assertEquals(upstreams.size(), pack.getUpstreamList().size());
		assertEquals(servers.size(), pack.getUpstreamServerList().size());
		for (int i = 0; i < upstreams.size(); i++) {
			assertNotNull(pack.getUpstreamList().get(i));
			assertEquals(upstreams.getJSONObject(i).getInt("proxyType"), pack.getUpstreamList().get(i).getProxyType());
		}
		for (int i = 0; i < servers.size(); i++) {
			assertNotNull(pack.getUpstreamServerList().get(i));
			assertEquals(servers.getJSONObject(i).getInt("port"), pack.getUpstreamServerList().get(i).getPort());
		}
	}

	/** E-644: the shapes ServerPackValidator.checkRaw has to stop, because binding hides them. */
	@Test
	void serverAndLocationStringsClearTheListAndObjectsBecomeSingleRows() {
		for (String value : new String[] {"\"\"", "\"[]\""}) {
			assertTrue(bind("{\"serverList\":" + value + "}").getServerList().isEmpty(), value);
			assertTrue(bind("{\"locationList\":" + value + "}").getLocationList().isEmpty(), value);
		}
		var servers = bind("{\"serverList\":{\"id\":\"1\"}}").getServerList();
		assertEquals(1, servers.size());
		assertEquals("1", servers.get(0).getId());
		var locations = bind("{\"locationList\":{\"id\":\"1\"}}").getLocationList();
		assertEquals(1, locations.size());
		assertEquals("1", locations.get(0).getId());
	}

	@Test
	void serverAndLocationEmptyStringRowsBecomeEmptyBeansAndNullStaysNull() {
		var servers = bind("{\"serverList\":[\"\",null]}").getServerList();
		assertEquals(2, servers.size());
		assertNotNull(servers.get(0));
		assertNull(servers.get(0).getId());
		assertNull(servers.get(0).getListen());
		assertNull(servers.get(1));
		var locations = bind("{\"locationList\":[\"\",null]}").getLocationList();
		assertEquals(2, locations.size());
		assertNotNull(locations.get(0));
		assertNull(locations.get(0).getId());
		assertNull(locations.get(0).getPath());
		assertNull(locations.get(1));
	}

	@Test
	void serverAndLocationNumberRowsThrow() {
		assertThrows(ConvertException.class, () -> bind("{\"serverList\":[1]}"));
		assertThrows(ConvertException.class, () -> bind("{\"locationList\":[1]}"));
	}

	@Test
	void serverAndLocationAliasesFillTheOfficialFields() {
		var pack = bind("""
			{"server_list":[{"id":"9","server_name":"a.test"}],
			 "location_list":[{"id":"8","return_url":"https://b.test/"}]}
			""");
		assertEquals(1, pack.getServerList().size());
		assertEquals("a.test", pack.getServerList().get(0).getServerName());
		assertEquals(1, pack.getLocationList().size());
		assertEquals("https://b.test/", pack.getLocationList().get(0).getReturnUrl());
	}

	@Test
	void serverAndLocationRowsKeepLengthAndOrder() {
		var pack = bind("""
			{"serverList":[{"id":"3"},{"id":"1"},{"id":"2"}],"locationList":[{"id":"6"},{"id":"4"}]}
			""");
		assertEquals(java.util.List.of("3", "1", "2"), pack.getServerList().stream().map(Server::getId).toList());
		assertEquals(java.util.List.of("6", "4"), pack.getLocationList().stream().map(Location::getId).toList());
	}
}
