package com.cym.service;

import java.util.Map;
import java.util.Set;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

/** WAF 自動封鎖（E-941）的設定：時間窗內被 WAF 擋下達到次數的 IP，封鎖設定的時數；預設關閉 */
@Component
public class WafAutoBanService {
	public static final String KEY_ENABLED = "crowdsecWafAutoBanEnabled";
	public static final String KEY_WINDOW_MINUTES = "crowdsecWafAutoBanWindowMinutes";
	public static final String KEY_THRESHOLD = "crowdsecWafAutoBanThreshold";
	public static final String KEY_HOURS = "crowdsecWafAutoBanHours";

	static final int DEFAULT_WINDOW_MINUTES = 10;
	static final int DEFAULT_THRESHOLD = 20;
	static final int DEFAULT_HOURS = 4;
	/** 三欄的下限都是 1 */
	static final int MIN = 1;
	static final int MAX_WINDOW_MINUTES = 1440;
	static final int MAX_THRESHOLD = 100_000;
	static final int MAX_HOURS = 8760;

	/** saved 為 false 表示從沒存過，其他欄是預設值 */
	public record Settings(boolean enabled, int windowMinutes, int threshold, int hours, boolean saved) {
	}

	@Inject
	SettingService settingService;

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
