package com.cym.service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/**
 * 把 CrowdSec AppSec 產生的 alert 抄進 WafEvent／WafEventRule（E-394）。
 * <p>
 * 每次從上次成功同步的時間往前重疊 5 分鐘拉取（第一次拉保留天數內全部），alert id 去重。LAPI 一頁最多 500 筆、新到舊，
 * 滿頁就以這頁最舊的時間當 until 往前翻。每頁已封閉的命中在各自的交易內存入（E-501），後面的頁失敗時先前的批次保留；
 * 整輪成功才推進上次同步時間；失敗時保留，恢復後從那裡補拉，已存入的 alert 去重略過。
 * <p>
 * 缺口：距上次成功同步超過 10 分鐘才檢查。CrowdSec 還留著比上次同步更早的 alert 就沒有缺口；一筆都沒有、
 * 且這段期間最舊的 alert 晚於上次同步時間，記缺口 [上次同步, 最舊 alert]；中斷超過 CrowdSec 的 7 天保留期，記 [上次同步, 7 天前]。
 * 以上兩種缺口都要求先前看過 alert（KEY_LAST_ALERT_AT）；另外頁數用完或同一秒的 alert 超過一頁而沒抓完時，記缺口 [本次拉取起點, 已抓到的最舊 alert]。
 * <p>
 * 缺口逐段存在 KEY_GAPS（E-866），重疊或相接的合成一段，最多 {@link #MAX_GAPS} 段；KEY_GAP_FROM／KEY_GAP_TO 是最新一段。
 * <p>
 * 每次同步成功後跑一次自動封鎖（E-941，{@link WafAutoBanService#run(long)}）；它失敗只記 warn，不影響同步結果。
 * 接著把 Webhook 的門檻判斷交給背景執行緒（E-945，{@link WafWebhookService#onSyncOk(long)}），不等結果。
 */
@Component
public class WafEventSyncService {
	private static final Logger logger = LoggerFactory.getLogger(WafEventSyncService.class);

	public static final String KEY_RETENTION = "crowdsecWafRetentionDays";
	public static final String KEY_SYNCED_UNTIL = "crowdsecWafSyncedUntil";
	public static final String KEY_LAST_SYNC = "crowdsecWafLastSyncAt";
	public static final String KEY_LAST_ERROR = "crowdsecWafLastError";
	public static final String KEY_LAST_ERROR_AT = "crowdsecWafLastErrorAt";
	/** JSON 陣列 [{"from":毫秒,"to":毫秒}]，由舊到新，各段不重疊也不相接 */
	public static final String KEY_GAPS = "crowdsecWafGaps";
	public static final String KEY_GAP_FROM = "crowdsecWafGapFrom";
	public static final String KEY_GAP_TO = "crowdsecWafGapTo";
	public static final String KEY_LAST_ALERT_AT = "crowdsecWafLastAlertAt";

	public static final int DEFAULT_RETENTION_DAYS = 30;
	public static final int MIN_RETENTION_DAYS = 1;
	public static final int MAX_RETENTION_DAYS = 365;

	public static final String OK = "ok";
	public static final String NOT_CONFIGURED = "notConfigured";
	public static final String BUSY = "busy";
	public static final String FAILED = "failed";

	static final long DAY_MS = 86_400_000L;
	static final long OVERLAP_MS = 5 * 60_000L;
	static final long GAP_CHECK_AFTER_MS = 10 * 60_000L;
	/** CrowdSec db_config.flush.max_age 預設 7 天 */
	static final long CROWDSEC_MAX_AGE_MS = 7 * DAY_MS;
	static final int PAGE_SIZE = 500;
	static final int MAX_PAGES = 120;
	/** 最多留幾段缺口，超過丟最舊的 */
	static final int MAX_GAPS = 20;

	@Inject
	SettingService settingService;
	@Inject
	CrowdSecClient crowdSecClient;
	@Inject
	WafEventService wafEventService;
	@Inject
	WafAutoBanService wafAutoBanService;
	@Inject
	WafWebhookService wafWebhookService;

	/** 翻頁時換算 since、until 用，每頁送出前讀取 */
	java.util.function.LongSupplier clock = System::currentTimeMillis;

