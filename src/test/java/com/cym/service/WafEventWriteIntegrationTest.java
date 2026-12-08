package com.cym.service;

import static com.cym.testsupport.WafAlertFixtures.*;
import static org.junit.jupiter.api.Assertions.*;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Predicate;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

import com.cym.sqlhelper.config.DataSourceEmbed;
import com.cym.sqlhelper.utils.JdbcTemplate;
import com.cym.sqlhelper.utils.WafEventIndexes;

import com.zaxxer.hikari.HikariDataSource;

import cn.hutool.core.util.ReflectUtil;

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
}
