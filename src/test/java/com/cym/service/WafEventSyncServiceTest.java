package com.cym.service;

import static com.cym.testsupport.WafAlertFixtures.*;
import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.LoggerFactory;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;

import com.cym.model.WafEvent;
import com.cym.testsupport.FakeLapi;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.CrowdSecCredentials;

import cn.hutool.json.JSONObject;
import com.cym.testsupport.TestEnv;

/** WAF 事件同步：第一次與之後的時間區間、alert id 去重、滿頁往前翻、失敗後補拉、錯誤碼、缺口判斷、保留天數與清理 */
class WafEventSyncServiceTest {
	private static final String MACHINE = "nginxwebui";
	private static final String PASSWORD = TestEnv.fixturePass("crowdsec-machine");
	private static final String KEY = "bouncer-key-0123456789";
	private static final String SHOP = "shop.example.test";
	private static final Instant BASE = Instant.parse("2026-10-24T03:00:00Z");
	private static final long MIN = 60_000L;
	private static final long DAY = 86_400_000L;

	@TempDir
	Path tmp;

	private FakeLapi lapi;
	private final Map<String, String> env = new HashMap<>();
	private InMemorySqlHelper sql;
	private SettingService settings;
	private WafEventService events;
	/** 每次 storeBatch 收到的命中筆數與規則設定（E-501） */
	private final List<Integer> batches = new ArrayList<>();
	private final List<Map<String, String>> batchRules = new ArrayList<>();
	private long now = BASE.toEpochMilli();

	@BeforeEach
	void setUp() throws Exception {
		lapi = new FakeLapi(MACHINE, PASSWORD, KEY);
		env.clear();
		env.put("CROWDSEC_LAPI_URL", lapi.url());
		env.put("CROWDSEC_MACHINE_PASSWORD", PASSWORD);
		env.put("CROWDSEC_BOUNCER_KEY", KEY);
		sql = new InMemorySqlHelper();
		settings = new SettingService();
		settings.sqlHelper = sql;
		batches.clear();
		batchRules.clear();
		events = new WafEventService() {
			@Override
			public synchronized int storeBatch(List<WafAlertParser.Hit> hits, RuleSnapshot rules) {
				batches.add(hits.size());
				batchRules.add(rules.get());
				return super.storeBatch(hits, rules);
			}
		};
		events.sqlHelper = sql;
		events.countryOf = ip -> "TW";
		events.distinctHosts = from -> new ArrayList<>();
	}

	@AfterEach
	void tearDown() {
		lapi.close();
	}

	private WafEventSyncService sync() {
		CrowdSecClient c = new CrowdSecClient();
		c.credentials = new CrowdSecCredentials(env::get, tmp.resolve("no-secrets"));
		c.clock = () -> now;
		WafEventSyncService s = new WafEventSyncService();
		s.clock = () -> now;
		s.settingService = settings;
		s.crowdSecClient = c;
		s.wafEventService = events;
		return s;
	}

	private Instant ago(long ms) {
		return Instant.ofEpochMilli(now - ms);
	}

	private Long setting(String key) {
		String v = settings.get(key);
		if (v == null) {
			return null;
		}
		try {
			return Long.valueOf(v);
		} catch (NumberFormatException e) {
			return null;
		}
	}

	@Test
	void withoutMachineCredentialsNothingIsRequested() {
		env.remove("CROWDSEC_MACHINE_PASSWORD");
		WafEventSyncService s = sync();
		assertEquals(WafEventSyncService.NOT_CONFIGURED, s.sync(now).outcome());
		assertTrue(lapi.alertQueries.isEmpty());
		assertFalse(s.status(now).configured());
	}

	@Test
	void firstSyncPullsTheRetentionWindowAndKeepsOnlyWafAlerts() {
		lapi.alertsJson = array(vpatch(1, "198.51.100.9", ago(MIN), SHOP), crsLfi(2, "198.51.100.9", ago(MIN), SHOP),
				scenario(3, "198.51.100.20", ago(2 * MIN)));
		WafEventSyncService.SyncResult r = sync().sync(now);
		assertEquals(WafEventSyncService.OK, r.outcome());
		assertEquals(1, r.added());
		assertEquals(List.of("include_capi=false&since=2592000s&limit=500"), lapi.alertQueries);
		assertEquals(now, setting(WafEventSyncService.KEY_SYNCED_UNTIL));
		assertEquals(now, setting(WafEventSyncService.KEY_LAST_SYNC));
		assertEquals(1, sql.findAll(WafEvent.class).size());
	}

	@Test
	void nextSyncOverlapsFiveMinutesAndSkipsKnownAlerts() {
		lapi.alertsJson = array(vpatch(1, "198.51.100.9", ago(MIN), SHOP));
		WafEventSyncService s = sync();
		s.sync(now);
		now += MIN;
		assertEquals(0, s.sync(now).added());
		assertEquals("include_capi=false&since=360s&limit=500", lapi.alertQueries.get(1));
		assertEquals(1, sql.findAll(WafEvent.class).size());
	}

	@Test
	void fullPageTurnsBackWithTheOldestTimeAsUntil() {
		List<JSONObject> page = new ArrayList<>();
		for (int i = 0; i < 499; i++) {
			page.add(scenario(1000 + i, "198.51.100.20", ago(MIN)));
		}
		page.add(crsSqli(999, "198.51.100.10", ago(2 * MIN), SHOP));
		String first = array(page.toArray(new JSONObject[0]));
		String second = array(vpatch(1, "198.51.100.9", ago(60 * MIN), SHOP));
		lapi.alertsResponder = q -> q.contains("until=") ? second : first;
		assertEquals(2, sync().sync(now).added());
		assertEquals(List.of("include_capi=false&since=2592000s&limit=500", "include_capi=false&since=2592000s&until=120s&limit=500"),
				lapi.alertQueries);
		// 第一頁唯一的命中在最舊的那一秒，留到下一頁一起交付
		assertEquals(List.of(2), batches);
	}

	@Test
	void fullPagesWithinOneSecondStopInsteadOfLooping() {
		List<JSONObject> page = new ArrayList<>();
		for (int i = 0; i < 500; i++) {
			page.add(scenario(1000 + i, "198.51.100.20", ago(MIN)));
		}
		lapi.alertsJson = array(page.toArray(new JSONObject[0]));
		assertEquals(WafEventSyncService.OK, sync().sync(now).outcome());
		assertEquals(2, lapi.alertQueries.size());
		// 同一秒超過一頁的部分抓不到，記成缺口
		assertEquals(now - 30 * DAY, setting(WafEventSyncService.KEY_GAP_FROM));
		assertEquals(now - MIN, setting(WafEventSyncService.KEY_GAP_TO));
		// 全非 WAF 的頁不交付
		assertEquals(List.of(), batches);
	}

