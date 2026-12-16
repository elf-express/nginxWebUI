package com.cym.utils;

import static com.cym.utils.UpstreamPackValidator.*;
import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;
import com.cym.ext.AsycPack;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import cn.hutool.json.JSONUtil;

class UpstreamPackValidatorTest {
	private static final String UP = "upstreamList";
	private static final String NODE = "upstreamServerList";
	private static final String API = "{\"name\":\"api\",\"proxyType\":0}";
	private static final String SERVER = "{\"server\":\"10.0.0.1\",\"port\":80}";

	private String pack(String upstreams, String servers) {
		return "{\"upstreamList\":[" + upstreams + "],\"upstreamServerList\":[" + servers + "]}";
	}

	private Rejection raw(String json) {
		var object = JSONUtil.parseObj(json);
		String before = object.toString();
		var result = checkRaw(object);
		assertEquals(before, object.toString());
		return result;
	}

	private AsycPack bind(String json) {
		var object = JSONUtil.parseObj(json);
		assertNull(checkRaw(object), json);
		return JSONUtil.toBean(object, AsycPack.class);
	}

	@Test
	void acceptsOldBackupAndIgnoresUnwrittenSection() {
		assertNull(checkBeans(bind(pack("{\"id\":\"old-upstream\",\"name\":\"old_api\",\"proxyType\":0}", ""))));
		assertNull(checkBeans(bind("{\"upstreamServerList\":[{\"server\":\"\"}]}")));
		for (String key : new String[]{"", "\"upstreamList\":null,"}) {
			var object = JSONUtil.parseObj("{" + key + "\"upstreamServerList\":\"x\"}");
			assertNull(checkRaw(object));
			assertThrows(RuntimeException.class, () -> JSONUtil.toBean(object, AsycPack.class));
		}
	}

	@Test
	void rejectsListAliasesBeforeShapeAndInInputOrder() {
		var bad = new Rejection(UP, null, null);
		for (String key : new String[]{"upstream_list", "UPSTREAM_LIST", "upstream__list"}) {
			assertEquals(bad, raw("{\"" + key + "\":[]}"));
		}
		assertEquals(bad, raw("{\"upstreamList\":[],\"upstream_list\":[]}"));
		assertEquals(bad, raw("{\"upstream_list\":[],\"upstreamList\":[]}"));
		assertEquals(new Rejection(NODE, null, null), raw("{\"upstream_server_list\":[]}"));
		assertEquals(new Rejection(NODE, null, null), raw("{\"upstreamList\":5,\"upstream_server_list\":[],\"upstream_list\":[]}"));
		assertNull(raw("{\"basic_list\":[],\"upstreamList\":[{\"proxyType\":0,\"NAME\":1,\"foo\":0}],\"upstreamServerList\":[]}"));
	}

	@Test
	void requiresBothArraysBeforeInspectingRows() {
		for (String value : new String[]{"\"\"", "\"[]\"", "\"x\"", "5", "{\"name\":\"a\"}"}) {
			assertEquals(new Rejection(UP, null, null), raw("{\"upstreamList\":" + value + "}"));
		}
		var bad = new Rejection(NODE, null, null);
		assertEquals(bad, raw("{\"upstreamList\":[]}"));
		assertEquals(bad, raw("{\"upstreamList\":[1]}"));
		for (String value : new String[]{"null", "\"\"", "{}"}) {
			assertEquals(bad, raw("{\"upstreamList\":[],\"upstreamServerList\":" + value + "}"));
		}
	}

	@Test
	void requiresObjectRows() {
		for (String value : new String[]{"1", "\"x\"", "\"\"", "null", "[1]"}) {
			assertEquals(new Rejection(UP, 2, "name"), raw(pack(API + "," + value, "")));
			assertEquals(new Rejection(NODE, 1, "port"), raw(pack("", value)));
		}
	}

