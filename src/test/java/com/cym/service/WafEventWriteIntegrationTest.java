package com.cym.service;

import static com.cym.testsupport.WafAlertFixtures.*;
import static org.junit.jupiter.api.Assertions.*;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;

import com.cym.sqlhelper.config.DataSourceEmbed;
import com.cym.sqlhelper.utils.JdbcTemplate;
import com.cym.sqlhelper.utils.WafEventIndexes;
import com.cym.testsupport.FakeLapi;
import com.cym.utils.CrowdSecCredentials;

import com.zaxxer.hikari.HikariDataSource;

import cn.hutool.core.util.ReflectUtil;
import com.cym.testsupport.TestEnv;

/**
 * WAF 事件批次交易（E-501）：寫一半失敗整批回滾、重播補齊；連線池上限 1 時存入與清理交錯不留孤立規則。
 * 一般模式用暫存 SQLite；驗收模式（WAF_TEST_ACCEPTANCE=1）依 WafDatabaseFixture 指定的資料庫。
 */
class WafEventWriteIntegrationTest {
	static final Instant AT = Instant.parse("2026-10-24T02:50:17Z");
	static final String SHOP = "shop.example.test";

	static List<WafAlertParser.Hit> hits(String body) {
		return WafAlertParser.parseBatch(body).hits();
	}

	static long count(WafDatabaseFixture fixture, String sql) throws SQLException {
		return ((Number) fixture.rows(sql).get(0).values().iterator().next()).longValue();
	}

	static WafDatabaseFixture openWithTables() throws Exception {
		WafDatabaseFixture fixture = WafDatabaseFixture.open();
		try {
			fixture.createBaselineTables();
			assertEquals(List.of(), WafEventIndexes.ensureIndexes(fixture.jdbcTemplate));
			return fixture;
		} catch (Exception | Error e) {
			fixture.close();
			throw e;
		}
	}

	/** 依存入順序列出規則：alert、規則名稱、所屬事件 */
	static List<String> rules(WafDatabaseFixture fixture) throws SQLException {
		List<String> out = new ArrayList<>();
		for (Map<String, Object> r : fixture.rows("SELECT alert_id, rule_name, event_id FROM waf_event_rule ORDER BY id")) {
			out.add(r.get("alert_id") + " " + r.get("rule_name") + " " + r.get("event_id"));
		}
		return out;
	}

	static List<Map<String, Object>> events(WafDatabaseFixture fixture) throws SQLException {
		return fixture.rows("SELECT id, event_key, event_time, ip, host, user_agent, rule_source, categories, action, message FROM waf_event ORDER BY id");
	}

	/** 依序回 e501-000001、e501-000002…（與 SnowFlake 一樣遞增、同長度） */
	static java.util.function.Supplier<String> sequentialIds() {
		AtomicInteger n = new AtomicInteger();
		return () -> String.format("e501-%06d", n.incrementAndGet());
	}

	/** 只換掉連線：SQL 符合 failing 的 prepareStatement 拋 SQLException，其他原樣交給真正的連線 */
	static JdbcTemplate failingJdbcTemplate(HikariDataSource real, Predicate<String> failing) {
		DataSourceEmbed embed = new DataSourceEmbed();
		embed.setDataSource(new HikariDataSource() {
			@Override
			public Connection getConnection() throws SQLException {
				Connection c = real.getConnection();
				return (Connection) Proxy.newProxyInstance(Connection.class.getClassLoader(), new Class<?>[] { Connection.class }, (p, m, a) -> {
					if (m.getName().equals("prepareStatement") && a != null && a[0] instanceof String sql && failing.test(sql)) {
						throw new SQLException("injected failure: " + sql);
					}
					return invoke(c, m, a);
				});
			}
		});
		JdbcTemplate jdbc = new JdbcTemplate();
		ReflectUtil.setFieldValue(jdbc, "dataSourceEmbed", embed);
		return jdbc;
	}