	@Test
	void failedSyncKeepsTheSyncPointAndTheNextOneBackfillsFromIt() {
		WafEventSyncService s = sync();
		s.sync(now);
		long t0 = now;
		now += MIN;
		lapi.alertsStatus = 500;
		WafEventSyncService.SyncResult failed = s.sync(now);
		assertEquals(WafEventSyncService.FAILED, failed.outcome());
		assertEquals("crowdsec_lapi_unavailable", failed.error());
		assertEquals(t0, setting(WafEventSyncService.KEY_SYNCED_UNTIL));
		assertEquals("crowdsec_lapi_unavailable", s.status(now).lastError());
		assertEquals(now, s.status(now).lastErrorAt());

		now += 20 * MIN;
		lapi.alertsStatus = 0;
		lapi.alertsJson = array(vpatch(1, "198.51.100.9", ago(10 * MIN), SHOP));
		assertEquals(1, s.sync(now).added());
		// 從上次成功同步（21 分鐘前）再往前 5 分鐘；之後還有一次缺口探測（中斷超過 10 分鐘）
		assertTrue(lapi.alertQueries.contains("include_capi=false&since=1560s&limit=500"), lapi.alertQueries.toString());
		assertNull(s.status(now).lastError());
		assertNull(s.status(now).lastErrorAt());
	}

	@Test
	void repeatedFailureWithTheSameCodeIsLoggedAtDebugAndANewCodeAtWarn() {
		Logger logger = (Logger) LoggerFactory.getLogger(WafEventSyncService.class);
		Level old = logger.getLevel();
		ListAppender<ILoggingEvent> appender = new ListAppender<>();
		appender.start();
		logger.setLevel(Level.DEBUG);
		logger.addAppender(appender);
		try {
			WafEventSyncService s = sync();
			lapi.alertsStatus = 500;
			s.sync(now);
			now += MIN;
			s.sync(now);
			now += MIN;
			s.sync(now);
			assertEquals(List.of(Level.WARN, Level.DEBUG, Level.DEBUG), failureLevels(appender));
			lapi.alertsStatus = 0;
			assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
			lapi.alertsStatus = 500;
			s.sync(now);
			assertEquals(List.of(Level.WARN, Level.DEBUG, Level.DEBUG, Level.WARN), failureLevels(appender));
		} finally {
			logger.detachAppender(appender);
			logger.setLevel(old);
		}
	}

	private static List<Level> failureLevels(ListAppender<ILoggingEvent> appender) {
		return appender.list.stream().filter(e -> e.getFormattedMessage().startsWith("waf event sync failed")).map(ILoggingEvent::getLevel)
				.toList();
	}

	/** 跑 body 期間 WafEventSyncService 的「同步失敗」log 等級，依先後 */
	private List<Level> syncFailureLevels(Runnable body) {
		Logger logger = (Logger) LoggerFactory.getLogger(WafEventSyncService.class);
		Level old = logger.getLevel();
		ListAppender<ILoggingEvent> appender = new ListAppender<>();
		appender.start();
		logger.setLevel(Level.DEBUG);
		logger.addAppender(appender);
		try {
			body.run();
			return failureLevels(appender);
		} finally {
			logger.detachAppender(appender);
			logger.setLevel(old);
		}
	}

	/** 設定裡已有上次執行留下的同一個錯誤碼，新的實例第一次失敗仍記 warn */
	@Test
	void firstFailureAfterRestartWarns() {
		settings.set(WafEventSyncService.KEY_LAST_ERROR, "crowdsec_error");
		lapi.alertsStatus = 400;
		WafEventSyncService s = sync();
		assertEquals(List.of(Level.WARN), syncFailureLevels(() -> assertEquals("crowdsec_error", s.sync(now).error())));
	}

	@Test
	void repeatedFailureInOneRunIsDebug() {
		lapi.alertsStatus = 400;
		WafEventSyncService s = sync();
		assertEquals(List.of(Level.WARN, Level.DEBUG), syncFailureLevels(() -> {
			s.sync(now);
			now += MIN;
			s.sync(now);
		}));
	}

	/** 成功之後同一個錯誤碼再出現要再記 warn；設定裡殘留的舊錯誤碼不影響 */
	@Test
	void failureAfterSuccessWarns() {
		WafEventSyncService s = sync();
		assertEquals(List.of(Level.WARN, Level.WARN), syncFailureLevels(() -> {
			lapi.alertsStatus = 400;
			s.sync(now);
			lapi.alertsStatus = 0;
			now += MIN;
			assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
			settings.set(WafEventSyncService.KEY_LAST_ERROR, "crowdsec_error");
			lapi.alertsStatus = 400;
			now += MIN;
			s.sync(now);
		}));
	}

	@Test
	void rejectedMachineAndUnreachableLapiHaveTheirOwnCodes() {
		lapi.rejectAllJwt = true;
		assertEquals(CrowdSecClient.MachineAuthException.CODE, sync().sync(now).error());
		env.put("CROWDSEC_LAPI_URL", "http://127.0.0.1:9");
		assertEquals(CrowdSecClient.LapiUnavailableException.CODE, sync().sync(now).error());
	}

	/** 拉 alert 回 5xx 與登入回 5xx 同一個錯誤碼，成功水位不變 */
	@Test
	void alerts5xxIsLapiUnavailable() {
		WafEventSyncService s = sync();
		s.sync(now);
		long t0 = now;
		now += MIN;
		lapi.alertsStatus = 503;
		WafEventSyncService.SyncResult failed = s.sync(now);
		assertEquals(WafEventSyncService.FAILED, failed.outcome());
		assertEquals("crowdsec_lapi_unavailable", failed.error());
		assertEquals("crowdsec_lapi_unavailable", s.status(now).lastError());
		assertEquals(t0, setting(WafEventSyncService.KEY_SYNCED_UNTIL));
		assertEquals(t0, setting(WafEventSyncService.KEY_LAST_SYNC));
	}

	@Test
	void alerts4xxIsCrowdsecError() {
		WafEventSyncService s = sync();
		lapi.alertsStatus = 400;
		WafEventSyncService.SyncResult failed = s.sync(now);
		assertEquals(WafEventSyncService.FAILED, failed.outcome());
		assertEquals("crowdsec_error", failed.error());
		assertEquals("crowdsec_error", s.status(now).lastError());
	}

