package com.cym.service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.DenyAllow;
import com.cym.utils.IpMatch;

import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/**
 * WAF 自動封鎖（E-941）：時間窗內被 WAF 擋下達到次數的 IP，封鎖設定的時數；預設關閉。
 * 每次 WAF 事件同步成功後由 WafEventSyncService 呼叫 {@link #run(long)}。
 */
@Component
public class WafAutoBanService {
	private static final Logger logger = LoggerFactory.getLogger(WafAutoBanService.class);

	public static final String KEY_ENABLED = "crowdsecWafAutoBanEnabled";
	public static final String KEY_WINDOW_MINUTES = "crowdsecWafAutoBanWindowMinutes";
	public static final String KEY_THRESHOLD = "crowdsecWafAutoBanThreshold";
	public static final String KEY_HOURS = "crowdsecWafAutoBanHours";
	/** 各 IP 上次自動封鎖的時間，JSON 物件 {ipKey: epoch 毫秒} */
	public static final String KEY_LAST_BANS = "crowdsecWafAutoBanLastBans";
	/** 自動封鎖的 decision scenario */
	static final String REASON = "nginxwebui:waf-auto-ban";

	static final int DEFAULT_WINDOW_MINUTES = 10;
	static final int DEFAULT_THRESHOLD = 20;
	static final int DEFAULT_HOURS = 4;
	/** 三欄的下限都是 1 */
	static final int MIN = 1;
	static final int MAX_WINDOW_MINUTES = 1440;
	static final int MAX_THRESHOLD = 100_000;
	static final int MAX_HOURS = 8760;
	/** 一輪最多封鎖幾個 IP，其餘留到下一次同步 */
	static final int MAX_BANS_PER_RUN = 100;
	private static final long MINUTE_MS = 60_000L;

	/** saved 為 false 表示從沒存過，其他欄是預設值 */
	public record Settings(boolean enabled, int windowMinutes, int threshold, int hours, boolean saved) {
	}

	@Inject
	SettingService settingService;
	@Inject
	CrowdSecClient crowdSecClient;
	@Inject
	WafEventService wafEventService;
	@Inject
	DenyAllowService denyAllowService;
	@Inject
	OperateLogService operateLogService;

	/** 目前的設定；存著的數字讀不懂或超出範圍時，該欄用預設值 */
	public Settings settings() {
		String enabled = settingService.get(KEY_ENABLED);
		return new Settings("true".equals(enabled), stored(KEY_WINDOW_MINUTES, MAX_WINDOW_MINUTES, DEFAULT_WINDOW_MINUTES),
				stored(KEY_THRESHOLD, MAX_THRESHOLD, DEFAULT_THRESHOLD), stored(KEY_HOURS, MAX_HOURS, DEFAULT_HOURS), enabled != null);
	}

	/** 四個值一起存；不論開關，三欄都要在範圍內，否則丟 IllegalArgumentException、什麼都不存 */
	public void save(boolean enabled, Integer windowMinutes, Integer threshold, Integer hours) {
		if (!inRange(windowMinutes, MAX_WINDOW_MINUTES) || !inRange(threshold, MAX_THRESHOLD) || !inRange(hours, MAX_HOURS)) {
			throw new IllegalArgumentException(
					"waf auto-ban settings out of range: " + windowMinutes + ", " + threshold + ", " + hours);
		}
		settingService.applyChanges(Map.of(KEY_ENABLED, String.valueOf(enabled), KEY_WINDOW_MINUTES, String.valueOf(windowMinutes),
				KEY_THRESHOLD, String.valueOf(threshold), KEY_HOURS, String.valueOf(hours)), Set.of());
	}

