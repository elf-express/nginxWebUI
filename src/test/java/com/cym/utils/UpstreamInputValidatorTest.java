package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;

import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/**
 * E-581：upstream 節點數值欄位的嚴格檢查。hutool 會把 "80abc" 靜默轉成 80、把 "abc" 轉成 null，
 * 所以後台必須在轉型前檢查原始 JSON。
 */
class UpstreamInputValidatorTest {

	private static String check(String json) {
		return UpstreamInputValidator.firstInvalidNumericField(JSONUtil.parseObj(json));
	}

	private static String portString(String port) {
		JSONObject obj = new JSONObject();
		obj.set("port", port);
		return UpstreamInputValidator.firstInvalidNumericField(obj);
	}

	@Test
	void rejectsInvalidPortStrings() {
		for (String bad : new String[] { "80abc", "abc", "", "0", "65536", "-1", "+80", "80.5", "80.0", " 80" }) {
			assertEquals("port", portString(bad), "port=\"" + bad + "\"");
		}
	}

	@Test
	void rejectsInvalidPortNumbers() {
		assertEquals("port", check("{\"port\":0}"));
		assertEquals("port", check("{\"port\":65536}"));
		assertEquals("port", check("{\"port\":80.5}"));
		// 最終審查 Minor 4：BigDecimal 的 toString() 會把 80e0、80. 印成 "80"，不能靠字面值判斷
		assertEquals("port", check("{\"port\":80e0}"));
		assertEquals("port", check("{\"port\":80.}"));
		assertEquals("weight", check("{\"port\":80,\"weight\":1e0}"));
	}

	@Test
	void rejectsMissingOrNullPort() {
		assertEquals("port", check("{\"port\":null}"));
		assertEquals("port", check("{}"));
		JSONObject explicitNull = JSONUtil.parseObj("{\"port\":null}", false);
		assertEquals("port", UpstreamInputValidator.firstInvalidNumericField(explicitNull));
	}

	@Test
	void acceptsValidPorts() {
		for (String ok : new String[] { "80", "1", "65535" }) {
			assertNull(portString(ok), "port=\"" + ok + "\"");
		}
		assertNull(check("{\"port\":80}"));
		assertNull(check("{\"port\":1}"));
		assertNull(check("{\"port\":65535}"));
	}

	@Test
	void reportsFirstInvalidOptionalField() {
		assertEquals("weight", check("{\"port\":\"80\",\"weight\":\"1x\"}"));
		assertEquals("failTimeout", check("{\"port\":\"80\",\"failTimeout\":\"2147483648\"}"));
		assertEquals("maxConns", check("{\"port\":\"80\",\"maxConns\":-1}"));
	}

	@Test
	void acceptsEmptyOrInRangeOptionalFields() {
		String[] keys = { "weight", "maxFails", "maxConns", "failTimeout" };
		String[] values = { "\"\"", "null", "\"0\"", "0", "2147483647" };
		for (String key : keys) {
			for (String value : values) {
				String json = "{\"port\":\"80\",\"" + key + "\":" + value + "}";
				assertNull(check(json), json);
				assertNull(UpstreamInputValidator.firstInvalidNumericField(JSONUtil.parseObj(json, false)), json);
			}
		}
		assertNull(check("{\"port\":\"80\"}"));
	}

	@Test
	void beanVersionChecksRanges() {
		for (Integer bad : new Integer[] { 70000, 0, -1, null }) {
			UpstreamServer server = new UpstreamServer();
			server.setPort(bad);
			assertEquals("port", UpstreamInputValidator.firstInvalidNumericField(server), "port=" + bad);
		}
		UpstreamServer negativeWeight = new UpstreamServer();
		negativeWeight.setPort(8080);
		negativeWeight.setWeight(-1);
		assertEquals("weight", UpstreamInputValidator.firstInvalidNumericField(negativeWeight));

		UpstreamServer ok = new UpstreamServer();
		ok.setPort(8080);
		assertNull(UpstreamInputValidator.firstInvalidNumericField(ok));
	}

	// ---- E-586：字串欄位的正規化與白名單 ----

	private static String repeat(char c, int n) {
		return String.valueOf(c).repeat(n);
	}

	private static Upstream upstreamNamed(String name) {
		Upstream upstream = new Upstream();
		upstream.setName(name);
		return upstream;
	}

	private static UpstreamServer node(String server, String status, String param) {
		UpstreamServer s = new UpstreamServer();
		s.setServer(server);
		s.setStatus(status);
		s.setParam(param);
		return s;
	}

	private static String nameCheck(String name) {
		return UpstreamInputValidator.firstInvalidTextField(upstreamNamed(name), false);
	}

	private static String tacticsCheck(String tactics) {
		Upstream upstream = upstreamNamed("web");
		upstream.setTactics(tactics);
		return UpstreamInputValidator.firstInvalidTextField(upstream, false);
	}

	private static String paramCheck(String param) {
		return UpstreamInputValidator.firstInvalidTextField(node("10.0.0.1", null, param));
	}

	private static String statusCheck(String status) {
		return UpstreamInputValidator.firstInvalidTextField(node("10.0.0.1", status, null));
	}

	private static String serverCheck(String server) {
		return UpstreamInputValidator.firstInvalidTextField(node(server, null, null));
	}

	@Test
	void normalizeTrimsOnlyLeadingAndTrailingSpacesFromName() {
		Upstream spaced = upstreamNamed(" web_1 ");
		UpstreamInputValidator.normalize(spaced);
		assertEquals("web_1", spaced.getName());

		Upstream controls = upstreamNamed("\tweb_1\n");
		UpstreamInputValidator.normalize(controls);
		assertEquals("\tweb_1\n", controls.getName());
	}

