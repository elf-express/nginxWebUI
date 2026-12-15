package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import org.junit.jupiter.api.Test;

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
}
