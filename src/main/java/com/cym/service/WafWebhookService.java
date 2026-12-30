package com.cym.service;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;

import org.noear.snack4.Feature;
import org.noear.snack4.ONode;
import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.WafEvent;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.OutboundUrlGuard;
import com.cym.utils.OutboundUrlGuard.Parser;
import com.cym.utils.OutboundUrlGuard.Verdict;

import cn.hutool.core.convert.Convert;
import cn.hutool.core.util.StrUtil;

/** WAF Webhook 通知的設定、傳送（E-952）與同步後的門檻判斷（E-945），設定存在 Setting 表。網址可能帶權杖，不寫進日誌、操作紀錄與例外訊息 */
@Component
public class WafWebhookService {
	public static final String KEY_ENABLED = "crowdsecWafWebhookEnabled";
	public static final String KEY_URL = "crowdsecWafWebhookUrl";
	public static final String KEY_WINDOW = "crowdsecWafWebhookWindowMinutes";
	public static final String KEY_THRESHOLD = "crowdsecWafWebhookThreshold";
	/** 最近一次成功通知，epoch 毫秒 */
	public static final String KEY_NOTIFIED_AT = "crowdsecWafWebhookNotifiedAt";
	public static final String KEY_FAILURE_AT = "crowdsecWafWebhookFailureAt";
	/** 最近一次失敗的原因碼 */
	public static final String KEY_FAILURE = "crowdsecWafWebhookFailure";
	/** 原因是 http 時的狀態碼 */
	public static final String KEY_FAILURE_STATUS = "crowdsecWafWebhookFailureStatus";

	public static final int MAX_URL = 2048;
	public static final int MAX_WINDOW = 1440;
	public static final int MAX_THRESHOLD = 1_000_000;
	/** HTTP 狀態碼最多三位數 */
	private static final int MAX_HTTP_STATUS = 999;

	private static final Logger logger = LoggerFactory.getLogger(WafWebhookService.class);

	@Inject
	SettingService settingService;
	@Inject
	SqlHelper sqlHelper;

	/** 連線加等待回應合計的上限，每次傳送時讀取 */
	int timeoutMs = 5000;

	/** 判斷與正式傳送用的單一背景執行緒；daemon，不擋住 JVM 結束 */
	Executor executor = Executors.newSingleThreadExecutor(task -> {
		Thread thread = new Thread(task, "waf-webhook");
		thread.setDaemon(true);
		return thread;
	});

	/** 有一次判斷已交給 executor、還沒結束 */
	private final AtomicBoolean evaluating = new AtomicBoolean();

	/** 判斷連續失敗中、上次記 warn 的例外類別名稱；判斷正常完成後清掉。背景與同步執行緒都會讀寫 */
	private volatile String lastLoggedFailure;

	/** 讓儲存設定與寫回傳送結果不交錯；傳送期間不持有 */
	private final Object settingsLock = new Object();
	/** 每次儲存設定加一，由 settingsLock 保護；傳送途中變了，那次的結果就不寫回 */
	private long settingsVersion;

	private final HttpClient http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
			.followRedirects(HttpClient.Redirect.NEVER).build();

	/** 沒設定的欄位是 null；lastFailureAt 是 epoch 毫秒 */
	public record Settings(boolean enabled, String url, Integer windowMinutes, Integer threshold, Long lastFailureAt,
			String lastFailure, Integer httpStatus) {
		public Map<String, Object> toMap() {
			Map<String, Object> map = new LinkedHashMap<>();
			map.put("enabled", enabled);
			map.put("url", url);
			map.put("windowMinutes", windowMinutes);
			map.put("threshold", threshold);
			map.put("lastFailureAt", lastFailureAt);
			map.put("lastFailure", lastFailure);
			map.put("httpStatus", httpStatus);
			return map;
		}

		/** 網址只表示有沒有設定，避免整個物件被寫進日誌時洩漏 */
		@Override
		public String toString() {
			return "Settings[enabled=" + enabled + ", url=" + (url == null ? "unset" : "set") + ", windowMinutes=" + windowMinutes
					+ ", threshold=" + threshold + ", lastFailureAt=" + lastFailureAt + ", lastFailure=" + lastFailure
					+ ", httpStatus=" + httpStatus + "]";
		}
	}

	/** reason 是 timeout、unreachable、blocked、http 之一，成功時是 null；只有 http 帶 httpStatus */
	public record Delivery(boolean ok, String reason, Integer httpStatus) {
		public Map<String, Object> toMap() {
			Map<String, Object> map = new LinkedHashMap<>();
			map.put("ok", ok);
			map.put("reason", reason);
			map.put("httpStatus", httpStatus);
			return map;
		}
	}

	public Settings settings() {
		return new Settings("true".equals(settingService.get(KEY_ENABLED)), settingService.get(KEY_URL),
				parseBounded(settingService.get(KEY_WINDOW), MAX_WINDOW),
				parseBounded(settingService.get(KEY_THRESHOLD), MAX_THRESHOLD),
				Convert.toLong(settingService.get(KEY_FAILURE_AT), null), settingService.get(KEY_FAILURE),
				parseBounded(settingService.get(KEY_FAILURE_STATUS), MAX_HTTP_STATUS));
	}