	private static Object invoke(Object target, java.lang.reflect.Method method, Object[] args) throws Throwable {
		try {
			return method.invoke(target, args);
		} catch (InvocationTargetException e) {
			throw e.getCause();
		}
	}

	/** 真實資料庫上的同步：假 LAPI 依 until 分頁回 desc 排好的 alert，設定與 WAF 表都在同一個隔離庫 */
	static final class SyncRig implements AutoCloseable {
		static final String MACHINE = "nginxwebui";
		static final String PASSWORD = TestEnv.fixturePass("crowdsec-machine");
		static final String KEY = "bouncer-key-0123456789";

		final WafDatabaseFixture fixture;
		final FakeLapi lapi;
		final WafEventService events;
		final SettingService settings;
		final WafEventSyncService sync;
		final List<String> bodies = new ArrayList<>();
		final List<Long> times = new ArrayList<>();
		long now;
		int pages;
		/** 第幾頁回 HTTP 500；0 表示不故障 */
		int failPage;

		SyncRig(Path tmp, long now) throws Exception {
			this.now = now;
			fixture = openWithTables();
			fixture.tableUtils.initTable(com.cym.model.Setting.class);
			lapi = new FakeLapi(MACHINE, PASSWORD, KEY);
			Map<String, String> env = Map.of("CROWDSEC_LAPI_URL", lapi.url(), "CROWDSEC_MACHINE_PASSWORD", PASSWORD, "CROWDSEC_BOUNCER_KEY", KEY);
			CrowdSecClient client = new CrowdSecClient();
			client.credentials = new CrowdSecCredentials(env::get, tmp.resolve("no-secrets"));
			client.clock = () -> this.now;
			events = fixture.service();
			settings = new SettingService();
			settings.sqlHelper = fixture.sqlHelper;
			settings.jdbcTemplate = fixture.jdbcTemplate;
			sync = new WafEventSyncService();
			sync.clock = () -> this.now;
			sync.settingService = settings;
			sync.crowdSecClient = client;
			sync.wafEventService = events;
			Pattern untilParam = Pattern.compile("until=(\\d+)s");
			lapi.alertsResponder = q -> {
				pages++;
				lapi.alertsStatus = failPage != 0 && pages + 1 == failPage ? 500 : 0;
				Matcher m = untilParam.matcher(q);
				long cutoff = m.find() ? this.now - Long.parseLong(m.group(1)) * 1000 : Long.MAX_VALUE;
				StringBuilder page = new StringBuilder("[");
				int n = 0;
				for (int i = 0; i < times.size() && n < WafEventSyncService.PAGE_SIZE; i++) {
					if (times.get(i) <= cutoff) {
						page.append(n++ == 0 ? "" : ",").append(bodies.get(i));
					}
				}
				return page.append("]").toString();
			};
		}

		/** requests 個請求，每個一筆 vpatch 加一筆較舊幾毫秒的 CRS alert，同一秒 perSecond 個請求，新到舊 */
		void seed(int requests, int perSecond, long newestSecondMs) {
			for (int r = 0; r < requests; r++) {
				String ip = "10.2." + (r / 250) + "." + (r % 250);
				long sec = newestSecondMs - (r / perSecond) * 1000L;
				long vpatchAt = sec + 999 - (r % perSecond) * (990 / perSecond);
				add(vpatch(100_000 + r, ip, AT, SHOP), vpatchAt);
				add(crsLfi(500_000 + r, ip, AT, SHOP), vpatchAt - 3);
			}
		}

		private void add(cn.hutool.json.JSONObject alert, long at) {
			String iso = java.time.format.DateTimeFormatter.ISO_INSTANT.format(Instant.ofEpochMilli(at));
			bodies.add(alert.set("created_at", iso).set("start_at", iso).set("stop_at", iso).toString());
			times.add(at);
		}

		@Override
		public void close() {
			lapi.close();
			fixture.close();
		}
	}

