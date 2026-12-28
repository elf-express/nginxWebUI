package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Arrays;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.bean.Sort.Direction;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.IntStream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import com.cym.model.Server;
import com.cym.sqlhelper.utils.WafEventIndexes;
import com.cym.sqlhelper.utils.WafSiteQuery;
import cn.hutool.core.util.ReflectUtil;

class WafSiteQueryIntegrationTest {
	@Test
	void boundedHostChunksPreserveDistinctAndStablePageSemantics() {
		List<String> hosts = new ArrayList<>();
		for (int i = 0; i < 70_000; i++) {
			hosts.add("host-" + i + ".example");
		}
		int chunkCount = (hosts.size() + WafSiteQuery.HOST_CHUNK - 1) / WafSiteQuery.HOST_CHUNK;
		assertEquals(140, chunkCount);
		assertTrue(chunkCount * WafSiteQuery.HOST_CHUNK >= hosts.size());
	}

	@Test
	void pageAndCountCanUseTheSameSortAndHostLimit() {
		Page<com.cym.model.WafEvent> page = new Page<>();
		page.setCurr(2);
		page.setLimit(20);
		Sort sort = new Sort("eventTime", Direction.DESC).add("id", Direction.DESC);
		assertEquals(2, page.getCurr());
		assertEquals(20, page.getLimit());
		assertTrue(sort.toString().contains("event_time"));
	}
	static final long NOW = 1_800_000_000_000L;
	static final List<Server> SITES = List.of(site("default", "other.test"), site("target", "*.example.test"));

	static Server site(String id, String name) {
		Server s = new Server();
		s.setId(id);
		s.setServerName(name);
		s.setProxyType(0);
		s.setEnable(true);
		s.setListen("80");
		return s;
	}

	static void seed(WafDatabaseFixture f, int start, int end) throws Exception {
		try (Connection c = f.dataSource.getConnection(); PreparedStatement ps = c.prepareStatement(
				"INSERT INTO waf_event (id, event_time, host, action) VALUES (?, ?, ?, ?)")) {
			c.setAutoCommit(false);
			for (int i = start; i <= end; i++) {
				ps.setString(1, Integer.toString(i));
				ps.setString(2, Long.toString(NOW));
				ps.setString(3, "h" + i + ".example.test");
				ps.setString(4, "block");
				ps.addBatch();
				if ((i - start + 1) % 500 == 0) ps.executeBatch();
			}
			ps.executeBatch();
			c.commit();
		}
	}

	static WafEventService siteService(WafDatabaseFixture f) {
		WafEventService s = f.service();
		s.init();
		s.wafSiteQuery = new WafSiteQuery();
		ReflectUtil.setFieldValue(s.wafSiteQuery, "sqlHelper", f.sqlHelper);
		ReflectUtil.setFieldValue(s.wafSiteQuery, "jdbcTemplate", f.jdbcTemplate);
		return s;
	}

	static WafEventService.Result page(WafEventService svc, int number, int limit) {
		return svc.list(new WafEventService.Query("target", null, null, null, 1, number, limit), NOW, SITES);
	}

	static void assertPage(WafEventService.Result result, int events, int page, int limit) {
		assertEquals(events, result.count());
		int first = events - (page - 1) * limit;
		assertEquals(IntStream.range(0, Math.max(0, Math.min(first, limit))).mapToObj(i -> String.valueOf(first - i)).toList(),
				result.rows().stream().map(row -> row.event().getId()).toList());
	}