	/** 拉取成功、缺口探測那次回 503：整輪失敗，不推進水位也不記缺口 */
	@Test
	void gapProbe5xxIsLapiUnavailable() {
		long t0 = now - 120 * MIN;
		settings.set(WafEventSyncService.KEY_SYNCED_UNTIL, String.valueOf(t0));
		settings.set(WafEventSyncService.KEY_LAST_ALERT_AT, String.valueOf(t0 - MIN));
		String body = array(vpatch(1, "198.51.100.9", ago(30 * MIN), SHOP));
		lapi.alertsResponder = q -> {
			lapi.alertsStatus = 503; // 下一個請求（缺口探測）失敗
			return body;
		};
		WafEventSyncService s = sync();
		WafEventSyncService.SyncResult failed = s.sync(now);
		assertEquals(2, lapi.alertQueries.size());
		assertTrue(lapi.alertQueries.get(1).endsWith("limit=1"), lapi.alertQueries.toString());
		assertEquals(WafEventSyncService.FAILED, failed.outcome());
		assertEquals("crowdsec_lapi_unavailable", failed.error());
		assertEquals("crowdsec_lapi_unavailable", s.status(now).lastError());
		assertEquals(t0, setting(WafEventSyncService.KEY_SYNCED_UNTIL));
		assertNull(s.status(now).gapFrom());
	}

	@Test
	void gapWhenCrowdSecNoLongerHasAlertsOlderThanTheSyncPoint() {
		long t0 = now - 120 * MIN;
		settings.set(WafEventSyncService.KEY_SYNCED_UNTIL, String.valueOf(t0));
		settings.set(WafEventSyncService.KEY_LAST_ALERT_AT, String.valueOf(t0 - MIN));
		Instant oldest = ago(30 * MIN);
		lapi.alertsResponder = q -> q.endsWith("limit=1") ? "[]" : array(vpatch(1, "198.51.100.9", oldest, SHOP));
		WafEventSyncService s = sync();
		s.sync(now);
		// 探測：比上次同步更早、7 天內的 alert
		assertTrue(lapi.alertQueries.contains("include_capi=false&since=612000s&until=7200s&limit=1"), lapi.alertQueries.toString());
		WafEventSyncService.Status st = s.status(now);
		assertEquals(t0, st.gapFrom());
		assertEquals(oldest.toEpochMilli(), st.gapTo());
	}

	@Test
	void noGapWhenOlderAlertsStillExist() {
		settings.set(WafEventSyncService.KEY_SYNCED_UNTIL, String.valueOf(now - 120 * MIN));
		lapi.alertsResponder = q -> q.endsWith("limit=1") ? array(scenario(5, "198.51.100.20", ago(180 * MIN)))
				: array(vpatch(1, "198.51.100.9", ago(30 * MIN), SHOP));
		WafEventSyncService s = sync();
		s.sync(now);
		assertNull(s.status(now).gapFrom());
	}

	@Test
	void shortPausesAreNotCheckedForGaps() {
		settings.set(WafEventSyncService.KEY_SYNCED_UNTIL, String.valueOf(now - 5 * MIN));
		lapi.alertsJson = array(vpatch(1, "198.51.100.9", ago(MIN), SHOP));
		sync().sync(now);
		assertTrue(lapi.alertQueries.stream().noneMatch(q -> q.endsWith("limit=1")));
	}

	@Test
	void downtimeLongerThanCrowdSecKeepsAlertsIsAGap() {
		long t0 = now - 8 * DAY;
		settings.set(WafEventSyncService.KEY_SYNCED_UNTIL, String.valueOf(t0));
		settings.set(WafEventSyncService.KEY_LAST_ALERT_AT, String.valueOf(t0 - MIN));
		WafEventSyncService s = sync();
		s.sync(now);
		assertEquals(t0, s.status(now).gapFrom());
		assertEquals(now - 7 * DAY, s.status(now).gapTo());
	}

	@Test
	void gapsOlderThanTheRetentionAreNotShown() {
		settings.set(WafEventSyncService.KEY_GAP_FROM, String.valueOf(now - 50 * DAY));
		settings.set(WafEventSyncService.KEY_GAP_TO, String.valueOf(now - 40 * DAY));
		assertNull(sync().status(now).gapFrom());
		assertNull(sync().status(now).gapTo());
	}

	/** 跑一次會記下缺口 [from, to] 的同步：上次成功在 from、CrowdSec 只剩 to 之後的 alert（from 要在 7 天內、早於現在 10 分鐘以上） */
	private void syncWithGap(WafEventSyncService s, long from, long to) {
		settings.set(WafEventSyncService.KEY_SYNCED_UNTIL, String.valueOf(from));
		settings.set(WafEventSyncService.KEY_LAST_ALERT_AT, String.valueOf(from - MIN));
		lapi.alertsResponder = q -> q.endsWith("limit=1") ? "[]" : array(vpatch(to, "198.51.100.9", Instant.ofEpochMilli(to), SHOP));
		assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
	}

	private static Map<String, Long> gap(long from, long to) {
		return Map.of("from", from, "to", to);
	}

	@Test
	void twoGapsAreKeptOldestFirst() {
		WafEventSyncService s = sync();
		long a = now - 200 * MIN;
		long b = now - 100 * MIN;
		syncWithGap(s, a, a + 10 * MIN);
		syncWithGap(s, b, b + 10 * MIN);
		// 換一個實例讀：清單存在設定裡
		WafEventSyncService.Status st = sync().status(now);
		assertEquals(List.of(gap(a, a + 10 * MIN), gap(b, b + 10 * MIN)), st.gaps());
		assertEquals(b, st.gapFrom());
		assertEquals(b + 10 * MIN, st.gapTo());
		assertEquals(st.gaps(), st.toMap().get("gaps"));
		// 舊版讀的兩個設定是最新一段
		assertEquals(b, setting(WafEventSyncService.KEY_GAP_FROM));
		assertEquals(b + 10 * MIN, setting(WafEventSyncService.KEY_GAP_TO));
	}