	/**
	 * 開啟時網址、時間窗、門檻都必填；關閉時可空白，填了仍要有效。不合格回 false，一筆都不寫。
	 * 成功時空白欄移除該 key，並清掉冷卻與失敗紀錄，新設定重新計時。
	 */
	public boolean save(String enabled, String url, String windowMinutes, String threshold) {
		boolean on = "true".equals(enabled);
		if (!on && !"false".equals(enabled)) {
			return false;
		}
		String address = url == null ? "" : url.strip();
		if (!address.isEmpty() && !isValidUrl(address)) {
			return false;
		}
		Integer window = parseBounded(windowMinutes, MAX_WINDOW);
		Integer limit = parseBounded(threshold, MAX_THRESHOLD);
		if (window == null && StrUtil.isNotBlank(windowMinutes) || limit == null && StrUtil.isNotBlank(threshold)) {
			return false;
		}
		if (on && (address.isEmpty() || window == null || limit == null)) {
			return false;
		}

		Map<String, String> set = new LinkedHashMap<>();
		Set<String> remove = new HashSet<>(List.of(KEY_NOTIFIED_AT, KEY_FAILURE_AT, KEY_FAILURE, KEY_FAILURE_STATUS));
		set.put(KEY_ENABLED, enabled);
		putOrRemove(set, remove, KEY_URL, address.isEmpty() ? null : address);
		putOrRemove(set, remove, KEY_WINDOW, window);
		putOrRemove(set, remove, KEY_THRESHOLD, limit);
		synchronized (settingsLock) {
			settingService.applyChanges(set, remove);
			settingsVersion++;
		}
		return true;
	}

	private static boolean isValidUrl(String address) {
		return address.length() <= MAX_URL && OutboundUrlGuard.checkSyntax(address, Parser.URI) == Verdict.OK;
	}

	private static void putOrRemove(Map<String, String> set, Set<String> remove, String key, Object value) {
		if (value == null) {
			remove.add(key);
		} else {
			set.put(key, value.toString());
		}
	}

	/** 1～max 的十進位整數字串（可有前後空白）轉成數字，其他回 null */
	static Integer parseBounded(String raw, int max) {
		String text = raw == null ? "" : raw.strip();
		if (!text.matches("[0-9]+")) {
			return null;
		}
		try {
			int n = Integer.parseInt(text);
			return n >= 1 && n <= max ? n : null;
		} catch (NumberFormatException e) {
			// 超過 int 範圍
			return null;
		}
	}

	/** 通知的固定 JSON：恰好 8 個鍵、順序固定，值為 null 的鍵也送出。時間參數是 epoch 毫秒，輸出 UTC 到秒 */
	static String payload(boolean test, long blockedCount, Integer threshold, Integer windowMinutes, Long windowStart,
			Long windowEnd, long sentAt) {
		Map<String, Object> map = new LinkedHashMap<>();
		map.put("event", test ? "waf.test" : "waf.threshold_exceeded");
		map.put("test", test);
		map.put("blockedCount", blockedCount);
		map.put("threshold", threshold);
		map.put("windowMinutes", windowMinutes);
		map.put("windowStart", isoSeconds(windowStart));
		map.put("windowEnd", isoSeconds(windowEnd));
		map.put("sentAt", isoSeconds(sentAt));
		return ONode.serialize(map, Feature.Write_Nulls);
	}

	private static String isoSeconds(Long epochMillis) {
		return epochMillis == null ? null : Instant.ofEpochMilli(epochMillis).truncatedTo(ChronoUnit.SECONDS).toString();
	}

	/** 用請求帶來的值送測試通知，不讀寫任何設定。網址不合格回 null、不送；數字不合格的各自當 null */
	public Delivery test(String url, String windowMinutes, String threshold) {
		String address = url == null ? "" : url.strip();
		if (!isValidUrl(address)) {
			return null;
		}
		return send(address, payload(true, 0, parseBounded(threshold, MAX_THRESHOLD), parseBounded(windowMinutes, MAX_WINDOW),
				null, null, System.currentTimeMillis()));
	}

	/** 同步結果是 ok 時呼叫：把判斷交給背景執行緒就回來；上一次還沒結束就略過，例外不外拋（Error 照樣外拋） */
	void onSyncOk(long now) {
		if (!evaluating.compareAndSet(false, true)) {
			return;
		}
		boolean handedOver = false;
		try {
			executor.execute(() -> {
				try {
					evaluate(now);
					lastLoggedFailure = null;
				} catch (RuntimeException e) {
					logFailure(e);
				} finally {
					evaluating.set(false);
				}
			});
			handedOver = true;
		} catch (RuntimeException e) {
			logFailure(e);
		} finally {
			if (!handedOver) {
				// 被拒收或執行緒建不出來，工作不會執行，要在這裡放開
				evaluating.set(false);
			}
		}
	}

