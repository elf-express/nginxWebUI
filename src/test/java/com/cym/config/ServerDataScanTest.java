package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;
import org.slf4j.helpers.MessageFormatter;

import com.cym.config.UpstreamDataScanTest.CountingSqlHelper;
import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.bean.BeanUtil;

/** E-628: startup scan of stored server and location rows is read-only and lists invalid rows on one line each. */
class ServerDataScanTest {
	private static final String TAIL = " is invalid; edit it on the Reverse Proxy page";
	private static final Set<String> LEVELS = Set.of("trace", "debug", "info", "warn", "error");

	private CountingSqlHelper db;

	@BeforeEach
	void seed() {
		db = new CountingSqlHelper();
	}

	private static Server server(String id, String name, String listen) {
		Server s = new Server();
		s.setId(id);
		s.setServerName(name);
		s.setListen(listen);
		s.setProxyType(0);
		return s;
	}

	private static Location location(String id, String serverId, String path, String value) {
		Location l = new Location();
		l.setId(id);
		l.setServerId(serverId);
		l.setPath(path);
		l.setValue(value);
		return l;
	}

	private void put(Object... rows) {
		for (Object row : rows) {
			db.insertOrUpdate(row);
		}
		db.writes = 0;
	}

	/** Every field of every stored row, nulls kept; copied so a later mutation cannot hide itself. */
	private static List<Map<String, Object>> snapshot(SqlHelper helper) {
		List<Map<String, Object>> rows = new ArrayList<>();
		for (Server s : helper.findAll(Server.class)) {
			rows.add(BeanUtil.beanToMap(s, false, false));
		}
		for (Location l : helper.findAll(Location.class)) {
			rows.add(BeanUtil.beanToMap(l, false, false));
		}
		return rows;
	}

	/** Captures the fully formatted text of every trace/debug/info/warn/error call. */
	private static Logger capture(List<String> out) {
		return (Logger) java.lang.reflect.Proxy.newProxyInstance(Logger.class.getClassLoader(),
				new Class<?>[] { Logger.class }, (proxy, method, args) -> {
					String level = method.getName();
					if (LEVELS.contains(level) && args != null) {
						int i = args[0] instanceof org.slf4j.Marker ? 1 : 0;
						if (args[i] instanceof String pattern) {
							Object[] params = args.length > i + 1 && args[i + 1] instanceof Object[] arr ? arr
									: java.util.Arrays.copyOfRange(args, i + 1, args.length);
							out.add(level + ": " + MessageFormatter.arrayFormat(pattern, params).getMessage());
						}
						return null;
					}
					if (method.getReturnType() == boolean.class) {
						return level.startsWith("is") && level.endsWith("Enabled");
					}
					return null;
				});
	}

	@Test
	void listsInvalidServerWithoutValue() {
		put(server("s1", "a; b", "80"));
		List<Map<String, Object>> before = snapshot(db);

		List<String> lines = ServerDataScan.run(db);

		assertEquals(List.of("Server data check: server s1 field serverName" + TAIL), lines);
		assertFalse(lines.get(0).contains("a; b"));
		assertEquals(before, snapshot(db));
		assertEquals(0, db.writes);
	}

	@Test
	void listenLineForServerThatCannotGenerate() {
		put(server("s1", "ok.test", "1-5000"), server("s2", "ok.test", null), server("s3", "ok.test", "8080"));
		List<Map<String, Object>> before = snapshot(db);

		List<String> lines = ServerDataScan.run(db);

		assertEquals(List.of(
				"Server data check: server s1 listen cannot be generated; edit it on the Reverse Proxy page",
				"Server data check: server s2 listen cannot be generated; edit it on the Reverse Proxy page"), lines);
		assertEquals(before, snapshot(db));
		assertEquals(0, db.writes);
	}

	@Test
	void listenLineCarriesFirstInvalidField() {
		put(server("s1", "a; b", "1-5000"));
		List<Map<String, Object>> before = snapshot(db);
		List<String> out = new ArrayList<>();

		assertEquals(1, ServerDataScan.report(db, capture(out)));

		assertEquals(List.of(
				"warn: Server data check: server s1 listen cannot be generated, field serverName" + TAIL,
				"info: Server data check: 1 issue(s)"), out);
		for (String line : out) {
			assertFalse(line.contains("a; b"));
			assertFalse(line.contains("1-5000"));
		}
		assertEquals(before, snapshot(db));
		assertEquals(0, db.writes);
	}

	@Test
	void listsInvalidLocationWithServerId() {
		put(server("s1", "ok.test", "80"), location("L1", "s1", "/", "http://a; x"));
		List<Map<String, Object>> before = snapshot(db);

		List<String> lines = ServerDataScan.run(db);

		assertEquals(List.of("Server data check: location L1 of server s1 field value" + TAIL), lines);
		assertFalse(lines.get(0).contains("http://a; x"));
		assertEquals(before, snapshot(db));
		assertEquals(0, db.writes);
	}

	@Test
	void oneLinePerRowServersFirst() {
		Server bad = server("s1", "a; b", "80");
		bad.setPem("x; y");
		put(location("L1", "s2", "/", "http://a; x"), bad);

		assertEquals(List.of("Server data check: server s1 field serverName" + TAIL,
				"Server data check: location L1 of server s2 field value" + TAIL), ServerDataScan.run(db));
		assertEquals(0, db.writes);
	}

