package com.cym.service;

import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.sqlhelper.utils.SqlHelper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * CrowdSec 規則更新（E-982）：更新由 crowdsec 容器自己做，這裡只讀它寫進共用目錄的結果檔。
 */
@Component
public class CrowdSecHubService {
	static final String STATUS_FILE = "hub-update.json";
	private static final List<String> KEYS = List.of("checkedAt", "result", "reason", "changed", "lastSuccessAt", "rulesChangedAt");
	private static final Set<String> FAIL_REASONS = Set.of("unreachable", "upgrade_failed", "config_invalid", "reload_failed", "restarted");
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);

	@Inject
	WafTuningService wafTuningService;
	@Inject
	HaService haService;
	@Inject
	SqlHelper sqlHelper;

	/** 最近一次規則更新的結果；沒有檔、不是一般檔案或內容不合格都回 null */
	public Map<String, Object> ruleUpdate() {
		return parseRuleUpdate(WafTuningService.readRegular(wafTuningService.dir().resolve(STATUS_FILE)));
	}

	/** 結果檔由另一個容器寫入，內容不可信：六個欄位都在且格式正確才採用，否則回 null */
	static Map<String, Object> parseRuleUpdate(String json) {
		if (json == null) {
			return null;
		}
		try {
			JsonNode root = JSON.readTree(json);
			if (!root.isObject() || !KEYS.stream().allMatch(root::has)) {
				return null;
			}
			// 不是字串時 textValue 回 null
			String result = root.get("result").textValue();
			String reason = root.get("reason").textValue();
			boolean validResult = "ok".equals(result) ? "".equals(reason)
					: "failed".equals(result) && reason != null && FAIL_REASONS.contains(reason);
			if (!validResult || !root.get("changed").isBoolean()) {
				return null;
			}
			String checkedAt = root.get("checkedAt").asText();
			Instant.parse(checkedAt);
			// 從沒成功過時是 JSON null，鍵仍要保留
			String lastSuccessAt = root.get("lastSuccessAt").isNull() ? null : root.get("lastSuccessAt").asText();
			if (lastSuccessAt != null) {
				Instant.parse(lastSuccessAt);
			}
			String rulesChangedAt = root.get("rulesChangedAt").asText();
			LocalDate.parse(rulesChangedAt);

			Map<String, Object> map = new LinkedHashMap<>();
			map.put("checkedAt", checkedAt);
			map.put("result", result);
			map.put("reason", reason);
			map.put("changed", root.get("changed").booleanValue());
			map.put("lastSuccessAt", lastSuccessAt);
			map.put("rulesChangedAt", rulesChangedAt);
			return map;
		} catch (JsonProcessingException | DateTimeParseException e) {
			return null;
		}
	}
}