	/** 事件欄位與規則順序（依事件鍵排序），比對無故障與重試後的結果用 */
	static List<String> outcome(WafDatabaseFixture fixture) throws SQLException {
		Map<Object, List<String>> rulesByEvent = new java.util.HashMap<>();
		for (Map<String, Object> r : fixture.rows("SELECT event_id, alert_id, rule_name FROM waf_event_rule ORDER BY id")) {
			rulesByEvent.computeIfAbsent(String.valueOf(r.get("event_id")), k -> new ArrayList<>()).add(r.get("alert_id") + ":" + r.get("rule_name"));
		}
		List<String> out = new ArrayList<>();
		for (Map<String, Object> e : events(fixture)) {
			out.add(e.get("event_key") + " t=" + e.get("event_time") + " host=" + e.get("host") + " ua=" + e.get("user_agent") + " msg="
					+ e.get("message") + " cat=" + e.get("categories") + " src=" + e.get("rule_source") + " action=" + e.get("action")
					+ " rules=" + rulesByEvent.get(String.valueOf(e.get("id"))));
		}
		out.sort(null);
		return out;
	}

	@TempDir
	Path tmp;

	/**
	 * 5,250 筆 alert（11 頁），第 10 頁 LAPI 回 500：前九頁已封閉的批次已提交可讀、成功水位不動；
	 * 連線重建後重試，事件、欄位與規則順序和無故障的完整同步相同。
	 */
	@Test
	void pageTenFailureKeepsCommittedPagesAndRetryFinishes() throws Exception {
		long now = Instant.parse("2026-10-24T03:00:00Z").toEpochMilli();
		List<String> expected;
		try (SyncRig clean = new SyncRig(tmp, now)) {
			clean.seed(2_625, 10, now - 60_000);
			WafEventSyncService.SyncResult r = clean.sync.sync(now);
			assertEquals(WafEventSyncService.OK, r.outcome());
			assertEquals(11, clean.pages);
			assertEquals(2_625, r.added());
			expected = outcome(clean.fixture);
		}
		assertEquals(2_625, expected.size());

		try (SyncRig rig = new SyncRig(tmp, now)) {
			rig.seed(2_625, 10, now - 60_000);
			rig.failPage = 10;
			WafEventSyncService.SyncResult failed = rig.sync.sync(now);
			assertEquals(WafEventSyncService.FAILED, failed.outcome());
			assertEquals(0, failed.added());
			assertEquals(10, rig.lapi.alertQueries.size());
			// 前九頁：每頁 500 筆，最舊那一秒還沒封閉；已封閉的請求都在、兩筆 alert 都併進同一個事件
			long committed = count(rig.fixture, "SELECT COUNT(*) FROM waf_event");
			// 這組資料固定：前九頁（每頁從上一頁最舊那一秒重拉）封閉到第 216 秒為止，每秒 10 個請求
			assertEquals(2_160, committed);
			assertEquals(committed * 2, count(rig.fixture, "SELECT COUNT(*) FROM waf_event_rule"));
			assertNull(rig.settings.get(WafEventSyncService.KEY_SYNCED_UNTIL));
			assertEquals("crowdsec_lapi_unavailable", rig.settings.get(WafEventSyncService.KEY_LAST_ERROR));

			rig.fixture.dataSource.getHikariPoolMXBean().softEvictConnections();
			rig.failPage = 0;
			rig.lapi.alertsStatus = 0;
			rig.pages = 0;
			rig.now += 60_000;
			WafEventSyncService.SyncResult retried = rig.sync.sync(rig.now);
			assertEquals(WafEventSyncService.OK, retried.outcome());
			assertEquals(2_625 - committed, retried.added());
			assertEquals(String.valueOf(rig.now), rig.settings.get(WafEventSyncService.KEY_SYNCED_UNTIL));
			assertNull(rig.settings.get(WafEventSyncService.KEY_LAST_ERROR));
			assertEquals(expected, outcome(rig.fixture));
		}
	}

