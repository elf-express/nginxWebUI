package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;
import org.slf4j.helpers.MessageFormatter;

import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.service.WafDatabaseFixture;

/**
 * E-615: legacy upstream rows whose proxy_type is NULL must survive the startup
 * {@code TableUtils.initTable} (no @InitValue backfill for that column) so the E-611 scan lists them,
 * while every other @InitValue column keeps its backfill and new rows still default proxyType to 0.
 * Runs on a real SQLite file through the production table/default-value code.
 */
class UpstreamProxyTypeNullScanTest {
	private static final String TAIL = "; edit it on the Upstream page";

	private WafDatabaseFixture db;

	@BeforeEach
	void open() throws Exception {
		db = WafDatabaseFixture.open();
		startup();
	}

	@AfterEach
	void close() {
		db.close();
	}

	/** The part of SqlHelper.start() that touches these tables: create/extend them and backfill @InitValue. */
	private void startup() throws Exception {
		db.tableUtils.initTable(Upstream.class);
		db.tableUtils.initTable(UpstreamServer.class);
	}

	/** Same legacy data set as the item 223 trial run; every @InitValue column but u4.proxy_type is set. */
	private void seedLegacyRows() throws Exception {
		db.execute("INSERT INTO upstream(id,name,proxy_type,monitor,config_mode,raw_content) VALUES"
				+ "('u1','api','0','0','legacy',NULL),"
				+ "('u2',NULL,'0','0','legacy',NULL),"
				+ "('u4','old',NULL,'0','legacy',NULL),"
				+ "('u5','x','2','0','legacy',NULL),"
				+ "('b1','blk','0','0','block','{'),"
				+ "('b2','blk2','0','0','block',NULL)");
		db.execute("INSERT INTO upstream_server(id,upstream_id,server,port,status,monitor_status,enable) VALUES"
				+ "('s1','u1','10.0.0.1','80','none','-1','1'),"
				+ "('s3','u1',NULL,'80','none','-1','1'),"
				+ "('s4','nope','10.0.0.1','70000','none','-1','1'),"
				+ "('s5','u2','10.0.0.1','80','bad','-1','1'),"
				+ "('s6','u1','10.0.0.1','80','','-1','1')");
	}

	private List<Map<String, Object>> rows() throws Exception {
		List<Map<String, Object>> all = new ArrayList<>(db.rows("SELECT * FROM upstream ORDER BY id"));
		all.addAll(db.rows("SELECT * FROM upstream_server ORDER BY id"));
		return all;
	}

	private Object proxyTypeOf(String id) throws Exception {
		return db.rows("SELECT proxy_type FROM upstream WHERE id = '" + id + "'").get(0).get("proxy_type");
	}

	private static List<String> expectedWarnings() {
		return List.of(
				"warn: Invalid upstream data: upstream null (id=u2) field name" + TAIL,
				"warn: Invalid upstream data: upstream \"old\" (id=u4) field proxyType" + TAIL,
				"warn: Invalid upstream data: upstream \"x\" (id=u5) field proxyType" + TAIL,
				"warn: Invalid upstream data: upstream \"blk\" (id=b1) field rawContent" + TAIL,
				"warn: Invalid upstream data: upstream \"api\" server null:80 (id=s3) field server" + TAIL,
				"warn: Invalid upstream data: upstream (missing) server \"10.0.0.1\":70000 (id=s4) field port" + TAIL,
				"warn: Invalid upstream data: upstream null server \"10.0.0.1\":80 (id=s5) field status" + TAIL);
	}

	@Test
	void restartKeepsNullProxyTypeAndScanListsIt() throws Exception {
		seedLegacyRows();
		List<Map<String, Object>> before = rows();
		assertNull(proxyTypeOf("u4"));

		for (int run = 1; run <= 2; run++) {
			startup();
			List<String> out = new ArrayList<>();

			int count = UpstreamDataScan.report(db.sqlHelper, capture(out));

			assertEquals(7, count, "run " + run + ": " + out);
			assertNull(proxyTypeOf("u4"), "run " + run + ": proxy_type was backfilled");
			List<String> warnings = new ArrayList<>(out.subList(0, out.size() - 1));
			assertEquals(sorted(expectedWarnings()), sorted(warnings), "run " + run);
			assertEquals("info: Upstream data check: 7 invalid row(s)", out.get(out.size() - 1));
			assertEquals(before, rows(), "run " + run + ": rows changed");
		}
	}

	@Test
	void otherInitValueColumnsAreStillBackfilled() throws Exception {
		db.execute("INSERT INTO upstream(id,name,proxy_type,monitor) VALUES('u9','legacy',NULL,NULL)");
		db.execute("INSERT INTO upstream_server(id,upstream_id,server,port,status,monitor_status,enable)"
				+ " VALUES('s9','u9','10.0.0.9','80',NULL,NULL,NULL)");

		startup();

		Map<String, Object> upstream = db.rows("SELECT proxy_type, monitor FROM upstream WHERE id = 'u9'").get(0);
		assertNull(upstream.get("proxy_type"));
		assertEquals("0", String.valueOf(upstream.get("monitor")));
		Map<String, Object> server = db
				.rows("SELECT status, monitor_status, enable FROM upstream_server WHERE id = 's9'").get(0);
		assertEquals("none", String.valueOf(server.get("status")));
		assertEquals("-1", String.valueOf(server.get("monitor_status")));
		assertEquals("1", String.valueOf(server.get("enable")));
	}

	@Test
	void newRowsWithoutProxyTypeStillStoreZero() throws Exception {
		Upstream single = new Upstream();
		single.setName("added");
		String singleId = db.sqlHelper.insertOrUpdate(single);
		Upstream imported = new Upstream();
		imported.setId("imp1");
		imported.setName("imported");
		db.sqlHelper.insertAll(List.of(imported));

		assertEquals("0", String.valueOf(proxyTypeOf(singleId)));
		assertEquals("0", String.valueOf(proxyTypeOf("imp1")));
		assertEquals(Integer.valueOf(0), db.sqlHelper.findById(singleId, Upstream.class).getProxyType());
		assertTrue(db.sqlHelper.findById("imp1", Upstream.class).getMonitor() == 0);
	}

	private static List<String> sorted(List<String> lines) {
		List<String> copy = new ArrayList<>(lines);
		copy.sort(null);
		return copy;
	}

	private static Logger capture(List<String> out) {
		return (Logger) java.lang.reflect.Proxy.newProxyInstance(Logger.class.getClassLoader(),
				new Class<?>[] { Logger.class }, (proxy, method, args) -> {
					String level = method.getName();
					if (java.util.Set.of("trace", "debug", "info", "warn", "error").contains(level) && args != null
							&& args[0] instanceof String pattern) {
						Object[] params = args.length > 1 && args[1] instanceof Object[] arr ? arr
								: java.util.Arrays.copyOfRange(args, 1, args.length);
						out.add(level + ": " + MessageFormatter.arrayFormat(pattern, params).getMessage());
						return null;
					}
					if (method.getReturnType() == boolean.class) {
						return true;
					}
					return null;
				});
	}
}