	@Test
	void rewriteListenHostOnlyWhenActive() {
		Server active = server("s1", "ok.test", "80");
		active.setSsl(1);
		active.setRewrite(1);
		active.setRewriteListen("[zz]:80");
		put(active);

		assertEquals(List.of("Server data check: server s1 listen cannot be generated, field rewriteListen" + TAIL), ServerDataScan.run(db));

		active.setSsl(0);
		db.insertOrUpdate(active);
		db.writes = 0;

		assertEquals(List.of(), ServerDataScan.run(db));
		assertEquals(0, db.writes);
	}

	@Test
	void brokenRedirectPortAndPortZeroCannotBeGenerated() {
		Server redirect = server("s1", "ok.test", "443");
		redirect.setSsl(1);
		redirect.setRewrite(1);
		redirect.setRewriteListen("000080");
		put(redirect, server("s2", "ok.test", "0-10"));
		List<Map<String, Object>> before = snapshot(db);

		assertEquals(List.of(
				"Server data check: server s1 listen cannot be generated; edit it on the Reverse Proxy page",
				"Server data check: server s2 listen cannot be generated; edit it on the Reverse Proxy page"), ServerDataScan.run(db));
		assertEquals(before, snapshot(db));
		assertEquals(0, db.writes);

		redirect.setRewriteListen("80");
		put(redirect, server("s2", "ok.test", "1-10"));
		assertEquals(List.of(), ServerDataScan.run(db));
	}

	@Test
	void storedDescrIsChecked() {
		Server s = server("s1", "ok.test", "80");
		s.setDescr("a\u0000b");
		Location l = location("L1", "s1", "/", "http://a");
		l.setDescr("x".repeat(1500));
		put(s, l);

		assertEquals(List.of("Server data check: server s1 field descr" + TAIL,
				"Server data check: location L1 of server s1 field descr" + TAIL), ServerDataScan.run(db));
		assertEquals(0, db.writes);
	}

	@Test
	void quotesUnusualIds() {
		put(server("a b", "a; b", "80"), location("L1", null, "/", "http://a; x"));

		List<String> lines = ServerDataScan.run(db);

		assertEquals(2, lines.size());
		assertEquals("Server data check: server \"a b\" field id" + TAIL, lines.get(0));
		assertEquals("Server data check: location L1 of server null field value" + TAIL, lines.get(1));
		assertEquals(0, db.writes);
	}

	@Test
	void quotesControlCharactersInIds() {
		// server 的 id 含換行，不符合 ^[0-9A-Za-z_-]{1,64}$，所以不合格欄位是 id
		put(server("s\n9", "ok.test", "80"), location("L\r1", "s\n9", "/", "http://a; x"));
		List<Map<String, Object>> before = snapshot(db);

		List<String> lines = ServerDataScan.run(db);

		assertEquals(List.of("Server data check: server \"s\\n9\" field id" + TAIL,
				"Server data check: location \"L\\r1\" of server \"s\\n9\" field value" + TAIL), lines);
		for (String line : lines) {
			assertFalse(line.contains("\n"));
			assertFalse(line.contains("\r"));
		}
		assertEquals(before, snapshot(db));
		assertEquals(0, db.writes);
	}

	@Test
	void legalAndLenientValuesAreNotListed() {
		Server regex = server("s1", "waf-skip.test ~^waf\\d+\\.test$", "80");
		Server comma = server("s2", "ok.test", "80,");
		Server range = server("s3", "ok.test", "1-10");
		Server v6 = server("s4", "ok.test", "[::1]:8443");
		// 正規化前後不同的合格資料：掃描若順手正規化，snapshot 會不同
		Server padded = server("s5", "  a.test   b.test  ", "80");
		padded.setDescr("line1\r\nline2");
		put(regex, comma, range, v6, padded, location("L1", "s1", "~ ^/api/(v1|v2)/", "http://a"));
		List<Map<String, Object>> before = snapshot(db);

		assertEquals(List.of(), ServerDataScan.run(db));
		assertEquals(before, snapshot(db));
		assertEquals(0, db.writes);
	}

	@Test
	void cleanDataReportsZero() {
		put(server("s1", "ok.test", "80"), location("L1", "s1", "/", "http://a"));
		List<String> out = new ArrayList<>();

		assertEquals(0, ServerDataScan.report(db, capture(out)));

		assertEquals(List.of("info: Server data check: 0 issue(s)"), out);
		assertEquals(0, db.writes);
	}

	@Test
	void reportLogsWarningsThenSummary() {
		put(server("s1", "a; b", "80"), location("L1", "s1", "/", "http://a; x"));
		List<Map<String, Object>> before = snapshot(db);
		List<String> first = new ArrayList<>();
		List<String> second = new ArrayList<>();

		assertEquals(2, ServerDataScan.report(db, capture(first)));
		assertEquals(2, ServerDataScan.report(db, capture(second)));

		List<String> want = List.of("warn: Server data check: server s1 field serverName" + TAIL,
				"warn: Server data check: location L1 of server s1 field value" + TAIL,
				"info: Server data check: 2 issue(s)");
		assertEquals(want, first);
		assertEquals(want, second);
		assertEquals(before, snapshot(db));
		assertEquals(0, db.writes);
	}

	@Test
	void reportsReadFailureOnOneLine() {
		SqlHelper failing = new InMemorySqlHelper() {
			@Override
			public <T> List<T> findAll(Class<T> type) {
				throw new RuntimeException("x\ny");
			}
		};
		List<String> out = new ArrayList<>();

		assertEquals(-1, ServerDataScan.report(failing, capture(out)));

		assertEquals(1, out.size());
		assertTrue(out.get(0).startsWith("warn: Server data check failed"));
		assertFalse(out.get(0).contains("\n"));
		assertFalse(out.get(0).contains("\r"));
	}
}
