package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;
import org.slf4j.helpers.MessageFormatter;

import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.bean.BeanUtil;
import cn.hutool.json.JSONUtil;

/** E-611: startup scan of stored upstream rows is read-only and lists invalid rows on one line each. */
class UpstreamDataScanTest {
	private static final String TAIL = "; edit it on the Upstream page";

	/** Counts every write entry point; insertAll is not overridden by InMemorySqlHelper. */
	static class CountingSqlHelper extends InMemorySqlHelper {
		int writes;

		@Override
		public String insert(Object object) {
			writes++;
			return super.insert(object);
		}

		@Override
		public <T> void insertAll(List<T> list) {
			writes++;
		}

		@Override
		public String insertOrUpdate(Object object) {
			writes++;
			return super.insertOrUpdate(object);
		}

		@Override
		public void updateById(Object object) {
			writes++;
			super.updateById(object);
		}

		@Override
		public void updateAllColumnById(Object object) {
			writes++;
			super.updateAllColumnById(object);
		}

		@Override
		public void deleteById(String id, Class<?> type) {
			writes++;
			super.deleteById(id, type);
		}

		@Override
		public void deleteByQuery(ConditionWrapper conditions, Class<?> type) {
			writes++;
			super.deleteByQuery(conditions, type);
		}
	}

	private CountingSqlHelper db;
	private Upstream u1;
	private Upstream u2;
	private Upstream u4;
	private Upstream u5;
	private Upstream b1;
	private Upstream b2;
	private Upstream u7;
	private UpstreamServer s3;
	private UpstreamServer s4;
	private UpstreamServer s5;
	private UpstreamServer s6;

	private static Upstream upstream(String id, String name, Integer proxyType) {
		Upstream u = new Upstream();
		u.setId(id);
		u.setName(name);
		u.setProxyType(proxyType);
		return u;
	}

	private static UpstreamServer node(String id, String parent, String server, Integer port, String status) {
		UpstreamServer s = new UpstreamServer();
		s.setId(id);
		s.setUpstreamId(parent);
		s.setServer(server);
		s.setPort(port);
		s.setStatus(status);
		return s;
	}

	@BeforeEach
	void seed() {
		db = new CountingSqlHelper();
		u1 = upstream("u1", "api", 0);
		u1.setDescr("line1\r\nline2");
		u2 = upstream("u2", null, 0);
		u4 = upstream("u4", "old", null);
		u5 = upstream("u5", "x", 2);
		b1 = upstream("b1", "blk", 0);
		b1.setConfigMode("block");
		b1.setRawContent("server 10.0.0.1:80");
		b2 = upstream("b2", "blk2", 0);
		b2.setConfigMode("block");
		b2.setRawContent(null);
		s3 = node("s3", "u1", null, 80, "none");
		s4 = node("s4", "nope", "10.0.0.1", 70000, "none");
		s5 = node("s5", "u2", "10.0.0.1", 80, "bad");
		s6 = node("s6", "u1", "10.0.0.1", 80, "");
		s6.setParam("  weight=2   max_fails=3  ");
		// Valid once normalized, so it adds no line, but a mutating scan would rewrite its name.
		u7 = upstream("u7", "  padded  ", 0);
		for (Upstream u : List.of(u1, u2, u4, u5, b1, b2, u7)) {
			db.insertOrUpdate(u);
		}
		for (UpstreamServer s : List.of(s3, s4, s5, s6)) {
			db.insertOrUpdate(s);
		}
		db.writes = 0;
	}

	/** Every field of every stored row, nulls kept, including those inherited from BaseModel. */
	private static List<Map<String, Object>> snapshot(SqlHelper helper) {
		List<Map<String, Object>> rows = new ArrayList<>();
		for (Upstream u : helper.findAll(Upstream.class)) {
			rows.add(BeanUtil.beanToMap(u, false, false));
		}
		for (UpstreamServer s : helper.findAll(UpstreamServer.class)) {
			rows.add(BeanUtil.beanToMap(s, false, false));
		}
		return rows;
	}