	@Test
	void overlappingOrTouchingGapsMerge() {
		long at = now - 300 * MIN;
		// 相接：前一段的 to 等於下一段的 from
		WafEventSyncService s = sync();
		syncWithGap(s, at + 100 * MIN, at + 200 * MIN);
		syncWithGap(s, at + 200 * MIN, at + 280 * MIN);
		assertEquals(List.of(gap(at + 100 * MIN, at + 280 * MIN)), s.status(now).gaps());
		assertEquals(at + 100 * MIN, s.status(now).gapFrom());
		assertEquals(at + 280 * MIN, s.status(now).gapTo());
		// 重疊：較早開始的缺口
		syncWithGap(s, at + 50 * MIN, at + 150 * MIN);
		assertEquals(List.of(gap(at + 50 * MIN, at + 280 * MIN)), s.status(now).gaps());
		// 不重疊的留成另一段；之後一段同時碰到兩段時全部合成一段
		syncWithGap(s, at, at + 40 * MIN);
		assertEquals(List.of(gap(at, at + 40 * MIN), gap(at + 50 * MIN, at + 280 * MIN)), s.status(now).gaps());
		// 補記較舊的一段時，最新一段仍是 to 最晚的那段
		assertEquals(at + 50 * MIN, setting(WafEventSyncService.KEY_GAP_FROM));
		syncWithGap(s, at + 30 * MIN, at + 60 * MIN);
		assertEquals(List.of(gap(at, at + 280 * MIN)), s.status(now).gaps());
	}

	@Test
	void gapsBeforeRetentionAreHidden() {
		WafEventSyncService s = sync();
		long a = now - 3 * DAY;
		long b = now - 100 * MIN;
		syncWithGap(s, a, a + DAY);
		syncWithGap(s, b, b + 10 * MIN);
		assertEquals(2, s.status(now).gaps().size());
		s.setRetentionDays(1);
		assertEquals(List.of(gap(b, b + 10 * MIN)), s.status(now).gaps());
		assertEquals(b, s.status(now).gapFrom());
		// 全部過期
		assertEquals(List.of(), s.status(now + 2 * DAY).gaps());
		assertNull(s.status(now + 2 * DAY).gapFrom());
		assertNull(s.status(now + 2 * DAY).gapTo());
	}

	@Test
	void atMostTwentyGapsKept() {
		WafEventSyncService s = sync();
		long start = now - 1000 * MIN;
		for (int i = 0; i < 21; i++) {
			syncWithGap(s, start + i * 10 * MIN, start + i * 10 * MIN + 5 * MIN);
		}
		List<Map<String, Long>> gaps = s.status(now).gaps();
		assertEquals(20, gaps.size());
		assertEquals(gap(start + 10 * MIN, start + 15 * MIN), gaps.get(0));
		assertEquals(gap(start + 200 * MIN, start + 205 * MIN), gaps.get(19));
	}

	/** 舊版只有 crowdsecWafGapFrom／To 兩個設定 */
	@Test
	void legacySingleGapIsReadAsOne() {
		long a = now - 200 * MIN;
		settings.set(WafEventSyncService.KEY_GAP_FROM, String.valueOf(a));
		settings.set(WafEventSyncService.KEY_GAP_TO, String.valueOf(a + 10 * MIN));
		WafEventSyncService s = sync();
		assertEquals(List.of(gap(a, a + 10 * MIN)), s.status(now).gaps());
		assertEquals(a, s.status(now).gapFrom());
		assertEquals(a + 10 * MIN, s.status(now).gapTo());
		// 之後記新缺口時舊的那段保留
		long b = now - 100 * MIN;
		syncWithGap(s, b, b + 10 * MIN);
		assertEquals(List.of(gap(a, a + 10 * MIN), gap(b, b + 10 * MIN)), s.status(now).gaps());
	}

	@Test
	void noGapGivesEmptyList() {
		WafEventSyncService s = sync();
		assertEquals(List.of(), s.status(now).gaps());
		assertEquals(List.of(), s.status(now).toMap().get("gaps"));
		assertNull(s.status(now).gapFrom());
		assertNull(s.status(now).gapTo());
	}

	@Test
	void retentionIsValidatedAndUsedByCleanup() {
		assertEquals(30, WafEventSyncService.parseRetention(" 30 "));
		assertEquals(1, WafEventSyncService.parseRetention("1"));
		assertEquals(365, WafEventSyncService.parseRetention("365"));
		for (String bad : new String[] { null, "", "0", "366", "abc", "7.5", "-1" }) {
			assertNull(WafEventSyncService.parseRetention(bad), String.valueOf(bad));
		}
		WafEventSyncService s = sync();
		assertEquals(30, s.retentionDays());
		assertThrows(IllegalArgumentException.class, () -> s.setRetentionDays(400));
		s.setRetentionDays(10);
		assertEquals(10, s.status(now).retentionDays());
		events.store(WafAlertParser.parseBatch(array(vpatch(1, "198.51.100.9", ago(11 * DAY), SHOP),
				vpatch(2, "198.51.100.10", ago(DAY), SHOP))).hits());
		assertEquals(1, s.cleanup(now));
		assertEquals(1, sql.findAll(WafEvent.class).size());
	}

	@Test
	void statusMapCarriesEveryField() {
		Map<String, Object> m = sync().status(now).toMap();
		assertEquals(List.of("configured", "retentionDays", "lastSyncAt", "syncedUntil", "lastError", "lastErrorAt", "gapFrom", "gapTo",
				"gaps"),
				new ArrayList<>(m.keySet()));
	}

	@Test
	void gapProbeOnlyCountsAlertsAtOrBeforeTheSyncPoint() {
		long t0 = now - 120 * MIN;
		settings.set(WafEventSyncService.KEY_SYNCED_UNTIL, String.valueOf(t0));
		settings.set(WafEventSyncService.KEY_LAST_ALERT_AT, String.valueOf(t0 - MIN));
		// 探測回來的 alert 比上次同步晚（取整造成的邊界），不算「還有更舊的 alert」
		lapi.alertsResponder = q -> q.endsWith("limit=1") ? array(scenario(5, "198.51.100.20", ago(119 * MIN)))
				: array(vpatch(1, "198.51.100.9", ago(30 * MIN), SHOP));
		WafEventSyncService s = sync();
		s.sync(now);
		assertEquals(t0, s.status(now).gapFrom());
	}

	@Test
	void noGapIsRecordedBeforeAnyAlertWasEverSeen() {
		settings.set(WafEventSyncService.KEY_SYNCED_UNTIL, String.valueOf(now - 120 * MIN));
		lapi.alertsResponder = q -> q.endsWith("limit=1") ? "[]" : array(vpatch(1, "198.51.100.9", ago(30 * MIN), SHOP));
		WafEventSyncService s = sync();
		s.sync(now);
		assertNull(s.status(now).gapFrom());
	}