	private final AtomicBoolean running = new AtomicBoolean();

	/** 這次啟動後連續失敗中、上次記 warn 的錯誤碼；成功後清掉。存在設定裡的錯誤碼會跨重啟，不能拿來判斷 */
	private volatile String lastLoggedError;

	/** 自動封鎖連續失敗中、上次記 warn 的原因；run 成功後清掉。與同步的 lastLoggedError 各記各的 */
	private volatile String lastLoggedAutoBanError;

	/** outcome：ok／notConfigured／busy／failed；error 是失敗時的錯誤碼 */
	public record SyncResult(String outcome, int added, String error) {
		public Map<String, Object> toMap() {
			Map<String, Object> map = new LinkedHashMap<>();
			map.put("outcome", outcome);
			map.put("added", added);
			map.put("error", error);
			return map;
		}
	}

	/** 時間都是 epoch 毫秒；gaps 是仍在保留期內的缺口（每段 from、to，由舊到新），gapFrom／gapTo 是其中最新一段，沒有時 null */
	public record Status(boolean configured, int retentionDays, Long lastSyncAt, Long syncedUntil, String lastError,
			Long lastErrorAt, Long gapFrom, Long gapTo, List<Map<String, Long>> gaps) {
		/** 沒有缺口清單（gaps 為空） */
		public Status(boolean configured, int retentionDays, Long lastSyncAt, Long syncedUntil, String lastError, Long lastErrorAt,
				Long gapFrom, Long gapTo) {
			this(configured, retentionDays, lastSyncAt, syncedUntil, lastError, lastErrorAt, gapFrom, gapTo, List.of());
		}

		public Map<String, Object> toMap() {
			Map<String, Object> map = new LinkedHashMap<>();
			map.put("configured", configured);
			map.put("retentionDays", retentionDays);
			map.put("lastSyncAt", lastSyncAt);
			map.put("syncedUntil", syncedUntil);
			map.put("lastError", lastError);
			map.put("lastErrorAt", lastErrorAt);
			map.put("gapFrom", gapFrom);
			map.put("gapTo", gapTo);
			map.put("gaps", gaps);
			return map;
		}
	}

	/** 同步一次；同時只跑一個（排程與「立即同步」可能重疊），另一個回 busy */
	public SyncResult sync(long now) {
		if (!crowdSecClient.isConfigured()) {
			return new SyncResult(NOT_CONFIGURED, 0, null);
		}
		if (!running.compareAndSet(false, true)) {
			return new SyncResult(BUSY, 0, null);
		}
		try {
			Long syncedUntil = longSetting(KEY_SYNCED_UNTIL);
			long retentionStart = now - retentionDays() * DAY_MS;
			long from = syncedUntil == null ? retentionStart : Math.max(retentionStart, syncedUntil - OVERLAP_MS);
			Long lastAlertAt = longSetting(KEY_LAST_ALERT_AT);
			// 整輪共用同一份有效規則設定；已封閉的群組逐批在各自的交易內存入，失敗時先前的批次保留
			WafEventService.RuleSnapshot rules = wafEventService.ruleSnapshot();
			int[] added = { 0 };
			Fetched fetched = fetch(from, batch -> added[0] += wafEventService.storeBatch(batch, rules));
			Map<String, String> changes = new LinkedHashMap<>();
			if (fetched.truncated()) {
				recordGap(changes, from, fetched.oldest().toEpochMilli());
			} else if (syncedUntil != null && lastAlertAt != null && now - syncedUntil > GAP_CHECK_AFTER_MS) {
				detectGap(changes, now, syncedUntil, lastAlertAt, fetched.oldest());
			}
			if (fetched.newest() != null && (lastAlertAt == null || fetched.newest().toEpochMilli() > lastAlertAt)) {
				changes.put(KEY_LAST_ALERT_AT, String.valueOf(fetched.newest().toEpochMilli()));
			}
			changes.put(KEY_SYNCED_UNTIL, String.valueOf(now));
			changes.put(KEY_LAST_SYNC, String.valueOf(now));
			// 整輪與缺口檢查都完成後，成功水位、同步時間、最新 alert、缺口與清除錯誤一起發布
			settingService.applyChanges(changes, Set.of(KEY_LAST_ERROR, KEY_LAST_ERROR_AT));
			lastLoggedError = null;
			autoBan(now);
			if (wafWebhookService != null) {
				wafWebhookService.onSyncOk(now);
			}
			return new SyncResult(OK, added[0], null);
		} catch (RuntimeException e) {
			String code = errorCode(e);
			// 啟動後第一次失敗、成功後再失敗、或錯誤碼改變時記 warn，其他只記 debug
			if (code.equals(lastLoggedError)) {
				logger.debug("waf event sync failed: {} ({})", code, loggable(e));
			} else {
				logger.warn("waf event sync failed: {} ({})", code, loggable(e));
				lastLoggedError = code;
			}
			settingService.set(KEY_LAST_ERROR, code);
			settingService.set(KEY_LAST_ERROR_AT, String.valueOf(now));
			return new SyncResult(FAILED, 0, code);
		} finally {
			running.set(false);
		}
	}