	/**
	 * 一個 alert 兩條規則（942100、942190），第二條規則與既有資料列 id 衝突而由資料庫拒絕：
	 * 基線留下事件與第一條規則、重播時整個 alert 被當成已存而漏掉第二條；現在整批回滾，重播後兩條都在。
	 */
	@Test
	void partialRuleInsertRollsBackAndReplayRestoresAllRules() throws Exception {
		try (WafDatabaseFixture fixture = openWithTables()) {
			WafEventService service = fixture.service();
			service.ids = sequentialIds();
			// 依序分配：事件 000001、規則 000002、000003 —— 先佔掉 000003
			fixture.insertRule("e501-000003", "other-event", "other@1", "1");
			List<WafAlertParser.Hit> batch = hits(array(crsSqli(7, "198.51.100.10", AT, SHOP)));
			assertEquals(2, batch.get(0).rules().size());

			assertThrows(RuntimeException.class, () -> service.store(batch));
			assertEquals(0, count(fixture, "SELECT COUNT(*) FROM waf_event"));
			assertEquals(List.of("other@1 native_rule:942100 other-event"), rules(fixture));

			fixture.execute("DELETE FROM waf_event_rule WHERE id = 'e501-000003'");
			assertEquals(1, service.store(batch));
			List<Map<String, Object>> events = events(fixture);
			assertEquals(1, events.size());
			String eventId = String.valueOf(events.get(0).get("id"));
			long sec = AT.getEpochSecond();
			assertEquals(List.of("7@" + sec + " 942100 " + eventId, "7@" + sec + " 942190 " + eventId), rules(fixture));
			// 再重播一次不重複
			assertEquals(0, service.store(batch));
			assertEquals(2, count(fixture, "SELECT COUNT(*) FROM waf_event_rule"));
		}
	}

	/** 新 alert 併進既有事件時更新失敗：新規則一起回滾，事件與規則回到原值；重播後合併完成 */
	@Test
	void failedExistingEventUpdateRestoresEventAndRules() throws Exception {
		try (WafDatabaseFixture fixture = openWithTables()) {
			WafEventService service = fixture.service();
			assertEquals(1, service.store(hits(array(vpatch(1, "198.51.100.9", AT, SHOP)))));
			List<Map<String, Object>> eventsBefore = events(fixture);
			List<String> rulesBefore = rules(fixture);
			assertEquals("vpatch", eventsBefore.get(0).get("rule_source"));

			WafEventService failing = fixture.service();
			failing.jdbcTemplate = failingJdbcTemplate(fixture.dataSource, sql -> sql.startsWith("UPDATE"));
			List<WafAlertParser.Hit> crs = hits(array(crsLfi(2, "198.51.100.9", AT, SHOP)));
			RuntimeException e = assertThrows(RuntimeException.class, () -> failing.store(crs));
			assertTrue(String.valueOf(e.getMessage()).contains("injected failure"), e.toString());
			assertEquals(eventsBefore, events(fixture));
			assertEquals(rulesBefore, rules(fixture));

			assertEquals(0, service.store(crs));
			Map<String, Object> merged = events(fixture).get(0);
			assertEquals(eventsBefore.get(0).get("id"), merged.get("id"));
			assertEquals("crs,vpatch", merged.get("rule_source"));
			assertEquals(",vpatch,crs-lfi,", merged.get("categories"));
			assertEquals(2, rules(fixture).size());
		}
	}