	@Test
	void noGapForLongDowntimeBeforeAnyAlertWasEverSeen() {
		settings.set(WafEventSyncService.KEY_SYNCED_UNTIL, String.valueOf(now - 8 * DAY));
		WafEventSyncService s = sync();
		s.sync(now);
		assertNull(s.status(now).gapFrom());
	}

	@Test
	void newestSeenAlertTimeIsRecordedAndKeptWhenNothingNewComes() {
		lapi.alertsJson = array(vpatch(1, "198.51.100.9", ago(MIN), SHOP), scenario(3, "198.51.100.20", ago(2 * MIN)));
		WafEventSyncService s = sync();
		s.sync(now);
		assertEquals(now - MIN, setting(WafEventSyncService.KEY_LAST_ALERT_AT));
		now += MIN;
		lapi.alertsJson = "[]";
		s.sync(now);
		assertEquals(now - 2 * MIN, setting(WafEventSyncService.KEY_LAST_ALERT_AT));
	}

	/** 模擬 LAPI：until 以收到請求的時間換算；每個請求處理完時鐘前進 5 秒 */
	@Test
	void pagingFollowsTheClockWhileTheSyncIsRunning() {
		long t0 = now;
		List<Long> times = new ArrayList<>();
		List<JSONObject> alerts = new ArrayList<>();
		for (int age = 1; age <= 40; age++) {
			for (int i = 0; i < 100; i++) {
				Instant at = Instant.ofEpochMilli(t0 - age * 1000L);
				times.add(at.toEpochMilli());
				alerts.add(age == 40 && i == 0 ? vpatch(1, "198.51.100.9", at, SHOP) : scenario(1000L * age + i, "198.51.100.20", at));
			}
		}
		Pattern untilParam = Pattern.compile("until=(\\d+)s");
		lapi.alertsResponder = q -> {
			Matcher m = untilParam.matcher(q);
			long cutoff = Long.MAX_VALUE;
			if (m.find()) {
				try {
					cutoff = now - Long.parseLong(m.group(1)) * 1000;
				} catch (NumberFormatException e) {
					cutoff = Long.MAX_VALUE;
				}
			}
			List<JSONObject> page = new ArrayList<>();
			for (int i = 0; i < alerts.size() && page.size() < 500; i++) {
				if (times.get(i) <= cutoff) {
					page.add(alerts.get(i));
				}
			}
			now += 5000;
			return array(page.toArray(new JSONObject[0]));
		};
		assertEquals(1, sync().sync(t0).added());
		assertNull(setting(WafEventSyncService.KEY_GAP_FROM));
		assertEquals(List.of(1), batches);
	}

	/** 起點固定在 from：翻頁途中時間前進多少，下一頁的 since 就多多少 */
	@Test
	void sinceIsRecomputedForEachPage() {
		long t0 = now;
		JSONObject[] page = new JSONObject[500];
		for (int i = 0; i < page.length; i++) {
			page[i] = scenario(1000 + i, "198.51.100.20", ago(MIN + i / 250 * 1000L));
		}
		String first = array(page);
		lapi.alertsResponder = q -> {
			now += 120_000;
			return q.contains("until=") ? "[]" : first;
		};
		assertEquals(WafEventSyncService.OK, sync().sync(t0).outcome());
		// 最舊的 alert 在 t0 前 61 秒，第二頁送出時是 181 秒前
		assertEquals(List.of("include_capi=false&since=2592000s&limit=500", "include_capi=false&since=2592120s&until=181s&limit=500"),
				lapi.alertQueries);
	}

	@Test
	void stoppingAfterTheLastAllowedPageRecordsAGap() {
		long t0 = now;
		lapi.alertsResponder = q -> {
			int k = lapi.alertQueries.size();
			JSONObject[] page = new JSONObject[500];
			for (int i = 0; i < page.length; i++) {
				page[i] = scenario(k * 1000L + i, "198.51.100.20", Instant.ofEpochMilli(t0 - (10 + k) * 1000L));
			}
			return array(page);
		};
		WafEventSyncService s = sync();
		assertEquals(WafEventSyncService.OK, s.sync(t0).outcome());
		assertEquals(WafEventSyncService.MAX_PAGES, lapi.alertQueries.size());
		assertEquals(t0 - 30 * DAY, s.status(t0).gapFrom());
		assertEquals(t0 - (10 + WafEventSyncService.MAX_PAGES) * 1000L, s.status(t0).gapTo());
		assertEquals(List.of(), batches);
		assertEquals(t0, setting(WafEventSyncService.KEY_SYNCED_UNTIL));
	}

	@Test
	void secondSyncWhileRunningIsBusyAndTheLockIsReleasedAfterAFailure() {
		AtomicReference<WafEventSyncService.SyncResult> inner = new AtomicReference<>();
		WafEventSyncService s = sync();
		lapi.alertsResponder = q -> {
			inner.set(s.sync(now));
			return "[]";
		};
		assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
		assertEquals(WafEventSyncService.BUSY, inner.get().outcome());
		assertEquals(List.of(), batches);
		lapi.alertsResponder = null;
		lapi.alertsStatus = 500;
		assertEquals(WafEventSyncService.FAILED, s.sync(now).outcome());
		lapi.alertsStatus = 0;
		assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
	}

	@Test
	void noProbeGapWhenTheLastSeenAlertIsOlderThanCrowdSecKeepsAlerts() {
		long t0 = now - 120 * MIN;
		settings.set(WafEventSyncService.KEY_SYNCED_UNTIL, String.valueOf(t0));
		settings.set(WafEventSyncService.KEY_LAST_ALERT_AT, String.valueOf(now - 10 * DAY));
		lapi.alertsResponder = q -> q.endsWith("limit=1") ? "[]" : array(vpatch(1, "198.51.100.9", ago(30 * MIN), SHOP));
		WafEventSyncService s = sync();
		s.sync(now);
		assertNull(s.status(now).gapFrom());
	}

	@Test
	void logTextOnlyCarriesKnownSafeMessages() {
		assertEquals("crowdsec alerts HTTP 500", WafEventSyncService.loggable(new IllegalStateException("crowdsec alerts HTTP 500")));
		assertEquals("IllegalStateException", WafEventSyncService.loggable(new IllegalStateException("secret body")));
		assertEquals("RuntimeException", WafEventSyncService.loggable(new RuntimeException("crowdsec alerts HTTP 500")));
	}

	// ---- E-501：逐頁提交、同秒分組、成功水位 ----