	private static List<String> expected() {
		return List.of(
				"Invalid upstream data: upstream null (id=u2) field name" + TAIL,
				"Invalid upstream data: upstream \"old\" (id=u4) field proxyType" + TAIL,
				"Invalid upstream data: upstream \"x\" (id=u5) field proxyType" + TAIL,
				"Invalid upstream data: upstream \"blk\" (id=b1) field rawContent" + TAIL,
				"Invalid upstream data: upstream \"api\" server null:80 (id=s3) field server" + TAIL,
				"Invalid upstream data: upstream (missing) server \"10.0.0.1\":70000 (id=s4) field port" + TAIL,
				"Invalid upstream data: upstream null server \"10.0.0.1\":80 (id=s5) field status" + TAIL);
	}

	private static final java.util.Set<String> LEVELS = java.util.Set.of("trace", "debug", "info", "warn", "error");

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
	void listsInvalidRowsWithoutMutation() {
		List<Map<String, Object>> before = snapshot(db);
		assertTrue(before.get(0).containsKey("id"));
		assertTrue(before.stream().anyMatch(row -> row.containsKey("descr") && row.get("descr") == null));
		assertEquals(11, before.size());

		List<String> lines = UpstreamDataScan.run(db);

		assertEquals(expected(), lines);
		assertEquals("", s6.getStatus());
		assertNull(b2.getRawContent());
		assertNull(u4.getProxyType());
		assertNull(u2.getName());
		assertEquals("none", s3.getStatus());
		assertEquals("  padded  ", u7.getName());
		assertEquals("line1\r\nline2", u1.getDescr());
		assertEquals("  weight=2   max_fails=3  ", s6.getParam());
		assertEquals(before, snapshot(db));
		assertEquals(0, db.writes);
	}

	@Test
	void quotesControlCharacters() {
		CountingSqlHelper other = new CountingSqlHelper();
		Upstream weird = upstream("u\n9", "a\nb", 0);
		// proxyType stays valid so the scan reaches normalize() before it fails on the name.
		weird.setDescr("x\r\ny");
		other.insertOrUpdate(weird);
		other.writes = 0;
		List<Map<String, Object>> before = snapshot(other);

		List<String> lines = UpstreamDataScan.run(other);

		assertEquals(1, lines.size());
		assertFalse(lines.get(0).contains("\n"));
		assertFalse(lines.get(0).contains("\r"));
		assertTrue(lines.get(0).contains(JSONUtil.quote("a\nb")));
		assertTrue(lines.get(0).contains("id=" + JSONUtil.quote("u\n9")));
		assertEquals("a\nb", weird.getName());
		assertEquals(before, snapshot(other));
		assertEquals(0, other.writes);
	}

	@Test
	void quotesCarriageReturnAndLineSeparator() {
		CountingSqlHelper other = new CountingSqlHelper();
		Upstream cr = upstream("c1", "c\rd", 0);
		// proxyType is valid so the scan reaches normalize() before it fails on the name.
		cr.setDescr("p\u2028q");
		Upstream ls = upstream("l1", "e\u2028f", 0);
		other.insertOrUpdate(cr);
		other.insertOrUpdate(ls);
		other.writes = 0;
		List<Map<String, Object>> before = snapshot(other);

		List<String> lines = UpstreamDataScan.run(other);

		assertEquals(2, lines.size());
		for (String line : lines) {
			assertFalse(line.contains("\r"));
			assertFalse(line.contains("\u2028"));
		}
		assertTrue(lines.stream().anyMatch(l -> l.contains(JSONUtil.quote("c\rd"))));
		assertTrue(lines.stream().anyMatch(l -> l.contains(JSONUtil.quote("e\u2028f"))));
		assertEquals(before, snapshot(other));
		assertEquals(0, other.writes);
	}

	@Test
	void reportsSameRowsOnEveryRun() {
		List<String> first = new ArrayList<>();
		List<String> second = new ArrayList<>();
		List<Map<String, Object>> before = snapshot(db);

		assertEquals(7, UpstreamDataScan.report(db, capture(first)));
		assertEquals(7, UpstreamDataScan.report(db, capture(second)));

		List<String> want = new ArrayList<>();
		expected().forEach(line -> want.add("warn: " + line));
		want.add("info: Upstream data check: 7 invalid row(s)");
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

		assertEquals(-1, UpstreamDataScan.report(failing, capture(out)));

		assertEquals(1, out.size());
		assertTrue(out.get(0).startsWith("warn: Upstream data check failed: "));
		assertFalse(out.get(0).contains("\n"));
		assertFalse(out.get(0).contains("\r"));
	}
}