	@Test
	void aliasesPrecedeNumbersAndReportOnlyCanonicalNames() {
		assertEquals(new Rejection(UP, 1, "proxyType"), raw(pack("{\"proxy_type\":0}", "")));
		assertEquals(new Rejection(UP, 1, "proxyType"), raw(pack("{\"proxyType\":0,\"proxy_type\":\"abc\"}", "")));
		assertEquals(new Rejection(UP, 1, "configMode"), raw(pack("{\"proxyType\":0,\"config_mode\":\"block\"}", "")));
		assertEquals(new Rejection(NODE, 1, "maxFails"), raw(pack("", "{\"port\":0,\"max_fails\":1,\"upstream_id\":1}")));
		assertEquals(new Rejection(NODE, 1, "port"), raw(pack("", "{\"port_\":80}")));
	}

	@Test
	void checksOriginalProxyTypeBeforeNodeNumbers() {
		assertNull(raw(pack("{\"name\":\"api\"}", SERVER)));
		for (String value : new String[]{"null", "\"\"", "0", "\"1\"", "\"001\""}) {
			assertNull(raw(pack("{\"proxyType\":" + value + "}", "")));
		}
		for (String value : new String[]{"2", "\"abc\"", "1.0", "1e0", "true", "\" 1\"", "\"+1\""}) {
			assertEquals(new Rejection(UP, 1, "proxyType"), raw(pack("{\"proxyType\":" + value + "}", "{\"port\":0}")), value);
		}
	}

	@Test
	void checksOriginalNodeNumbersBeforeBeanFields() {
		assertEquals(new Rejection(NODE, 2, "port"), raw(pack("{\"proxyType\":0}", SERVER + ",{\"port\":\"80abc\"}")));
		var bad = new Rejection(NODE, 1, "port");
		assertEquals(bad, raw(pack("", "{}")));
		for (String value : new String[]{"null", "\"\"", "\"80e0\"", "80.0", "0", "65536"}) {
			assertEquals(bad, raw(pack("", "{\"port\":" + value + ",\"weight\":-1}")));
		}
		assertNull(raw(pack("", "{\"port\":80,\"server\":\"10.0.0.1\",\"weight\":\"\"}")));
		for (String value : new String[]{"-1", "\"1.5\""}) {
			assertEquals(new Rejection(NODE, 1, "weight"), raw(pack("", "{\"port\":80,\"server\":\"10.0.0.1\",\"weight\":" + value + "}")));
		}
	}

	@Test
	void normalizesLegacyRowsInPlaceAndPreservesNulls() {
		var pack = bind("""
			{"upstreamList":[{"proxyType":0,"name":" api ","descr":"a\\r\\nb","tactics":null},
			                 {"proxyType":0,"name":"b","descr":null,"tactics":""},
			                 {"proxyType":0,"name":"c","descr":""}],
			 "upstreamServerList":[{"port":80,"server":"10.0.0.1","status":"","param":"max_fails=1  backup"},
			                       {"port":80,"server":"10.0.0.1","status":null}]}
			""");
		assertNull(checkBeans(pack));
		var api = pack.getUpstreamList().get(0);
		assertEquals("api", api.getName());
		assertNull(api.getTactics());
		assertEquals("a\nb", api.getDescr());
		var server = pack.getUpstreamServerList().get(0);
		assertEquals("none", server.getStatus());
		assertEquals("max_fails=1 backup", server.getParam());
		assertNull(pack.getUpstreamServerList().get(1).getStatus());
	}

	@Test
	void rejectsLegacyFieldsBeforeNodeText() {
		for (String row : new String[]{"{\"proxyType\":0}", "{\"proxyType\":0,\"name\":null}", "{\"proxyType\":0,\"name\":\"\"}",
				"{\"proxyType\":0,\"name\":\"a {} server { listen 8888; } upstream b\"}"}) {
			assertEquals(new Rejection(UP, 1, "name"), checkBeans(bind(pack(row, "{\"port\":80}"))));
		}
		assertEquals(new Rejection(UP, 1, "tactics"), checkBeans(bind(pack("""
			{"proxyType":0,"name":"api","tactics":"hash $x"}
			""", ""))));
		assertEquals(new Rejection(UP, 1, "descr"), checkBeans(bind(pack("""
			{"proxyType":0,"name":"api","descr":"a\\u0000b"}
			""", ""))));
	}