	/** desc 排好的 alert 依 until（以測試時鐘換算）回一頁，最多 500 筆；serve 前可插手 */
	private java.util.function.Function<String, String> pager(List<JSONObject> alerts, List<Long> times,
			java.util.function.IntConsumer beforePage) {
		Pattern untilParam = Pattern.compile("until=(\\d+)s");
		int[] pages = { 0 };
		return q -> {
			if (q.endsWith("limit=1")) {
				return "[]";
			}
			beforePage.accept(++pages[0]);
			Matcher m = untilParam.matcher(q);
			long cutoff = m.find() ? now - Long.parseLong(m.group(1)) * 1000 : Long.MAX_VALUE;
			List<JSONObject> page = new ArrayList<>();
			for (int i = 0; i < alerts.size() && page.size() < 500; i++) {
				if (times.get(i) <= cutoff) {
					page.add(alerts.get(i));
				}
			}
			return array(page.toArray(new JSONObject[0]));
		};
	}

	/** fixture 的時間取整到秒；這裡改成帶毫秒的建立時間 */
	private static JSONObject atMillis(JSONObject alert, long epochMilli) {
		String iso = java.time.format.DateTimeFormatter.ISO_INSTANT.format(Instant.ofEpochMilli(epochMilli));
		return alert.set("created_at", iso).set("start_at", iso).set("stop_at", iso);
	}

	/** 欄位與規則順序的摘要，比對用 */
	private static List<String> snapshot(InMemorySqlHelper db) {
		List<String> out = new ArrayList<>();
		List<com.cym.model.WafEventRule> rules = db.findAll(com.cym.model.WafEventRule.class);
		for (WafEvent e : db.findAll(WafEvent.class)) {
			out.add(e.getEventKey() + " t=" + e.getEventTime() + " host=" + e.getHost() + " ua=" + e.getUserAgent() + " msg=" + e.getMessage()
					+ " cat=" + e.getCategories() + " src=" + e.getRuleSource() + " action=" + e.getAction() + " rules="
					+ rules.stream().filter(r -> e.getId().equals(r.getEventId())).map(r -> r.getAlertId() + ":" + r.getRuleName()).toList());
		}
		out.sort(null);
		return out;
	}

	/**
	 * 同一個請求的 alert 跨頁（同一秒、不同毫秒）：第一頁的 CRS alert 在最舊那一秒，留到下一頁和較早的 vpatch 一起合併；
	 * 下一頁重複拉到的 alert 略過。結果與整輪一次存入（基線）相同。
	 */
	@Test
	void crossPageSecondKeepsOriginalMergeAndRuleOrder() {
		long sec = (now / 1000 - 30) * 1000;
		long crsAt = sec + 800;
		long vpatchAt = sec + 200;
		List<JSONObject> page1 = new ArrayList<>();
		for (int i = 0; i < 497; i++) {
			page1.add(scenario(5000 + i, "198.51.100.20", ago(5_000)));
		}
		page1.add(atMillis(crsSqli(7, "198.51.100.10", BASE, SHOP), sec + 900));
		page1.add(atMillis(crsLfi(2, "198.51.100.9", BASE, SHOP), crsAt));
		page1.add(atMillis(scenario(9, "198.51.100.20", BASE), sec + 100));
		// 下一頁從最舊那一秒重拉：重複的 alert、同一個請求較早的 vpatch、同毫秒的另一個 CRS alert、更舊的另一個請求
		List<JSONObject> page2 = List.of(atMillis(crsLfi(2, "198.51.100.9", BASE, SHOP), crsAt),
				atMillis(crsSqli(7, "198.51.100.10", BASE, SHOP), sec + 900), atMillis(vpatch(1, "198.51.100.9", BASE, SHOP), vpatchAt),
				atMillis(crsLfi(3, "198.51.100.9", BASE, SHOP), vpatchAt), atMillis(scenario(9, "198.51.100.20", BASE), sec + 100),
				vpatch(4, "198.51.100.11", ago(40 * MIN), SHOP));
		String first = array(page1.toArray(new JSONObject[0]));
		String second = array(page2.toArray(new JSONObject[0]));
		lapi.alertsResponder = q -> q.contains("until=") ? second : first;
		WafEventSyncService.SyncResult r = sync().sync(now);
		assertEquals(WafEventSyncService.OK, r.outcome());
		assertEquals(3, r.added());
		// 尾秒的命中沒有在第一頁交付
		assertEquals(List.of(7), batches);

		InMemorySqlHelper baseline = new InMemorySqlHelper();
		WafEventService reference = new WafEventService();
		reference.sqlHelper = baseline;
		reference.countryOf = ip -> "TW";
		List<WafAlertParser.Hit> all = new ArrayList<>(WafAlertParser.parseBatch(first).hits());
		all.addAll(WafAlertParser.parseBatch(second).hits());
		assertEquals(3, reference.store(all));
		assertEquals(snapshot(baseline), snapshot(sql));
		WafEvent env = sql.findAll(WafEvent.class).stream().filter(e -> "198.51.100.9".equals(e.getIp())).findFirst().orElseThrow();
		assertEquals(",vpatch,crs-lfi,", env.getCategories());
		assertEquals("Detect access to .env files", env.getMessage());
	}