	/** 例外訊息可能帶網址，只記類別名稱。每分鐘同步一次：同樣原因連續失敗只有第一次記 warn */
	private void logFailure(RuntimeException e) {
		String reason = e.getClass().getSimpleName();
		if (reason.equals(lastLoggedFailure)) {
			logger.debug("WAF webhook evaluation failed: {}", reason);
		} else {
			logger.warn("WAF webhook evaluation failed: {}", reason);
			lastLoggedFailure = reason;
		}
	}

	/**
	 * 已開啟、三欄有效且不在冷卻中時，數 [now − 時間窗, now] 內被擋下的事件列，大於門檻就送一則。
	 * 成功才開始冷卻（起點是 now）；失敗只留紀錄，下一次同步再試。成功不清舊的失敗紀錄，儲存設定才清。
	 * 傳送途中設定被重新儲存時，這次的結果不寫回，新設定重新計時。
	 */
	void evaluate(long now) {
		long version;
		Settings settings;
		Long notifiedAt;
		synchronized (settingsLock) {
			version = settingsVersion;
			settings = settings();
			notifiedAt = Convert.toLong(settingService.get(KEY_NOTIFIED_AT), null);
		}
		String url = settings.url();
		Integer windowMinutes = settings.windowMinutes();
		Integer threshold = settings.threshold();
		if (!settings.enabled() || url == null || !isValidUrl(url) || windowMinutes == null || threshold == null) {
			return;
		}
		long windowMs = TimeUnit.MINUTES.toMillis(windowMinutes);
		if (notifiedAt != null && now - notifiedAt < windowMs) {
			return;
		}
		long windowStart = now - windowMs;
		long blocked = sqlHelper.findCountByQuery(new ConditionAndWrapper().gte("eventTime", windowStart).lte("eventTime", now)
				.eq("action", WafEventService.ACTION_BLOCK), WafEvent.class);
		if (blocked <= threshold) {
			return;
		}
		Delivery delivery = send(url,
				payload(false, blocked, threshold, windowMinutes, windowStart, now, System.currentTimeMillis()));
		synchronized (settingsLock) {
			if (version != settingsVersion) {
				return;
			}
			if (delivery.ok()) {
				settingService.set(KEY_NOTIFIED_AT, String.valueOf(now));
			} else {
				recordFailure(delivery);
			}
		}
	}

	private void recordFailure(Delivery delivery) {
		Map<String, String> set = new LinkedHashMap<>();
		Set<String> remove = new HashSet<>();
		set.put(KEY_FAILURE_AT, String.valueOf(System.currentTimeMillis()));
		set.put(KEY_FAILURE, delivery.reason());
		putOrRemove(set, remove, KEY_FAILURE_STATUS, delivery.httpStatus());
		settingService.applyChanges(set, remove);
	}

	/** 先檢查位址再送出，不重試、不外拋；失敗時日誌只寫原因碼與狀態碼 */
	Delivery send(String url, String json) {
		Delivery delivery = switch (OutboundUrlGuard.check(url, Parser.URI)) {
		case OK -> post(url, json);
		case BLOCKED_ADDRESS, INVALID_SYNTAX -> failed("blocked");
		case UNRESOLVABLE -> failed("unreachable");
		};
		if (!delivery.ok()) {
			logger.warn("WAF webhook delivery failed: reason={}, httpStatus={}", delivery.reason(), delivery.httpStatus());
		}
		return delivery;
	}

	/** 真的發出 HTTP 請求，只由 send 在位址合格後呼叫；例外訊息可能帶網址，一律只轉成原因碼 */
	Delivery post(String url, String json) {
		CompletableFuture<Integer> pending;
		try {
			HttpRequest request = HttpRequest.newBuilder(URI.create(url)).header("Content-Type", "application/json; charset=utf-8")
					.header("User-Agent", "nginxWebUI/WAF-webhook")
					.POST(HttpRequest.BodyPublishers.ofString(json, StandardCharsets.UTF_8)).build();
			pending = http.sendAsync(request, HttpResponse.BodyHandlers.ofInputStream())
					.thenApply(WafWebhookService::statusWithoutBody);
		} catch (RuntimeException e) {
			return failed("unreachable");
		}
		int status;
		try {
			// 不用 HttpRequest.timeout：連線失敗時 HttpClient 會自動重連一次並重新計時，合計會超過上限
			status = pending.get(timeoutMs, TimeUnit.MILLISECONDS);
		} catch (TimeoutException e) {
			pending.cancel(true);
			return failed("timeout");
		} catch (ExecutionException e) {
			return failed("unreachable");
		} catch (InterruptedException e) {
			pending.cancel(true);
			Thread.currentThread().interrupt();
			return failed("unreachable");
		}
		return status >= 200 && status < 300 ? new Delivery(true, null, null) : new Delivery(false, "http", status);
	}

	/** 收到標頭就有結果；不讀本文，直接關掉，收件端慢慢吐本文也不會拖住 */
	private static int statusWithoutBody(HttpResponse<InputStream> response) {
		try {
			response.body().close();
		} catch (IOException ignored) {
			// 狀態碼已經拿到，關閉失敗不影響結果
		}
		return response.statusCode();
	}

	private static Delivery failed(String reason) {
		return new Delivery(false, reason, null);
	}
}
