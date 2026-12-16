package com.cym.ext;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;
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
}