	/** 缺口探測或設定發布失敗：已提交的批次可讀，成功水位不前移；恢復後重試完成且不重複 */
	@Test
	void probeOrPublishFailureDoesNotAdvanceWatermark() {
		long t0 = now - 120 * MIN;
		settings.set(WafEventSyncService.KEY_SYNCED_UNTIL, String.valueOf(t0));
		settings.set(WafEventSyncService.KEY_LAST_ALERT_AT, String.valueOf(t0 - MIN));
		String body = array(vpatch(1, "198.51.100.9", ago(30 * MIN), SHOP));
		lapi.alertsResponder = q -> {
			if (!q.endsWith("limit=1")) {
				lapi.alertsStatus = 500; // 下一個請求（缺口探測）失敗
			}
			return body;
		};
		WafEventSyncService s = sync();
		WafEventSyncService.SyncResult probeFailed = s.sync(now);
		assertEquals(WafEventSyncService.FAILED, probeFailed.outcome());
		assertEquals(0, probeFailed.added());
		assertEquals(1, sql.findAll(WafEvent.class).size());
		assertEquals(t0, setting(WafEventSyncService.KEY_SYNCED_UNTIL));
		assertNull(setting(WafEventSyncService.KEY_LAST_SYNC));
		assertEquals(t0 - MIN, setting(WafEventSyncService.KEY_LAST_ALERT_AT));

		// 設定發布失敗
		lapi.alertsStatus = 0;
		lapi.alertsResponder = q -> q.endsWith("limit=1") ? array(scenario(5, "198.51.100.20", ago(180 * MIN))) : body;
		boolean[] publishFails = { true };
		SettingService failingSettings = new SettingService() {
			@Override
			public void applyChanges(Map<String, String> set, java.util.Set<String> remove) {
				if (publishFails[0]) {
					throw new IllegalStateException("publish failed");
				}
				super.applyChanges(set, remove);
			}
		};
		failingSettings.sqlHelper = sql;
		s.settingService = failingSettings;
		WafEventSyncService.SyncResult publishFailed = s.sync(now);
		assertEquals(WafEventSyncService.FAILED, publishFailed.outcome());
		assertEquals(t0, setting(WafEventSyncService.KEY_SYNCED_UNTIL));
		assertEquals("crowdsec_error", s.status(now).lastError());

		publishFails[0] = false;
		WafEventSyncService.SyncResult ok = s.sync(now);
		assertEquals(WafEventSyncService.OK, ok.outcome());
		assertEquals(0, ok.added());
		assertEquals(now, setting(WafEventSyncService.KEY_SYNCED_UNTIL));
		assertEquals(now - 30 * MIN, setting(WafEventSyncService.KEY_LAST_ALERT_AT));
		assertNull(s.status(now).lastError());
		assertEquals(1, sql.findAll(WafEvent.class).size());
		assertEquals(1, sql.findAll(com.cym.model.WafEventRule.class).size());
	}

	/** 每批與同步器的緩衝都不超過一頁加待封閉的尾秒（2 × PAGE_SIZE）；同一秒 300 筆跨頁也一筆不漏 */
	@Test
	void batchesNeverExceedPagePlusTailSecond() {
		List<JSONObject> alerts = new ArrayList<>();
		List<Long> times = new ArrayList<>();
		int n = 2_700;
		long base = (now / 1000 - 10) * 1000;
		for (int i = 0; i < n; i++) {
			long at = base - (i / 300) * 1000L + 999 - (i % 300) * 3;
			times.add(at);
			alerts.add(atMillis(vpatch(10_000 + i, "10.0." + (i / 250) + "." + (i % 250), BASE, SHOP), at));
		}
		lapi.alertsResponder = pager(alerts, times, page -> {
		});
		WafEventSyncService s = sync();
		WafEventSyncService.SyncResult r = s.sync(now);
		assertEquals(WafEventSyncService.OK, r.outcome());
		assertEquals(n, r.added());
		assertEquals(n, sql.findAll(WafEvent.class).size());
		assertTrue(batches.size() > 1, batches.toString());
		assertTrue(batches.stream().allMatch(b -> b <= 2 * WafEventSyncService.PAGE_SIZE), batches.toString());
		assertTrue(s.peakBuffered <= 2 * WafEventSyncService.PAGE_SIZE, String.valueOf(s.peakBuffered));
		assertTrue(s.peakBuffered > WafEventSyncService.PAGE_SIZE, String.valueOf(s.peakBuffered));
		assertNull(setting(WafEventSyncService.KEY_GAP_FROM));
	}

	/** 同步途中改規則設定：整輪只讀一次，各批拿到同一份 */
	@Test
	void ruleSettingsSnapshotIsSharedAcrossBatches() {
		Map<String, String>[] current = new Map[] { Map.of("crowdsecurity/vpatch-env-access", "log") };
		int[] reads = { 0 };
		events.wafTuningService = new WafTuningService() {
			@Override
			public Map<String, String> effectiveActions() {
				reads[0]++;
				return current[0];
			}
		};
		List<JSONObject> alerts = new ArrayList<>();
		List<Long> times = new ArrayList<>();
		for (int i = 0; i < 1_200; i++) {
			long at = (now / 1000 - 10 - i / 100) * 1000L + 500;
			times.add(at);
			alerts.add(atMillis(vpatch(20_000 + i, "10.1." + (i / 250) + "." + (i % 250), BASE, SHOP), at));
		}
		lapi.alertsResponder = pager(alerts, times, page -> {
			if (page == 2) {
				current[0] = Map.of("crowdsecurity/vpatch-env-access", "block");
			}
		});
		assertEquals(1_200, sync().sync(now).added());
		assertTrue(batchRules.size() > 1, batches.toString());
		assertTrue(batchRules.stream().allMatch(m -> m == batchRules.get(0)));
		assertEquals(1, reads[0]);
		assertTrue(sql.findAll(WafEvent.class).stream().allMatch(e -> WafEventService.ACTION_LOG.equals(e.getAction())));
		// 下一輪才用新設定
		assertEquals(WafEventService.ACTION_BLOCK,
				mergeAction(events.ruleSnapshot().get()));
	}

	private static String mergeAction(Map<String, String> effective) {
		WafEvent e = new WafEvent();
		WafEventService.merge(e, WafAlertParser.parseBatch(array(vpatch(1, "198.51.100.9", BASE, SHOP))).hits().get(0), effective);
		return e.getAction();
	}

	// ---- E-941：同步後自動封鎖 ----

	/** 跑 body 期間 WafEventSyncService 記的 warn，依先後 */
	private static List<String> warnings(Runnable body) {
		Logger logger = (Logger) LoggerFactory.getLogger(WafEventSyncService.class);
		ListAppender<ILoggingEvent> appender = new ListAppender<>();
		appender.start();
		logger.addAppender(appender);
		try {
			body.run();
			return appender.list.stream().filter(e -> e.getLevel() == Level.WARN).map(ILoggingEvent::getFormattedMessage).toList();
		} finally {
			logger.detachAppender(appender);
		}
	}

	/** 自動封鎖讀本機名單失敗：真的 client 打假 LAPI，同步的回傳、水位與 lastError 都照成功，warn 不含 LAPI 回應內容 */
	@Test
	void syncIgnoresAutoBanFailure() {
		WafEventSyncService s = sync();
		WafAutoBanService autoBan = new WafAutoBanService();
		autoBan.settingService = settings;
		autoBan.crowdSecClient = s.crowdSecClient;
		autoBan.wafEventService = events;
		autoBan.denyAllowService = new DenyAllowService();
		autoBan.denyAllowService.sqlHelper = sql;
		autoBan.operateLogService = new OperateLogService();
		autoBan.operateLogService.sqlHelper = sql;
		autoBan.save(true, 10, 20, 4);
		s.wafAutoBanService = autoBan;

		lapi.decisionsStatus = 503;
		assertSyncedDespiteAutoBan(s, 1, "crowdsec decisions HTTP 503");
		lapi.decisionsStatus = 0;
		lapi.decisionsJson = "{\"message\":\"private body\"}";
		assertSyncedDespiteAutoBan(s, 2, "IllegalStateException");
		assertEquals(List.of(), lapi.alertBodies);
	}