	/**
	 * 驗收：連線池上限 1，存入（第一次合併時才讀規則設定，讀設定會借連線）與清理、查詢交錯。
	 * 交易中不再借第二條連線，不會等待連線逾時；結束後沒有找不到事件的規則。
	 */
	@Test
	@EnabledIfEnvironmentVariable(named = "WAF_TEST_ACCEPTANCE", matches = "1")
	void concurrentCleanupLeavesNoOrphanRules() throws Exception {
		try (WafDatabaseFixture fixture = openWithTables()) {
			assertEquals(1, fixture.dataSource.getMaximumPoolSize());
			WafEventService service = fixture.service();
			AtomicInteger settingReads = new AtomicInteger();
			service.wafTuningService = new WafTuningService() {
				@Override
				public Map<String, String> effectiveActions() {
					settingReads.incrementAndGet();
					fixture.jdbcTemplate.queryForList("SELECT COUNT(*) FROM waf_event");
					return Map.of();
				}
			};
			long cutoff = AT.toEpochMilli();
			AtomicReference<Throwable> failure = new AtomicReference<>();
			int rounds = 60;
			Thread writer = new Thread(() -> {
				try {
					for (int i = 0; i < rounds; i++) {
						// 一半落在清理線之前、一半之後；同一個請求的第二個 alert 併進既有事件
						Instant old = AT.minusSeconds(3600 - i);
						Instant recent = AT.plusSeconds(i);
						String ip = "198.51.100." + (i % 200 + 1);
						service.store(hits(array(vpatch(10_000 + i, ip, old, SHOP), crsSqli(20_000 + i, ip, recent, SHOP))));
						service.store(hits(array(crsLfi(30_000 + i, ip, old, SHOP))));
					}
				} catch (Throwable t) {
					failure.compareAndSet(null, t);
				}
			});
			Thread cleaner = new Thread(() -> {
				try {
					for (int i = 0; i < rounds; i++) {
						service.cleanup(cutoff);
						fixture.jdbcTemplate.queryForList("SELECT COUNT(*) FROM waf_event_rule");
					}
				} catch (Throwable t) {
					failure.compareAndSet(null, t);
				}
			});
			writer.start();
			cleaner.start();
			writer.join(120_000);
			cleaner.join(120_000);
			assertFalse(writer.isAlive() || cleaner.isAlive(), "writer or cleaner did not finish");
			if (failure.get() != null) {
				fail(failure.get());
			}
			service.cleanup(cutoff);
			assertEquals(0, count(fixture,
					"SELECT COUNT(*) FROM waf_event_rule r WHERE NOT EXISTS (SELECT 1 FROM waf_event e WHERE e.id = r.event_id)"));
			assertEquals(0, count(fixture, "SELECT COUNT(*) FROM waf_event WHERE event_time < '" + cutoff + "'"));
			assertEquals(rounds, count(fixture, "SELECT COUNT(*) FROM waf_event"));
			assertEquals(rounds * 2L, count(fixture, "SELECT COUNT(*) FROM waf_event_rule"));
			assertTrue(settingReads.get() > 0);
		}
	}

	// ---- 驗收：完整同步的吞吐、DML、交易提交與 heap 峰值 ----

	/** JDBC 計數：DML 筆數（batch 依列數）、提交次數（明確 commit 加上 autocommit 下的每個 DML 敘述）、rollback 次數 */
	static final class JdbcCounters {
		final AtomicInteger dml = new AtomicInteger();
		final AtomicInteger commits = new AtomicInteger();
		final AtomicInteger rollbacks = new AtomicInteger();

		@Override
		public String toString() {
			return "dml=" + dml + " commits=" + commits + " rollbacks=" + rollbacks;
		}
	}

	private static boolean isDml(String sql) {
		String head = sql.stripLeading().toUpperCase(java.util.Locale.ROOT);
		return head.startsWith("INSERT") || head.startsWith("UPDATE") || head.startsWith("DELETE");
	}