	/** 同步已成功發布，自動封鎖的任何失敗都不改同步的結果 */
	private void autoBan(long now) {
		if (wafAutoBanService == null) {
			return;
		}
		try {
			wafAutoBanService.run(now);
			lastLoggedAutoBanError = null;
		} catch (RuntimeException e) {
			String reason = loggable(e);
			// 每分鐘同步一次：同樣原因連續失敗只有第一次記 warn
			if (reason.equals(lastLoggedAutoBanError)) {
				logger.debug("waf auto-ban failed: {}", reason);
			} else {
				logger.warn("waf auto-ban failed: {}", reason);
				lastLoggedAutoBanError = reason;
			}
		}
	}

	/** fetch 的結果：oldest／newest 是這段期間所有 alert 最舊／最新的建立時間（沒有 alert 時 null）；truncated 表示有 alert 沒抓完 */
	record Fetched(Instant oldest, Instant newest, boolean truncated) {
	}

	/** 收到一批已封閉的命中（同一秒的命中一定在同一批），存入後才回來 */
	interface BatchSink {
		void accept(List<WafAlertParser.Hit> batch);
	}

	/** 測試用：同步器緩衝過的命中最多幾筆 */
	int peakBuffered;

	/**
	 * 拉 from 之後的所有 alert，WAF 命中依秒封閉後分批交給 sink。滿頁就以這頁最舊的時間往前翻，
	 * since、until 在每頁送出前依現在時間換算，起點不會隨翻頁時間往後移；頁數用完，或同一秒內的 alert 超過一頁時停止並標記 truncated。
	 * <p>
	 * 下一頁會從這頁最舊的那一秒再拉一次，所以只有比這頁最舊 alert（含非 WAF）那一秒更新的命中已封閉，
	 * 最舊那一秒的命中留到下一頁一起交付（重複的由存入時依 alert 去重）。緩衝至多一頁加上待封閉的尾秒，不超過 2 × PAGE_SIZE；
	 * 交付順序與整輪一次存入相同：每批內依時間、同時間依拉取先後合併。
	 */
	Fetched fetch(long from, BatchSink sink) {
		Instant boundary = null;
		Instant oldest = null;
		Instant newest = null;
		List<WafAlertParser.Hit> pending = new ArrayList<>();
		peakBuffered = 0;
		for (int page = 1; page <= MAX_PAGES; page++) {
			long since = ceilSeconds(clock.getAsLong() - from);
			Long until = boundary == null ? null : Math.max(1, (clock.getAsLong() - boundary.toEpochMilli()) / 1000);
			WafAlertParser.Batch batch = WafAlertParser.parseBatch(crowdSecClient.alertsRaw(since, until, PAGE_SIZE));
			pending.addAll(batch.hits());
			peakBuffered = Math.max(peakBuffered, pending.size());
			if (batch.oldest() != null && (oldest == null || batch.oldest().isBefore(oldest))) {
				oldest = batch.oldest();
			}
			if (batch.newest() != null && (newest == null || batch.newest().isAfter(newest))) {
				newest = batch.newest();
			}
			if (batch.size() < PAGE_SIZE || batch.oldest() == null) {
				deliver(pending, sink);
				return new Fetched(oldest, newest, false);
			}
			if (boundary != null && batch.oldest().getEpochSecond() >= boundary.getEpochSecond()) {
				logger.warn("waf event sync: more than {} alerts within one second, the rest of that second is skipped", PAGE_SIZE);
				deliver(pending, sink);
				return new Fetched(oldest, newest, true);
			}
			long tail = batch.oldest().getEpochSecond();
			List<WafAlertParser.Hit> closed = new ArrayList<>();
			List<WafAlertParser.Hit> open = new ArrayList<>();
			for (WafAlertParser.Hit h : pending) {
				(h.time().getEpochSecond() > tail ? closed : open).add(h);
			}
			deliver(closed, sink);
			pending = open;
			boundary = batch.oldest();
		}
		logger.warn("waf event sync: stopped after {} pages, older alerts in this window are skipped", MAX_PAGES);
		deliver(pending, sink);
		return new Fetched(oldest, newest, true);
	}