	/** 第 round 次同步存入一個新事件、讀一次名單失敗，只多記一則含 reason 的 warn */
	private void assertSyncedDespiteAutoBan(WafEventSyncService s, int round, String reason) {
		now += MIN;
		lapi.alertsJson = array(vpatch(round, "198.51.100.9", ago(1000), SHOP));
		List<String> warnings = warnings(() -> assertEquals(new WafEventSyncService.SyncResult(WafEventSyncService.OK, 1, null), s.sync(now)));
		assertEquals(round, lapi.decisionQueries.size());
		assertEquals(1, warnings.size(), warnings.toString());
		assertTrue(warnings.get(0).contains(reason), warnings.get(0));
		assertFalse(warnings.get(0).contains("private body"), warnings.get(0));
		assertNull(settings.get(WafEventSyncService.KEY_LAST_ERROR));
		assertNull(settings.get(WafEventSyncService.KEY_LAST_ERROR_AT));
		assertEquals(now, setting(WafEventSyncService.KEY_SYNCED_UNTIL));
	}

	/** 自動封鎖同樣原因連續失敗只有第一次記 warn，其餘 debug；換原因或成功過後再記 warn，中間同步自己失敗不影響 */
	@Test
	void repeatedAutoBanFailureWarnsOnce() {
		RuntimeException[] failure = { null };
		WafEventSyncService s = sync();
		s.wafAutoBanService = new WafAutoBanService() {
			@Override
			public void run(long at) {
				if (failure[0] != null) {
					throw failure[0];
				}
			}
		};
		String unavailable = "crowdsec decisions HTTP 503";

		failure[0] = new CrowdSecClient.LapiUnavailableException(unavailable);
		assertEquals(List.of("WARN waf auto-ban failed: " + unavailable), autoBanLogOfOneSync(s));
		failure[0] = new CrowdSecClient.LapiUnavailableException(unavailable);
		assertEquals(List.of("DEBUG waf auto-ban failed: " + unavailable), autoBanLogOfOneSync(s));
		lapi.alertsStatus = 500;
		assertEquals(WafEventSyncService.FAILED, s.sync(now).outcome());
		lapi.alertsStatus = 0;
		assertEquals(List.of("DEBUG waf auto-ban failed: " + unavailable), autoBanLogOfOneSync(s));

		failure[0] = new IllegalStateException("private body");
		assertEquals(List.of("WARN waf auto-ban failed: IllegalStateException"), autoBanLogOfOneSync(s));
		assertEquals(List.of("DEBUG waf auto-ban failed: IllegalStateException"), autoBanLogOfOneSync(s));

		failure[0] = null;
		assertEquals(List.of(), autoBanLogOfOneSync(s));
		failure[0] = new IllegalStateException("private body");
		assertEquals(List.of("WARN waf auto-ban failed: IllegalStateException"), autoBanLogOfOneSync(s));
	}

	/** 過一分鐘成功同步一次，回這次自動封鎖失敗的「等級 內容」 */
	private List<String> autoBanLogOfOneSync(WafEventSyncService s) {
		Logger logger = (Logger) LoggerFactory.getLogger(WafEventSyncService.class);
		Level old = logger.getLevel();
		ListAppender<ILoggingEvent> appender = new ListAppender<>();
		appender.start();
		logger.setLevel(Level.DEBUG);
		logger.addAppender(appender);
		try {
			now += MIN;
			assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
			return appender.list.stream().map(e -> e.getLevel() + " " + e.getFormattedMessage()).filter(m -> m.contains("waf auto-ban failed"))
					.toList();
		} finally {
			logger.detachAppender(appender);
			logger.setLevel(old);
		}
	}

	/** 只有成功發布之後才跑自動封鎖；沒設定、另一個同步進行中、拉取或發布失敗都不跑 */
	@Test
	void syncRunsAutoBanOnlyWhenOk() {
		List<Long> runs = new ArrayList<>();
		List<Long> publishedAtRun = new ArrayList<>();
		List<Integer> eventsAtRun = new ArrayList<>();
		WafEventSyncService s = sync();
		s.wafAutoBanService = new WafAutoBanService() {
			@Override
			public void run(long at) {
				runs.add(at);
				publishedAtRun.add(setting(WafEventSyncService.KEY_SYNCED_UNTIL));
				eventsAtRun.add(sql.findAll(WafEvent.class).size());
			}
		};

		env.remove("CROWDSEC_MACHINE_PASSWORD");
		assertEquals(WafEventSyncService.NOT_CONFIGURED, s.sync(now).outcome());
		assertEquals(List.of(), runs);
		env.put("CROWDSEC_MACHINE_PASSWORD", PASSWORD);

		lapi.alertsStatus = 500;
		assertEquals(WafEventSyncService.FAILED, s.sync(now).outcome());
		assertEquals(List.of(), runs);
		lapi.alertsStatus = 0;

		s.settingService = new SettingService() {
			@Override
			public void applyChanges(Map<String, String> set, java.util.Set<String> remove) {
				throw new IllegalStateException("publish failed");
			}
		};
		s.settingService.sqlHelper = sql;
		assertEquals(WafEventSyncService.FAILED, s.sync(now).outcome());
		assertEquals(List.of(), runs);
		s.settingService = settings;

		// 外層同步拉取途中再同步一次：內層 busy 不跑，外層成功後才跑一次，那時事件與水位都已寫入
		AtomicReference<WafEventSyncService.SyncResult> inner = new AtomicReference<>();
		List<Long> runsWhileBusy = new ArrayList<>();
		lapi.alertsResponder = q -> {
			inner.set(s.sync(now));
			runsWhileBusy.addAll(runs);
			return array(vpatch(1, "198.51.100.9", ago(MIN), SHOP));
		};
		assertEquals(WafEventSyncService.OK, s.sync(now).outcome());
		assertEquals(WafEventSyncService.BUSY, inner.get().outcome());
		assertEquals(List.of(), runsWhileBusy);
		assertEquals(List.of(now), runs);
		assertEquals(List.of(now), publishedAtRun);
		assertEquals(List.of(1), eventsAtRun);
	}
}