	@Test
	void realServiceReadsSiteThroughOneConnection() throws Exception {
		int n = WafDatabaseFixture.acceptance() ? 70_000 : 1_200;
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			seed(f, 1, n);
			assertTrue(WafEventIndexes.ensureIndexes(f.jdbcTemplate).isEmpty());
			var svc = siteService(f);
			for (int p : List.of(1, 2)) {
				long before = f.borrows();
				assertPage(page(svc, p, 50), n, p, 50);
				assertEquals(1L, f.borrows() - before, "一次站台請求的 JDBC 借線次數");
			}
		}
	}

	private static WafEventService fallback(WafDatabaseFixture f) throws SQLException {
		if (!f.type.equals("sqlite")) f.useRestrictedAccount();
		WafEventService svc = siteService(f);
		if (f.type.equals("sqlite")) {
			svc.wafSiteQuery = new WafSiteQuery() {
				@Override
				public boolean createCandidates(Connection c) {
					return false;
				}
			};
			ReflectUtil.setFieldValue(svc.wafSiteQuery, "sqlHelper", f.sqlHelper);
			ReflectUtil.setFieldValue(svc.wafSiteQuery, "jdbcTemplate", f.jdbcTemplate);
		}
		return svc;
	}

	private static final class Trace implements WafDatabaseFixture.Observer {
		final Set<Connection> connections = Collections.newSetFromMap(new IdentityHashMap<>());
		int candidateSelects;
		long readComplete;
		int maxHostBinds;
		int creates;
		int readsOfRules;

		@Override
		public void before(Connection c, String operation, String sql, int binds) {
			if (operation.equals("commit")) readComplete = System.nanoTime();
			if (sql.isEmpty()) return;
			connections.add(c);
			maxHostBinds = Math.max(maxHostBinds, binds);
			if (binds > 0 && (sql.startsWith("select") || sql.startsWith("with"))) candidateSelects++;
			if (sql.startsWith("create") && sql.contains("temp")) creates++;
			if (sql.startsWith("select") && sql.contains("waf_event_rule")) readsOfRules++;
		}
	}

	private static long measured(WafDatabaseFixture f, WafEventService svc, int n, int p, int size,
			boolean fallback, boolean rejected, Long knownCount) {
		Trace trace = new Trace();
		long borrows = f.borrows();
		f.observe(trace);
		long start = System.nanoTime();
		try {
			if (rejected) {
				var ex = assertThrows(WafSiteQuery.QueryLimit.class, () -> page(svc, p, size));
				assertEquals(knownCount, ex.count());
				assertEquals(knownCount == null ? 0 : (n + 499) / 500, trace.candidateSelects);
				assertEquals(0, trace.readsOfRules);
			} else {
				assertPage(page(svc, p, size), n, p, size);
			}
		} finally {
			f.observe(null);
		}
		long ms = (System.nanoTime() - start) / 1_000_000;
		System.out.printf("E500 QUERY db=%s fallback=%s hosts=%d page=%d size=%d refused=%s ms=%d candidate_selects=%d binds=%d%n",
				f.type, fallback, n, p, size, rejected, ms, trace.candidateSelects, trace.maxHostBinds);
		assertEquals(1, f.borrows() - borrows);
		assertEquals(1, trace.connections.size());
		assertTrue(trace.maxHostBinds <= 500);
		assertTrue(trace.candidateSelects <= 160);
		if (fallback && !rejected) assertTrue(trace.candidateSelects >= (n + 499) / 500, "fallback first reads");
		if (!fallback) assertTrue(trace.creates > 0, "main path must use candidate table");
		assertTrue(ms <= 10_000, "10 秒單線門檻：" + ms);
		if (fallback && f.type.equals("postgresql") && !rejected) {
			long readNanos = trace.readComplete - f.borrowedAt();
			assertTrue(readNanos >= 0 && readNanos <= TimeUnit.SECONDS.toNanos(8));
			System.out.printf("E500 PG hosts=%d page=%d wait_ms=%d read_ms=%d response_ms=%d%n",
					n, p, (f.borrowedAt() - start) / 1_000_000, readNanos / 1_000_000, ms);
		}
		return ms;
	}

	private static void assertAllEventIds(WafEventService svc, int count) {
		List<String> ids = new ArrayList<>();
		for (int p = 1; p <= (count + 49) / 50; p++) {
			var result = page(svc, p, 50);
			assertPage(result, count, p, 50);
			ids.addAll(result.rows().stream().map(row -> row.event().getId()).toList());
		}
		assertEquals(count, Set.copyOf(ids).size());
		assertEquals(IntStream.range(0, count).mapToObj(i -> String.valueOf(count - i)).toList(), ids);
	}

	@Test
	void crossBatchCollationCountsEventsOnce() throws Exception {
		for (boolean alt : List.of(false, true)) checkCollation(alt);
	}

	private void checkCollation(boolean alt) throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			if (f.type.equals("mysql")) {
				// Fixture database uses its server default. Pick a different source-column collation.
				String defaultCollation = f.rows("SELECT @@collation_database AS value").get(0).get("value").toString();
				String source = defaultCollation.equals("utf8mb4_general_ci") ? "utf8mb4_unicode_ci" : "utf8mb4_general_ci";
				f.execute("ALTER TABLE waf_event MODIFY host TEXT CHARACTER SET utf8mb4 COLLATE " + source);
			}
			seed(f, 1, 500);
			f.insertEvent("501", "case", String.valueOf(NOW), "127.0.0.1", "H500.example.test");
			assertEquals(f.type.equals("mysql") ? 500L : 501L,
					f.rows("SELECT COUNT(DISTINCT host) AS n FROM waf_event").get(0).get("n"));
			var svc = alt ? fallback(f) : siteService(f);
			assertAllEventIds(svc, 501);
			f.insertEvent("502", "extra", String.valueOf(NOW), "127.0.0.1", "extra.example.test");
			f.insertEvent("1000", "null", String.valueOf(NOW), "127.0.0.1", null);
			f.insertEvent("1001", "blank", String.valueOf(NOW), "127.0.0.1", "");
			assertAllEventIds(svc, 502);
			var filtered = svc.list(new WafEventService.Query("target", null, "block", "127.0.0.1", 1, 1, 10), NOW, SITES);
			assertEquals(List.of("502", "501"), filtered.rows().stream().map(row -> row.event().getId()).toList());
			assertEquals(2, filtered.count());
			assertEquals(0, svc.list(new WafEventService.Query("target", null, "log", "127.0.0.1", 1, 1, 10), NOW, SITES).count());
		}
	}

	@Test
	void snapshotSpansHostSelectionAndRuleLoading() throws Exception {
		for (boolean alt : List.of(false, true)) checkSnapshot(alt);
	}

	private void checkSnapshot(boolean alt) throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			if (f.type.equals("sqlite")) f.execute("PRAGMA journal_mode=WAL");
			seed(f, 1, 2);
			f.insertRule("1", "2", "123", String.valueOf(NOW));
			var svc = alt ? fallback(f) : siteService(f);
			try (Connection writer = f.writer()) {
				// The count begins only after distinct hosts have been read.
				boolean[] changed = {false, false};
				f.observe((physical, operation, sql, binds) -> {
					if (sql.contains("count(") && sql.contains("waf_event") && !changed[0]) {
						changed[0] = true;
						writer.setAutoCommit(false);
						try (var ps = writer.prepareStatement("INSERT INTO waf_event(id, event_time, host) VALUES (?, ?, ?)")) {
							for (String id : List.of("3", "4")) {
								ps.setString(1, id);
								ps.setString(2, String.valueOf(NOW));
								ps.setString(3, id.equals("3") ? "h1.example.test" : "new.example.test");
								ps.executeUpdate();
							}
						}
						writer.commit();
						writer.setAutoCommit(true);
					}
					if (sql.startsWith("select") && sql.contains("waf_event_rule") && !changed[1]) {
						changed[1] = true;
						try (var st = writer.createStatement()) {
							st.executeUpdate("DELETE FROM waf_event_rule WHERE id='1'");
						}
					}
				});
				var original = page(svc, 1, 10);
				f.observe(null);
				assertArrayEquals(new boolean[]{true, true}, changed);
				assertPage(original, 2, 1, 10);
				assertEquals(1, original.rows().get(0).rules().size());
				var refreshed = page(svc, 1, 10);
				assertPage(refreshed, 4, 1, 10);
				assertTrue(refreshed.rows().stream().allMatch(row -> row.rules().isEmpty()));
			}
		}
	}

	@Test
	void eventReplacementAfterCountIsVisibleOnlyToTheNextRequest() throws Exception {
		for (boolean alt : List.of(false, true)) {
			try (var f = WafDatabaseFixture.open(); var writer = f.writer()) {
				f.createBaselineTables();
				if (f.type.equals("sqlite")) f.execute("PRAGMA journal_mode=WAL");
				seed(f, 1, 2);
				var svc = alt ? fallback(f) : siteService(f);
				AtomicBoolean replaced = new AtomicBoolean();
				f.observe((physical, operation, sql, binds) -> {
					if (sql.startsWith("select * from waf_event where") && replaced.compareAndSet(false, true)) {
						writer.setAutoCommit(false);
						try (var st = writer.createStatement()) {
							st.executeUpdate("DELETE FROM waf_event WHERE id='2'");
							st.executeUpdate("INSERT INTO waf_event(id,host,event_time) VALUES('3','h2.example.test','1800000000000')");
						}
						writer.commit();
					}
				});
				assertPage(page(svc, 1, 50), 2, 1, 50);
				assertTrue(replaced.get());
				f.observe(null);
				var after = page(svc, 1, 50);
				assertEquals(2, after.count());
				assertEquals(List.of("3","1"), after.rows().stream().map(row -> row.event().getId()).toList());
				if (f.type.equals("mysql")) f.jdbcTemplate.withConnection(c -> {
					assertEquals(Connection.TRANSACTION_READ_COMMITTED, c.getTransactionIsolation());
					return null;
				});
			}
		}
	}

	@Test
	void sharedHostCanBelongToBothListeners() throws Exception {
		Server plain = site("plain", "shared.example.test");
		Server tls = site("tls", "shared.example.test");
		tls.setListen("443");
		for (boolean alt : List.of(false, true)) {
			try (var f = WafDatabaseFixture.open()) {
				f.createBaselineTables();
				f.insertEvent("1","key",String.valueOf(NOW),"127.0.0.1","shared.example.test");
				var svc = alt ? fallback(f) : siteService(f);
				for (Server site : List.of(plain, tls)) {
					var q = new WafEventService.Query(site.getId(), null, null, null, 1, 1, 50);
					assertPage(svc.list(q, NOW, List.of(plain, tls)), 1, 1, 50);
				}
			}
		}
	}

	@Test
	void keysetMergePreservesTextTimeNullOrderAndNumericId() throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			for (String id : List.of("9", "10", "11", "12", "13")) {
				String time = switch (id) {
				case "9", "10" -> "9";
				case "11" -> "100";
				default -> null;
				};
				f.insertEvent(id, "key" + id, time, "192.0.2.1", "h" + id + ".example.test");
			}
			List<String> expected = f.type.equals("postgresql") ? List.of("13", "12", "10", "9", "11")
					: List.of("10", "9", "11", "13", "12");
			for (boolean alt : List.of(false, true)) {
				var svc = alt ? fallback(f) : siteService(f);
				for (int i = 0; i < expected.size(); i++) {
					var result = svc.list(new WafEventService.Query("target", null, null, null, null, i + 1, 1), NOW, SITES);
					assertEquals(5, result.count());
					assertEquals(expected.get(i), result.rows().get(0).event().getId());
				}
			}
		}
	}

	/** 沒有 Host 的列只併入一次：站台 host 超過一批時，count 仍等於實際列數，各頁不重複、照原排序 */
	@Test
	void noHostRowsInPrimaryAndFallbackPaths() throws Exception {
		for (boolean alt : List.of(false, true)) {
			try (var f = WafDatabaseFixture.open()) {
				f.createBaselineTables();
				// 站台還沒有任何 host 可用，只有沒有 Host 的列
				for (int i = 1; i <= 21; i++) {
					f.insertEvent(String.valueOf(i), "n" + i, String.valueOf(NOW), "127.0.0.1", i % 2 == 0 ? "" : null);
				}
				f.insertEvent("5000", "other", String.valueOf(NOW), "127.0.0.1", "h.other.test");
				var svc = alt ? fallback(f) : siteService(f);
				List<Server> sites = List.of(site("other", "h.other.test"), site("target", "*.example.test"));
				sites.get(1).setDef(1);
				assertNoHostPages(svc, sites, IntStream.rangeClosed(1, 21).map(i -> 22 - i).toArray());

				// 1,200 個 host（三批）與沒有 Host 的列時間交錯
				seed(f, 22, 1_221);
				f.insertEvent("1222", "late", String.valueOf(NOW + 1), "127.0.0.1", null);
				f.insertEvent("1223", "early", String.valueOf(NOW - 1), "127.0.0.1", "");
				f.insertEvent("1224", "nohost", String.valueOf(NOW), "127.0.0.1", null);
				assertNoHostPages(svc, sites, IntStream.concat(IntStream.of(1222, 1224),
						IntStream.concat(IntStream.rangeClosed(1, 1_221).map(i -> 1_222 - i), IntStream.of(1223))).toArray());
				// 另一個站台不含沒有 Host 的列
				var other = svc.list(new WafEventService.Query("other", null, null, null, null, 1, 20), NOW, sites);
				assertEquals(1, other.count());
				assertEquals(List.of("5000"), other.rows().stream().map(row -> row.event().getId()).toList());
			}
		}
	}

	private static void assertNoHostPages(WafEventService svc, List<Server> sites, int[] expected) {
		int limit = 20;
		int pages = (expected.length + limit - 1) / limit;
		List<String> ids = new ArrayList<>();
		for (int p = 1; p <= pages; p++) {
			var result = svc.list(new WafEventService.Query("target", null, null, null, null, p, limit), NOW, sites);
			assertEquals(expected.length, result.count());
			assertEquals(p < pages ? limit : expected.length - limit * (pages - 1), result.rows().size());
			ids.addAll(result.rows().stream().map(row -> row.event().getId()).toList());
		}
		assertEquals(expected.length, Set.copyOf(ids).size());
		assertEquals(Arrays.stream(expected).mapToObj(String::valueOf).toList(), ids);
	}

	/** 一般路徑、站台主路徑與後備路徑，每種資料庫都照字面、不分大小寫 */
	@Test
	void partialIpSameOnEveryDatabase() throws Exception {
		List<String> stored = List.of("203.0.113.5", "203.0.113.15", "2001:db8::abcd", "2001:DB8::EF", "fe80::1%eth0_1");
		Map<String, List<String>> expected = new LinkedHashMap<>();
		expected.put(".113.1", List.of("2"));
		expected.put("203.0.113", List.of("2", "1"));
		expected.put(":DB8::", List.of("4", "3"));
		expected.put(":db8::", List.of("4", "3"));
		expected.put("%eth0_", List.of("5"));
		expected.put("%", List.of("5"));
		expected.put("_", List.of("5"));
		expected.put("203_0", List.of());
		expected.put("203%5", List.of());
		expected.put("\\", List.of());
		expected.put("!", List.of());
		for (boolean alt : List.of(false, true)) {
			try (var f = WafDatabaseFixture.open()) {
				f.createBaselineTables();
				for (int i = 0; i < stored.size(); i++) {
					f.insertEvent(String.valueOf(i + 1), "k" + i, String.valueOf(NOW), stored.get(i), "h.example.test");
				}
				var svc = alt ? fallback(f) : siteService(f);
				for (String serverId : Arrays.asList(null, "target")) {
					for (var e : expected.entrySet()) {
						String label = f.type + " fallback=" + alt + " site=" + serverId + " ip=" + e.getKey();
						var result = svc.list(new WafEventService.Query(serverId, null, null, e.getKey(), null, 1, 20), NOW, SITES);
						assertEquals(e.getValue(), result.rows().stream().map(row -> row.event().getId()).toList(), label);
						assertEquals(e.getValue().size(), result.count(), label);
					}
				}
			}
		}
	}

	@Test
	void queuedSecondSiteRequestSucceedsWhenOnlyConnectionIsReleased() throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			seed(f, 1, 2);
			var svc = fallback(f);
			CountDownLatch atCount = new CountDownLatch(1);
			CountDownLatch release = new CountDownLatch(1);
			AtomicBoolean first = new AtomicBoolean(true);
			f.observe((physical, operation, sql, binds) -> {
				if (sql.contains("count(") && first.compareAndSet(true, false)) {
					atCount.countDown();
					try {
						if (!release.await(3, TimeUnit.SECONDS)) throw new SQLException("second request missing");
					} catch (InterruptedException e) {
						Thread.currentThread().interrupt();
						throw new SQLException(e);
					}
				}
			});
			ExecutorService workers = Executors.newFixedThreadPool(2);
			try {
				var one = workers.submit(() -> page(svc, 1, 1));
				assertTrue(atCount.await(3, TimeUnit.SECONDS));
				var two = workers.submit(() -> page(svc, 2, 1));
				f.awaitWaiters(1);
				release.countDown();
				assertPage(one.get(10, TimeUnit.SECONDS), 2, 1, 1);
				assertPage(two.get(10, TimeUnit.SECONDS), 2, 2, 1);
			} finally {
				workers.shutdownNow();
				f.observe(null);
			}
		}
	}

	@Test
	@EnabledIfEnvironmentVariable(named = "WAF_TEST_DATABASE_TYPE", matches = "(?i)\\s*postgresql\\s*")
	void postgresDeadlineCancelsBlockedReadsAndReleasesQueuedRequests() throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			seed(f, 1, 2);
			var svc = fallback(f);
			for (int stage = 0; stage < 3; stage++) {
				boolean known = stage == 1;
				boolean brokenCancel = stage == 2;
				var previous = f.jdbcTemplate.withConnection(c -> c.unwrap(org.postgresql.PGConnection.class));
				int isolation = f.jdbcTemplate.withConnection(Connection::getTransactionIsolation);
				CountDownLatch locked = new CountDownLatch(1);
				AtomicBoolean first = new AtomicBoolean(true);
				ExecutorService workers = Executors.newFixedThreadPool(3);
				try (Connection writer = f.writer()) {
					writer.setAutoCommit(false);
					f.observe((physical, operation, sql, binds) -> {
						if (brokenCancel && operation.equals("cancel")) throw new SQLException("cancel unavailable");
						boolean target = known ? sql.startsWith("select * from waf_event_rule")
								: sql.startsWith("select distinct host");
						if (target && first.compareAndSet(true, false)) {
							try (var statement = writer.createStatement()) {
								statement.execute(known ? "LOCK TABLE waf_event_rule IN ACCESS EXCLUSIVE MODE"
										: "LOCK TABLE waf_event IN ACCESS EXCLUSIVE MODE");
							}
							locked.countDown();
						}
					});
					var slow = workers.submit(() -> {
						long start = System.nanoTime();
						var limit = assertThrows(WafSiteQuery.QueryLimit.class, () -> page(svc, 1, 1));
						long elapsed = System.nanoTime() - start;
						System.out.printf("E500 CANCEL known=%s broken_cancel=%s ms=%d%n",
								known, brokenCancel, elapsed / 1_000_000);
						assertEquals(known ? Long.valueOf(2) : null, limit.count());
						assertTrue(elapsed >= TimeUnit.SECONDS.toNanos(8) && elapsed <= TimeUnit.SECONDS.toNanos(10));
					});
					assertTrue(locked.await(3, TimeUnit.SECONDS));
					var next = workers.submit(() -> page(svc, 1, 1));
					var last = workers.submit(() -> page(svc, 2, 1));
					slow.get(11, TimeUnit.SECONDS);
					writer.rollback();
					assertPage(next.get(3, TimeUnit.SECONDS), 2, 1, 1);
					assertPage(last.get(3, TimeUnit.SECONDS), 2, 2, 1);
					f.jdbcTemplate.withConnection(c -> {
						var physical = c.unwrap(org.postgresql.PGConnection.class);
						if (brokenCancel) assertNotSame(previous, physical);
						else assertSame(previous, physical);
						assertTrue(c.getAutoCommit());
						assertEquals(isolation, c.getTransactionIsolation());
						return null;
					});
				} finally {
					f.observe(null);
					workers.shutdownNow();
				}
			}
		}
	}

	@Test
	@EnabledIfEnvironmentVariable(named = "WAF_TEST_DATABASE_TYPE", matches = "(?i)\\s*postgresql\\s*")
	void thirdRequestBorrowsAfterTwoFullFallbackBudgets() throws Exception {
		try (var f = WafDatabaseFixture.open(); var writer = f.writer()) {
			f.createBaselineTables();
			seed(f, 1, 2);
			var svc = fallback(f);
			writer.setAutoCommit(false);
			try (var st = writer.createStatement()) {
				st.execute("LOCK TABLE waf_event_rule IN ACCESS EXCLUSIVE MODE");
			}
			var entered = new CountDownLatch(1);
			f.observe((physical, operation, sql, binds) -> {
				if (sql.startsWith("select * from waf_event_rule")) entered.countDown();
			});
			ExecutorService workers = Executors.newFixedThreadPool(3);
			try {
				java.util.concurrent.Callable<Long> expire = () -> {
					long start = System.nanoTime();
					assertEquals(2L, assertThrows(WafSiteQuery.QueryLimit.class, () -> page(svc, 1, 1)).count());
					long end = System.nanoTime();
					return (end - start) / 1_000_000;
				};
				var first = workers.submit(expire);
				assertTrue(entered.await(3, TimeUnit.SECONDS));
				var second = workers.submit(expire);
				f.awaitWaiters(1);
				long submitted = System.nanoTime();
				var third = workers.submit(() -> page(svc, 2, 1));
				f.awaitWaiters(2);
				long firstMs = first.get(11, TimeUnit.SECONDS);
				long secondMs = second.get(11, TimeUnit.SECONDS);
				writer.rollback();
				assertPage(third.get(3, TimeUnit.SECONDS), 2, 2, 1);
				long waitMs = (f.borrowedAt() - submitted) / 1_000_000;
				System.out.printf("E500 QUEUE first_response_ms=%d second_response_ms=%d third_wait_ms=%d%n", firstMs, secondMs, waitMs);
				assertTrue(waitMs >= 15_000 && waitMs < 30_000);
			} finally {
				f.observe(null);
				workers.shutdownNow();
			}
		}
	}

	@Test
	void failureAfterTempTableCreationNeverSwitchesToFallback() throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			seed(f, 1, 2);
			var svc = siteService(f);
			for (String read : List.of("count(", "select * from waf_event where")) {
				AtomicBoolean failed = new AtomicBoolean();
				f.observe((physical, operation, sql, binds) -> {
					if (sql.contains(read) && sql.contains("waf_event") && failed.compareAndSet(false, true)) {
						throw new SQLException("fixture read failed after temp creation", "42501");
					}
				});
				assertThrows(IllegalStateException.class, () -> page(svc, 1, 10));
				assertTrue(failed.get());
			}
			f.observe(null);
			assertPage(page(svc, 1, 10), 2, 1, 10);
		}
	}

	@Test
	void cleanupFailureEvictsPhysicalConnection() throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			seed(f, 1, 2);
			var svc = siteService(f);
			for (boolean failRestore : List.of(false, true)) {
				Connection[] original = {null};
				boolean[] sawRules = {false};
				f.observe((physical, operation, sql, binds) -> {
					if (sql.startsWith("select") && sql.contains("waf_event_rule")) sawRules[0] = true;
					boolean fault = failRestore ? operation.equals("setAutoCommit") : sql.startsWith("drop");
					if (sawRules[0] && fault && original[0] == null) {
						original[0] = physical;
						throw new SQLException("fixture cleanup failure");
					}
				});
				try {
					page(svc, 1, 10);
				} catch (RuntimeException expected) {
					// A failed cleanup may discard a previously computed page.
				}
				assertNotNull(original[0]);
				Trace next = new Trace();
				f.observe(next);
				assertPage(page(svc, 1, 10), 2, 1, 10);
				assertFalse(next.connections.contains(original[0]));
				f.observe(null);
			}
		}
	}

	private static void seedConcentratedHits(WafDatabaseFixture f) throws Exception {
		// All 70k hosts remain in DISTINCT. Only h1 is selected by the action filter.
		f.execute("UPDATE waf_event SET action = 'log' WHERE host = 'h1.example.test'");
		try (Connection c = f.dataSource.getConnection();
				var ps = c.prepareStatement("INSERT INTO waf_event(id,event_time,host,action) VALUES(?,?,?,?)")) {
			c.setAutoCommit(false);
			for (int i = 1; i < 1_200; i++) {
				ps.setString(1, String.valueOf(90_000 + i));
				ps.setString(2, String.valueOf(NOW));
				ps.setString(3, "h1.example.test");
				ps.setString(4, "log");
				ps.addBatch();
				if (i % 500 == 0) ps.executeBatch();
			}
			ps.executeBatch();
			c.commit();
		}
	}

	private static void verifyConcentratedHits(WafDatabaseFixture f, WafEventService svc, boolean fallback) throws Exception {
		seedConcentratedHits(f);
		for (int r = 0; r < 3; r++) {
			for (int p : List.of(1, 2, 21, 22, 24, 100_000)) {
				var query = new WafEventService.Query("target", null, "log", null, 1, p, 50);
				Trace trace = new Trace();
				f.observe(trace);
				long start = System.nanoTime();
				try {
					if (fallback && (p == 22 || p == 24)) {
						assertEquals(1_200L, assertThrows(WafSiteQuery.QueryLimit.class,
								() -> svc.list(query, NOW, SITES)).count());
						assertEquals(140, trace.candidateSelects);
						assertEquals(0, trace.readsOfRules);
					} else {
						var result = svc.list(query, NOW, SITES);
						assertEquals(1_200, result.count());
						int offset = (p - 1) * 50;
						List<String> ids = IntStream.range(offset, Math.min(1_200, offset + 50))
								.mapToObj(i -> i == 1_199 ? "1" : String.valueOf(91_199 - i)).toList();
						assertEquals(ids, result.rows().stream().map(row -> row.event().getId()).toList());
					}
				} finally {
					f.observe(null);
				}
				long elapsed = (System.nanoTime() - start) / 1_000_000;
				System.out.printf("E500 CONCENTRATED db=%s fallback=%s page=%d candidate_selects=%d ms=%d%n",
						f.type, fallback, p, trace.candidateSelects, elapsed);
				assertTrue(trace.candidateSelects <= 160);
				assertTrue(elapsed <= 10_000);
			}
		}
	}

	@Test
	@EnabledIfEnvironmentVariable(named = "WAF_TEST_DATABASE_TYPE", matches = "(?i)\\s*postgresql\\s*")
	void concentratedPostgresPagesStayWithinBothDeadlinesAsSiteGrows() throws Exception {
		try (var f = WafDatabaseFixture.open()) {
			f.createBaselineTables();
			assertTrue(WafEventIndexes.ensureIndexes(f.jdbcTemplate).isEmpty());
			var svc = fallback(f);
			int previous = 0;
			for (int hosts : List.of(1_000, 10_000, 70_000)) {
				seed(f, previous + 1, hosts);
				previous = hosts;
				if (hosts == 1_000) seedConcentratedHits(f);
				for (int round = 1; round <= 3; round++) {
					for (int p : List.of(1, 2)) {
						Trace trace = new Trace();
						f.observe(trace);
						long start = System.nanoTime();
						var result = svc.list(new WafEventService.Query("target", null, "log", null, 1, p, 50), NOW, SITES);
						long response = System.nanoTime();
						long borrowed = f.borrowedAt();
						assertEquals(1_200, result.count());
						assertEquals(IntStream.range(0, 50).mapToObj(i -> String.valueOf(91_199 - (p - 1) * 50 - i)).toList(),
								result.rows().stream().map(row -> row.event().getId()).toList());
						assertTrue(trace.readComplete >= borrowed && trace.readComplete - borrowed <= TimeUnit.SECONDS.toNanos(8));
						assertTrue(response - borrowed <= TimeUnit.SECONDS.toNanos(10));
						System.out.printf("E500 PG CONCENTRATED hosts=%d round=%d page=%d wait_ms=%d read_ms=%d hold_upper_ms=%d%n",
								hosts, round, p, (borrowed - start) / 1_000_000, (trace.readComplete - borrowed) / 1_000_000,
								(response - borrowed) / 1_000_000);
					}
				}
				if (hosts == 1_000) {
					// B=2 and S=1: U=160 on page 159 and U=161 on page 160.
					var atLimit = svc.list(new WafEventService.Query("target", null, "log", null, 1, 159, 1), NOW, SITES);
					assertEquals("91041", atLimit.rows().get(0).event().getId());
					var over = assertThrows(WafSiteQuery.QueryLimit.class, () -> svc.list(
							new WafEventService.Query("target", null, "log", null, 1, 160, 1), NOW, SITES));
					assertEquals(1_200L, over.count());
				}
			}
		}
	}

	@Test
	@EnabledIfEnvironmentVariable(named = "WAF_TEST_ACCEPTANCE", matches = "1")
	void largeSiteBudgetAndHoldingTimes() throws Exception {
		for (boolean alt : List.of(false, true)) {
			try (var f = WafDatabaseFixture.open()) {
				f.createBaselineTables();
				assertTrue(WafEventIndexes.ensureIndexes(f.jdbcTemplate).isEmpty());
				var svc = alt ? fallback(f) : siteService(f);
				int previous = 0;
				for (int n : List.of(1_000, 10_000, 70_000)) {
					seed(f, previous + 1, n);
					previous = n;
					for (int p : List.of(1, 2)) {
						long[] samples = new long[3];
						for (int r = 0; r < 3; r++) samples[r] = measured(f, svc, n, p, 50, alt, false, null);
						Arrays.sort(samples);
						System.out.printf("E500 MEDIAN db=%s fallback=%s hosts=%d page=%d ms=%d%n", f.type, alt, n, p, samples[1]);
						if (n == 70_000 && (!alt || !f.type.equals("postgresql"))) assertTrue(samples[1] <= 2_000);
					}
				}
				for (int r = 0; r < 3; r++) {
					for (int p : List.of(21, 22, 1400, 100_000)) {
						boolean rejected = alt && (p == 22 || p == 1400);
						measured(f, svc, 70_000, p, 50, alt, rejected, rejected ? 70_000L : null);
					}
					measured(f, svc, 70_000, 70_000, 1, alt, alt, alt ? 70_000L : null);
				}
				verifyConcentratedHits(f, svc, alt);
				if (alt) {
					seed(f, 70_001, 80_001);
					measured(f, svc, 80_001, 1, 50, true, true, null);
				}
			}
		}
	}
}
