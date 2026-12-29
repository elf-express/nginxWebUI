package com.cym.service;

import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.utils.OutboundUrlGuard;
import com.cym.utils.OutboundUrlGuard.Parser;
import com.cym.utils.OutboundUrlGuard.Verdict;

import cn.hutool.core.convert.Convert;
import cn.hutool.core.util.StrUtil;

/** WAF Webhook 通知的設定（E-952），存在 Setting 表。網址可能帶權杖，不寫進日誌、操作紀錄與例外訊息 */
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

	@Inject
	SettingService settingService;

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
		if (!address.isEmpty() && (address.length() > MAX_URL
				|| OutboundUrlGuard.checkSyntax(address, Parser.URI) != Verdict.OK)) {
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
		settingService.applyChanges(set, remove);
		return true;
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
}