	@Test
	void normalizeCollapsesSpacesInParamButKeepsOtherWhitespace() {
		UpstreamServer tab = node("10.0.0.1", null, "\tdown");
		UpstreamInputValidator.normalize(tab);
		assertEquals("\tdown", tab.getParam());

		UpstreamServer spaced = node("10.0.0.1", null, " weight=5   resolve ");
		UpstreamInputValidator.normalize(spaced);
		assertEquals("weight=5 resolve", spaced.getParam());

		UpstreamServer blank = node("10.0.0.1", null, "   ");
		UpstreamInputValidator.normalize(blank);
		assertEquals("", blank.getParam());
	}

	@Test
	void normalizeTurnsAnEmptyStatusIntoNoneAndLeavesNullAlone() {
		UpstreamServer empty = node("10.0.0.1", "", null);
		UpstreamInputValidator.normalize(empty);
		assertEquals("none", empty.getStatus());

		UpstreamServer missing = node("10.0.0.1", null, null);
		UpstreamInputValidator.normalize(missing);
		assertNull(missing.getStatus());
		assertNull(missing.getParam());
	}

	@Test
	void normalizeDescrConvertsCrlfToLf() {
		assertEquals("a\nb", UpstreamInputValidator.normalizeDescr("a\r\nb"));
		assertNull(UpstreamInputValidator.normalizeDescr(null));

		Upstream upstream = upstreamNamed("web");
		upstream.setDescr("a\r\nb");
		UpstreamInputValidator.normalize(upstream);
		assertEquals("a\nb", upstream.getDescr());
	}

	@Test
	void rejectsInvalidParams() {
		for (String bad : new String[] { "down;\nproxy_pass http://evil;#", "x;y", "A=1", "a=$b", "a\tb", "\tdown", "down\n",
				"down\t", "\u0000down", "a=b%c", repeat('a', 256) }) {
			assertEquals("param", paramCheck(bad), "param=\"" + bad + "\"");
		}
	}

	@Test
	void acceptsValidParams() {
		for (String ok : new String[] { "slow_start=30s resolve", "route=a+b,c", "", null }) {
			assertNull(paramCheck(ok), "param=\"" + ok + "\"");
		}
	}

	@Test
	void statusOnlyAcceptsThreeValues() {
		for (String bad : new String[] { "down; x", "DOWN", "up" }) {
			assertEquals("status", statusCheck(bad), "status=\"" + bad + "\"");
		}
		for (String ok : new String[] { "none", "down", "backup", null }) {
			assertNull(statusCheck(ok), "status=\"" + ok + "\"");
		}
	}

	@Test
	void serverRejectsStructuralCharacters() {
		for (String bad : new String[] { "1.1.1.1;", "a b", "", null, "unix:/tmp/s", "fe80::1%eth0" }) {
			assertEquals("server", serverCheck(bad), "server=\"" + bad + "\"");
		}
		for (String ok : new String[] { "10.0.0.1", "::1", "[::1]", "api.example.com" }) {
			assertNull(serverCheck(ok), "server=\"" + ok + "\"");
		}
	}

	@Test
	void nameRejectsPathSpaceAndStructuralCharacters() {
		for (String bad : new String[] { "../x", "a b", "a;b", "a\nb", "\tweb", "web\n", "\u0000web", "", repeat('a', 256) }) {
			assertEquals("name", nameCheck(bad), "name=\"" + bad + "\"");
		}
		for (String ok : new String[] { "web-1", "web_1", "後端一" }) {
			assertNull(nameCheck(ok), "name=\"" + ok + "\"");
		}
	}

	@Test
	void tacticsOnlyAcceptsTheFrontendValues() {
		for (String bad : new String[] { "ip_hash;\nserver evil", "hash" }) {
			assertEquals("tactics", tacticsCheck(bad), "tactics=\"" + bad + "\"");
		}
		for (String ok : new String[] { "", "sticky", "ip_hash", "least_conn", "least_time", "fair", "url_hash", null }) {
			assertNull(tacticsCheck(ok), "tactics=\"" + ok + "\"");
		}
	}

	@Test
	void descrAllowsNewlinesTabsAndBracesButNoOtherControlCharacters() {
		for (String ok : new String[] { "a\nb", "a; b {", "a\tb", "", null }) {
			assertTrue(UpstreamInputValidator.isValidDescr(ok), "descr=\"" + ok + "\"");
		}
		for (String bad : new String[] { "a\rb", "a\u0000b", "a\u007fb", repeat('a', 1001) }) {
			assertFalse(UpstreamInputValidator.isValidDescr(bad), "descr length " + bad.length());
		}
	}

	@Test
	void upstreamDescrIsCheckedThroughTheTextFieldCheck() {
		Upstream upstream = upstreamNamed("web");
		upstream.setDescr("a\rb");
		assertEquals("descr", UpstreamInputValidator.firstInvalidTextField(upstream, false));
	}

	@Test
	void partialModeSkipsNullFieldsButNotAnEmptyName() {
		assertNull(UpstreamInputValidator.firstInvalidTextField(new Upstream(), true));
		assertEquals("name", UpstreamInputValidator.firstInvalidTextField(upstreamNamed(""), true));
		assertEquals("name", UpstreamInputValidator.firstInvalidTextField(new Upstream(), false));
	}
}