	private static void deliver(List<WafAlertParser.Hit> hits, BatchSink sink) {
		if (!hits.isEmpty()) {
			sink.accept(hits);
		}
	}

	/** lastAlertAt：先前看到的最新 alert 時間；探測型缺口只在它還在 CrowdSec 的保留期內時才判斷 */
	void detectGap(Map<String, String> changes, long now, long syncedUntil, long lastAlertAt, Instant oldestInWindow) {
		long gapTo;
		if (now - syncedUntil > CROWDSEC_MAX_AGE_MS) {
			gapTo = now - CROWDSEC_MAX_AGE_MS;
		} else {
			if (lastAlertAt <= now - CROWDSEC_MAX_AGE_MS || oldestInWindow == null || oldestInWindow.toEpochMilli() <= syncedUntil) {
				return;
			}
			long untilSeconds = Math.max(1, (now - syncedUntil) / 1000);
			long sinceSeconds = untilSeconds + CROWDSEC_MAX_AGE_MS / 1000;
			Instant probe = WafAlertParser.parseBatch(crowdSecClient.alertsRaw(sinceSeconds, untilSeconds, 1)).oldest();
			if (probe != null && probe.toEpochMilli() <= syncedUntil) {
				return;
			}
			gapTo = oldestInWindow.toEpochMilli();
		}
		recordGap(changes, syncedUntil, gapTo);
	}

	/** 缺口隨本輪成功一起發布；和重疊或相接的舊缺口合成一段 */
	private void recordGap(Map<String, String> changes, long gapFrom, long gapTo) {
		long from = gapFrom;
		long to = gapTo;
		List<Map<String, Long>> gaps = new ArrayList<>();
		for (Map<String, Long> g : storedGaps()) {
			if (g.get("from") <= to && g.get("to") >= from) {
				from = Math.min(from, g.get("from"));
				to = Math.max(to, g.get("to"));
			} else {
				gaps.add(g);
			}
		}
		gaps.add(gap(from, to));
		gaps.sort(Comparator.comparing(g -> g.get("from")));
		if (gaps.size() > MAX_GAPS) {
			gaps = gaps.subList(gaps.size() - MAX_GAPS, gaps.size());
		}
		Map<String, Long> latest = gaps.get(gaps.size() - 1);
		changes.put(KEY_GAPS, JSONUtil.toJsonStr(gaps));
		changes.put(KEY_GAP_FROM, String.valueOf(latest.get("from")));
		changes.put(KEY_GAP_TO, String.valueOf(latest.get("to")));
		logger.warn("waf event sync: WAF events between {} and {} may be missing", Instant.ofEpochMilli(gapFrom),
				Instant.ofEpochMilli(gapTo));
	}

	private static Map<String, Long> gap(long from, long to) {
		Map<String, Long> map = new LinkedHashMap<>();
		map.put("from", from);
		map.put("to", to);
		return map;
	}