	/**
	 * 封鎖時間窗 [now − 時間窗, now] 內被擋達門檻的 IP，次數多的先；關閉時什麼都不做。
	 * 略過 loopback、白名單與本機名單已涵蓋的 IP；自動封鎖過的 IP 只算上次封鎖之後的事件。
	 * 讀名單或封鎖失敗時中止這一輪、例外往外丟，已封鎖的 IP 都記下了時間。
	 */
	public void run(long now) {
		Settings s = settings();
		if (!s.enabled()) {
			return;
		}
		List<String> banned = bannedValues(crowdSecClient.listBansRaw(false));
		Map<String, Long> lastBans = lastBans();
		List<Map.Entry<String, Long>> candidates = wafEventService.blockCountsSince(lastBans, now - s.windowMinutes() * MINUTE_MS, now)
				.entrySet().stream().filter(e -> e.getValue() >= s.threshold())
				.sorted(Map.Entry.<String, Long>comparingByValue().reversed().thenComparing(Map.Entry.comparingByKey())).toList();
		if (candidates.isEmpty()) {
			return;
		}
		List<String> allowed = allowedEntries();
		int bans = 0;
		for (Map.Entry<String, Long> candidate : candidates) {
			String ip = candidate.getKey();
			if (isLoopback(ip) || covers(allowed, ip) || covers(banned, ip)) {
				continue;
			}
			crowdSecClient.banIp(ip, s.hours() + "h", REASON);
			// 先存時間點再寫紀錄：後面失敗時，手動解除後舊事件也不會再觸發
			rememberBan(lastBans, ip, now);
			operateLogService.addLog("", "[CrowdSec] auto-ban " + ip + " " + s.hours() + "h (WAF blocks: " + candidate.getValue() + " in "
					+ s.windowMinutes() + " min)", "");
			if (++bans >= MAX_BANS_PER_RUN) {
				return;
			}
		}
	}

	/** 本機名單每筆封鎖的 IP 或網段；空白或 null 是沒有封鎖，不是 JSON 陣列時丟例外（不能當成沒有人被封） */
	private static List<String> bannedValues(String body) {
		List<String> values = new ArrayList<>();
		if (StrUtil.isBlank(body) || "null".equalsIgnoreCase(body.trim())) {
			return values;
		}
		if (!JSONUtil.isTypeJSONArray(body)) {
			throw new IllegalStateException("crowdsec decisions: response is not a JSON array");
		}
		for (Object item : JSONUtil.parseArray(body)) {
			if (item instanceof JSONObject decision) {
				values.add(decision.getStr("value"));
			}
		}
		return values;
	}

	/** 白名單中 nginx 實際會採用的行，規則同 CrowdSecWhitelistService.alreadyAllowed */
	private List<String> allowedEntries() {
		List<String> entries = new ArrayList<>();
		for (DenyAllow list : denyAllowService.listByType("allow")) {
			if (list.getIp() == null) {
				continue;
			}
			for (String line : list.getIp().split("\n")) {
				String entry = line.trim();
				if (ConfService.isValidIpOrCidr(entry)) {
					entries.add(entry);
				}
			}
		}
		return entries;
	}

	private static boolean covers(List<String> entries, String ip) {
		return entries.stream().anyMatch(entry -> IpMatch.contains(entry, ip));
	}

	private static boolean isLoopback(String ip) {
		return IpMatch.contains("127.0.0.0/8", ip) || IpMatch.contains("::1", ip);
	}

	/** 各 IP 上次自動封鎖的時間；讀不懂時記 warn、當成沒有封鎖過，免得自動封鎖一直停擺 */
	private Map<String, Long> lastBans() {
		String json = settingService.get(KEY_LAST_BANS);
		if (StrUtil.isBlank(json)) {
			return new HashMap<>();
		}
		try {
			JSONObject stored = JSONUtil.parseObj(json);
			Map<String, Long> times = new HashMap<>();
			for (String ip : stored.keySet()) {
				times.put(ip, Objects.requireNonNull(stored.getLong(ip)));
			}
			return times;
		} catch (RuntimeException e) {
			logger.warn("waf auto-ban: setting {} is unreadable ({}), treated as no previous bans", KEY_LAST_BANS, e.getClass().getSimpleName());
			return new HashMap<>();
		}
	}

	/** 記下封鎖時間並存檔；只清連最大時間窗都用不到的舊項目，不看目前的時間窗（之後可能調大） */
	private void rememberBan(Map<String, Long> lastBans, String ip, long now) {
		lastBans.values().removeIf(time -> time < now - MAX_WINDOW_MINUTES * MINUTE_MS);
		lastBans.put(ip, now);
		settingService.set(KEY_LAST_BANS, JSONUtil.toJsonStr(lastBans));
	}

	/** 只有數字的字串（可有前後空白）轉成整數，其他回 null；9 位數以內不會溢位，也已超過各欄上限 */
	public static Integer parseNumber(String value) {
		return value != null && value.trim().matches("\\d{1,9}") ? Integer.valueOf(value.trim()) : null;
	}

	private int stored(String key, int max, int defaultValue) {
		Integer n = parseNumber(settingService.get(key));
		return inRange(n, max) ? n : defaultValue;
	}

	private static boolean inRange(Integer n, int max) {
		return n != null && n >= MIN && n <= max;
	}
}