	/** 只換掉連線，計數後原樣交給真正的連線 */
	static JdbcTemplate countingJdbcTemplate(HikariDataSource real, JdbcCounters counters) {
		DataSourceEmbed embed = new DataSourceEmbed();
		embed.setDataSource(new HikariDataSource() {
			@Override
			public Connection getConnection() throws SQLException {
				Connection c = real.getConnection();
				return (Connection) Proxy.newProxyInstance(Connection.class.getClassLoader(), new Class<?>[] { Connection.class }, (p, m, a) -> {
					switch (m.getName()) {
					case "commit" -> counters.commits.incrementAndGet();
					case "rollback" -> counters.rollbacks.incrementAndGet();
					default -> {
					}
					}
					Object result = invoke(c, m, a);
					if (m.getName().equals("prepareStatement") && a != null && a[0] instanceof String sql && isDml(sql)) {
						java.sql.PreparedStatement ps = (java.sql.PreparedStatement) result;
						int[] pending = { 0 };
						return Proxy.newProxyInstance(java.sql.PreparedStatement.class.getClassLoader(),
								new Class<?>[] { java.sql.PreparedStatement.class }, (sp, sm, sa) -> {
									switch (sm.getName()) {
									case "addBatch" -> pending[0]++;
									case "executeBatch" -> {
										counters.dml.addAndGet(pending[0]);
										pending[0] = 0;
										if (c.getAutoCommit()) {
											counters.commits.incrementAndGet();
										}
									}
									case "executeUpdate", "execute", "executeLargeUpdate" -> {
										counters.dml.incrementAndGet();
										if (c.getAutoCommit()) {
											counters.commits.incrementAndGet();
										}
									}
									default -> {
									}
									}
									return invoke(ps, sm, sa);
								});
					}
					return result;
				});
			}
		});
		JdbcTemplate jdbc = new JdbcTemplate();
		ReflectUtil.setFieldValue(jdbc, "dataSourceEmbed", embed);
		return jdbc;
	}

	/** 這個 rig 所有的資料庫存取都經過計數 */
	static JdbcCounters count(SyncRig rig) {
		JdbcCounters counters = new JdbcCounters();
		JdbcTemplate counting = countingJdbcTemplate(rig.fixture.dataSource, counters);
		ReflectUtil.setFieldValue(rig.fixture.sqlHelper, "jdbcTemplate", counting);
		rig.events.jdbcTemplate = counting;
		ReflectUtil.setFieldValue(rig.settings, "jdbcTemplate", counting);
		return counters;
	}

	static void resetHeapPeak() {
		System.gc();
		for (java.lang.management.MemoryPoolMXBean pool : java.lang.management.ManagementFactory.getMemoryPoolMXBeans()) {
			if (pool.getType() == java.lang.management.MemoryType.HEAP) {
				pool.resetPeakUsage();
			}
		}
	}

	static long heapPeakMb() {
		long bytes = 0;
		for (java.lang.management.MemoryPoolMXBean pool : java.lang.management.ManagementFactory.getMemoryPoolMXBeans()) {
			if (pool.getType() == java.lang.management.MemoryType.HEAP) {
				bytes += pool.getPeakUsage().getUsed();
			}
		}
		return bytes / (1024 * 1024);
	}

	/** 同機基線（毫秒）：WAF_TEST_BASELINE_MS 優先，沒有時用 E-409 的參考值 */
	static long baselineMs(long reference) {
		String v = System.getenv("WAF_TEST_BASELINE_MS");
		return v == null || v.isBlank() ? reference : Long.parseLong(v.trim());
	}

	static void report(String line) {
		System.out.println("[E-501] " + line);
	}

	/** 三輪中位數 */
	static long median(List<Long> samples) {
		List<Long> sorted = new ArrayList<>(samples);
		sorted.sort(null);
		return sorted.get(sorted.size() / 2);
	}