	/** 存著的缺口（含已過保留期的），由舊到新；清單不存在或讀不懂時，把舊版的 KEY_GAP_FROM／KEY_GAP_TO 當成一段 */
	private List<Map<String, Long>> storedGaps() {
		String json = settingService.get(KEY_GAPS);
		if (StrUtil.isNotBlank(json)) {
			try {
				List<Map<String, Long>> gaps = new ArrayList<>();
				for (JSONObject g : JSONUtil.parseArray(json).jsonIter()) {
					gaps.add(gap(g.getLong("from"), g.getLong("to")));
				}
				return gaps;
			} catch (RuntimeException e) {
				logger.warn("waf event sync: setting {} is unreadable ({}), using the latest gap only", KEY_GAPS,
						e.getClass().getSimpleName());
			}
		}
		Long from = longSetting(KEY_GAP_FROM);
		Long to = longSetting(KEY_GAP_TO);
		return from == null || to == null ? List.of() : List.of(gap(from, to));
	}

	public Status status(long now) {
		long retentionStart = now - retentionDays() * DAY_MS;
		List<Map<String, Long>> gaps = storedGaps().stream().filter(g -> g.get("to") > retentionStart).toList();
		Map<String, Long> latest = gaps.isEmpty() ? null : gaps.get(gaps.size() - 1);
		return new Status(crowdSecClient.isConfigured(), retentionDays(), longSetting(KEY_LAST_SYNC),
				longSetting(KEY_SYNCED_UNTIL), settingService.get(KEY_LAST_ERROR), longSetting(KEY_LAST_ERROR_AT),
				latest == null ? null : latest.get("from"), latest == null ? null : latest.get("to"), gaps);
	}

	/** 刪掉超過保留天數的事件，回刪掉的事件數 */
	public long cleanup(long now) {
		long removed = wafEventService.cleanup(now - retentionDays() * DAY_MS);
		if (removed > 0) {
			logger.info("waf event cleanup: removed {} event(s) older than {} days", removed, retentionDays());
		}
		return removed;
	}

	public int retentionDays() {
		Integer days = parseRetention(settingService.get(KEY_RETENTION));
		return days == null ? DEFAULT_RETENTION_DAYS : days;
	}

	public void setRetentionDays(int days) {
		if (days < MIN_RETENTION_DAYS || days > MAX_RETENTION_DAYS) {
			throw new IllegalArgumentException("retention days out of range: " + days);
		}
		settingService.set(KEY_RETENTION, String.valueOf(days));
	}

	/** 1–365 的整數字串（可有前後空白）轉成天數，其他回 null */
	public static Integer parseRetention(String value) {
		if (value == null || !value.trim().matches("\\d{1,3}")) {
			return null;
		}
		try {
			int days = Integer.parseInt(value.trim());
			return days >= MIN_RETENTION_DAYS && days <= MAX_RETENTION_DAYS ? days : null;
		} catch (NumberFormatException e) {
			return null;
		}
	}

	/** 可以安全寫進 log 的描述 */
	static String loggable(RuntimeException e) {
		boolean known = e instanceof CrowdSecClient.MachineAuthException || e instanceof CrowdSecClient.LapiUnavailableException
				|| e instanceof IllegalStateException && String.valueOf(e.getMessage()).startsWith("crowdsec alerts HTTP ");
		return known ? e.getMessage() : e.getClass().getSimpleName();
	}

	static String errorCode(RuntimeException e) {
		if (e instanceof CrowdSecClient.MachineAuthException) {
			return CrowdSecClient.MachineAuthException.CODE;
		}
		if (e instanceof CrowdSecClient.LapiUnavailableException) {
			return CrowdSecClient.LapiUnavailableException.CODE;
		}
		if (e instanceof CrowdSecClient.NotConfiguredException) {
			return e.getMessage();
		}
		return "crowdsec_error";
	}

	private Long longSetting(String key) {
		String v = settingService.get(key);
		if (StrUtil.isBlank(v)) {
			return null;
		}
		try {
			return Long.valueOf(v.trim());
		} catch (NumberFormatException e) {
			return null;
		}
	}

	private static long ceilSeconds(long ms) {
		return Math.max(1, (ms + 999) / 1000);
	}
}
