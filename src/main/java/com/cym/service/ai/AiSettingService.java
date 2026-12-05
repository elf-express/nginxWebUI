package com.cym.service.ai;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.LinkedHashMap;
import java.util.Map;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.service.SettingService;

import cn.hutool.core.util.StrUtil;

/** AI 設定存在 Setting 表；金鑰只寫不讀給前端 */
@Component
public class AiSettingService {
	public static final String KEY_BASE_URL = "ai.baseUrl";
	public static final String KEY_MODEL = "ai.model";
	public static final String KEY_API_KEY = "ai.apiKey";
	public static final String KEY_TIMEOUT = "ai.timeoutSeconds";

	@Inject
	SettingService settingService;

	public AiSettings load() {
		return new AiSettings(StrUtil.nullToEmpty(settingService.get(KEY_BASE_URL)), StrUtil.nullToEmpty(settingService.get(KEY_MODEL)),
				StrUtil.nullToEmpty(settingService.get(KEY_API_KEY)), parseTimeout(settingService.get(KEY_TIMEOUT)));
	}

	/** 給前端看的設定：金鑰只回有沒有設定 */
	public Map<String, Object> publicView() {
		AiSettings s = load();
		Map<String, Object> map = new LinkedHashMap<>();
		map.put("baseUrl", s.baseUrl());
		map.put("model", s.model());
		map.put("timeoutSeconds", s.timeoutSeconds());
		map.put("hasApiKey", !s.apiKey().isEmpty());
		map.put("configured", s.configured());
		return map;
	}

	/**
	 * 存設定。apiKey 空白代表不變，clearApiKey 為 true 時清除金鑰。
	 * 成功回 null，失敗回 i18n 鍵且不寫入任何值。網址與模型同時留空代表停用。
	 */
	public String save(String baseUrl, String model, String apiKey, String timeoutSeconds, boolean clearApiKey) {
		String url = StrUtil.trimToEmpty(baseUrl).replaceAll("/+$", "");
		String mdl = StrUtil.trimToEmpty(model);
		if (url.isEmpty() != mdl.isEmpty()) {
			return "aiStr.invalidPair";
		}
		if (!url.isEmpty() && !isHttpUrl(url)) {
			return "aiStr.invalidUrl";
		}
		int timeout = AiSettings.DEFAULT_TIMEOUT;
		if (StrUtil.isNotBlank(timeoutSeconds)) {
			try {
				timeout = Integer.parseInt(timeoutSeconds.trim());
			} catch (NumberFormatException e) {
				return "aiStr.invalidTimeout";
			}
			if (timeout < AiSettings.MIN_TIMEOUT || timeout > AiSettings.MAX_TIMEOUT) {
				return "aiStr.invalidTimeout";
			}
		}
		settingService.set(KEY_BASE_URL, url);
		settingService.set(KEY_MODEL, mdl);
		settingService.set(KEY_TIMEOUT, String.valueOf(timeout));
		if (clearApiKey) {
			settingService.remove(KEY_API_KEY);
		} else if (StrUtil.isNotBlank(apiKey)) {
			settingService.set(KEY_API_KEY, apiKey.trim());
		}
		return null;
	}

	/** host 用 authority 判斷：Docker 服務名可能含底線，URI.getHost() 會回 null */
	static boolean isHttpUrl(String url) {
		try {
			URI u = new URI(url);
			return ("http".equalsIgnoreCase(u.getScheme()) || "https".equalsIgnoreCase(u.getScheme())) && StrUtil.isNotBlank(u.getRawAuthority());
		} catch (URISyntaxException e) {
			return false;
		}
	}

	static int parseTimeout(String value) {
		try {
			int t = Integer.parseInt(StrUtil.trimToEmpty(value));
			return t >= AiSettings.MIN_TIMEOUT && t <= AiSettings.MAX_TIMEOUT ? t : AiSettings.DEFAULT_TIMEOUT;
		} catch (NumberFormatException e) {
			return AiSettings.DEFAULT_TIMEOUT;
		}
	}
}