	@Test
	void rejectsNodeFields() {
		for (String row : new String[]{"{\"port\":80}", "{\"port\":80,\"server\":null}", "{\"port\":80,\"server\":\"\"}", "{\"port\":80,\"server\":\"a b\"}"}) {
			assertEquals(new Rejection(NODE, 1, "server"), checkBeans(bind(pack(API, row))));
		}
		for (String field : new String[]{"status", "param"}) {
			String row = """
				{"port":80,"server":"10.0.0.1","%s":"down;\\nproxy_pass http://evil;#"}
				""".formatted(field);
			assertEquals(new Rejection(NODE, 1, field), checkBeans(bind(pack(API, row))));
		}
	}

	@Test
	void secondUpstreamErrorPrecedesFirstServerError() {
		var pack = bind(pack(API + ",{\"name\":\"\"}", "{\"port\":80,\"server\":\"\"}"));
		assertEquals(new Rejection(UP, 2, "name"), checkBeans(pack));
	}

	@Test
	void preservesBlockContentWithoutProxyTypeAndIgnoresLegacyTactics() {
		String content = "\n    hash $remote_addr;\n    server backend:8080;\n";
		var pack = bind(pack("""
			{"name":"api","configMode":"block","tactics":"not-a-tactic","rawContent":%s}
			""".formatted(JSONUtil.quote(content)), ""));
		assertNull(checkBeans(pack));
		assertEquals(content, pack.getUpstreamList().get(0).getRawContent());
	}

	@Test
	void blockUsesCodecInsteadOfLegacyFields() {
		var pack = bind(pack("""
			{"proxyType":0,"name":" api ","configMode":"block","tactics":"not-a-tactic","rawContent":null}
			""", ""));
		assertNull(checkBeans(pack));
		assertEquals("api", pack.getUpstreamList().get(0).getName());
		assertEquals("", pack.getUpstreamList().get(0).getRawContent());
		String block = "{\"proxyType\":0,\"configMode\":\"block\",\"name\":%s}";
		for (String name : new String[]{"null", "\"\"", "\"  \""}) {
			assertEquals(new Rejection(UP, 1, "name"), checkBeans(bind(pack(block.formatted(name), ""))));
		}
		for (String name : new String[]{"a/b", "a\\b", "a b", "a{"}) {
			assertEquals(new Rejection(UP, 1, "rawContent"), checkBeans(bind(pack(block.formatted(JSONUtil.quote(name)), ""))));
		}
		assertEquals(new Rejection(UP, 1, "rawContent"), checkBeans(bind(pack("""
			{"proxyType":0,"name":"api","configMode":"block","rawContent":"server a:1;\\n}\\nserver {\\n listen 9999;\\n}\\nupstream z {"}
			""", ""))));
	}

	@Test
	void storedRowsNeedProxyTypeAndNumbersComeFirst() {
		Upstream row = new Upstream();
		row.setName("api");
		assertNull(firstInvalidField(row, false));
		assertEquals("proxyType", firstInvalidField(row, true));
		row.setProxyType(2);
		assertEquals("proxyType", firstInvalidField(row, false));
		assertEquals("proxyType", firstInvalidField(row, true));
		row.setConfigMode("block");
		row.setName("  ");
		row.setRawContent("}");
		assertEquals("proxyType", firstInvalidField(row, false));
		assertEquals("port", firstInvalidField(new UpstreamServer()));
	}

	@Test
	void messagesUseOnlyCanonicalLocations() {
		MessageUtils messages = new MessageUtils() {
			@Override public String get(String key) {
				return key + (key.endsWith("ListInvalid") ? " {0}" : " {0} {1} {2}");
			}
		};
		assertEquals("exportStr.packUpstreamListInvalid upstreamList", message(messages, raw("{\"upstream_list\":[]}")));
		var rejection = checkBeans(bind(pack("{\"proxyType\":0,\"name\":\"<b>x</b>\"}", "")));
		assertEquals("exportStr.packUpstreamInvalid upstreamList 1 name", message(messages, rejection));
	}
}