	/**
	 * 驗收：50,000 筆 alert（25,000 個請求、約 105 頁）完整同步三輪，每輪一個新的隔離庫。
	 * 中位數 ≤ 同機基線 60%；WAF 交易提交 ≤ 200 次；事件與規則筆數正確。記錄 DML、提交、rollback 與 heap 峰值。
	 */
	@Test
	@EnabledIfEnvironmentVariable(named = "WAF_TEST_ACCEPTANCE", matches = "1")
	void fiftyThousandAlertSyncMeetsThroughputThreshold() throws Exception {
		long now = Instant.parse("2026-10-24T03:00:00Z").toEpochMilli();
		List<Long> samples = new ArrayList<>();
		String type = null;
		for (int run = 1; run <= 3; run++) {
			try (SyncRig rig = new SyncRig(tmp, now)) {
				type = rig.fixture.type;
				rig.seed(25_000, 10, now - 60_000);
				JdbcCounters counters = count(rig);
				resetHeapPeak();
				long t0 = System.nanoTime();
				WafEventSyncService.SyncResult r = rig.sync.sync(now);
				long ms = (System.nanoTime() - t0) / 1_000_000;
				samples.add(ms);
				long events = count(rig.fixture, "SELECT COUNT(*) FROM waf_event");
				long rules = count(rig.fixture, "SELECT COUNT(*) FROM waf_event_rule");
				report(type + " 50k run " + run + ": " + ms + " ms, outcome=" + r.outcome() + " added=" + r.added() + " pages=" + rig.pages
						+ " " + counters + " heapPeak=" + heapPeakMb() + "MB events=" + events + " rules=" + rules);
				assertEquals(WafEventSyncService.OK, r.outcome());
				assertEquals(25_000, r.added());
				assertEquals(25_000, events);
				assertEquals(50_000, rules);
				assertTrue(counters.commits.get() <= 200, counters.toString());
			}
		}
		long reference = switch (type) {
		case "postgresql" -> 46_410;
		case "mysql" -> 132_820;
		default -> 17_290;
		};
		long baseline = baselineMs(reference);
		long median = median(samples);
		report(type + " 50k median " + median + " ms of " + samples + ", baseline " + baseline + " ms, ratio "
				+ String.format("%.3f", median / (double) baseline));
		assertTrue(median <= baseline * 0.6, median + " ms > 60% of " + baseline + " ms");
	}

	/**
	 * 驗收（E-409 的 Windows SQLite 1,000 筆口徑）：1,000 筆 alert（500 個請求）同步，第二頁故障後重試完成；
	 * 計時含失敗與重試兩次同步。三輪中位數 ≤ 基線 60%（WAF_TEST_BASELINE_MS，沒有時用 E-409 Windows 參考 10.90 秒）。
	 * Windows 磁碟與 Docker tmpfs 的數字各自比較，不混用。
	 */
	@Test
	@EnabledIfEnvironmentVariable(named = "WAF_TEST_ACCEPTANCE", matches = "1")
	void windowsSqliteThousandAlertResyncMeetsThreshold() throws Exception {
		long now = Instant.parse("2026-10-24T03:00:00Z").toEpochMilli();
		List<Long> samples = new ArrayList<>();
		String type = null;
		for (int run = 1; run <= 3; run++) {
			try (SyncRig rig = new SyncRig(tmp, now)) {
				type = rig.fixture.type;
				rig.seed(500, 10, now - 60_000);
				JdbcCounters counters = count(rig);
				resetHeapPeak();
				long t0 = System.nanoTime();
				rig.failPage = 2;
				WafEventSyncService.SyncResult failed = rig.sync.sync(now);
				rig.failPage = 0;
				rig.lapi.alertsStatus = 0;
				rig.now += 60_000;
				WafEventSyncService.SyncResult r = rig.sync.sync(rig.now);
				long ms = (System.nanoTime() - t0) / 1_000_000;
				samples.add(ms);
				long events = count(rig.fixture, "SELECT COUNT(*) FROM waf_event");
				report(type + " 1k resync run " + run + " (" + System.getProperty("os.name") + "): " + ms + " ms, first=" + failed.outcome()
						+ " retry=" + r.outcome() + " " + counters + " heapPeak=" + heapPeakMb() + "MB events=" + events);
				assertEquals(WafEventSyncService.FAILED, failed.outcome());
				assertEquals(WafEventSyncService.OK, r.outcome());
				assertEquals(500, events);
				assertEquals(1_000, count(rig.fixture, "SELECT COUNT(*) FROM waf_event_rule"));
			}
		}
		long baseline = baselineMs(10_900);
		long median = median(samples);
		report(type + " 1k resync median " + median + " ms of " + samples + ", baseline " + baseline + " ms, ratio "
				+ String.format("%.3f", median / (double) baseline));
		assertTrue(median <= baseline * 0.6, median + " ms > 60% of " + baseline + " ms");
	}
}
