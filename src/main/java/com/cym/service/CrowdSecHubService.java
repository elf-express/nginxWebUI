package com.cym.service;

import java.io.IOException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.LongSupplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Init;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.WafRuleSetting;
import com.cym.service.WafRuleCatalog.Catalog;
import com.cym.sqlhelper.utils.SqlHelper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.core.util.StrUtil;

/**
 * CrowdSec 規則更新（E-982）：更新由 crowdsec 容器自己做，這裡只讀它寫進共用目錄的結果檔，並在規則目錄換新後重套已存的 WAF 調整。
 */
@Component
public class CrowdSecHubService {
	Logger logger = LoggerFactory.getLogger(this.getClass());
	static final String STATUS_FILE = "hub-update.json";
	private static final List<String> KEYS = List.of("checkedAt", "result", "reason", "changed", "lastSuccessAt", "rulesChangedAt");
	private static final Set<String> FAIL_REASONS = Set.of("unreachable", "upgrade_failed", "config_invalid", "reload_failed", "restarted");
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
	/** 送出後這麼久沒有結果就當作失敗，允許同一版再送 */
	static final long PENDING_TIMEOUT_MS = 600_000;

	@Inject
	WafTuningService wafTuningService;
	@Inject
	HaService haService;
	@Inject
	SqlHelper sqlHelper;

	LongSupplier clock = System::currentTimeMillis;
	/** 已處理完的規則目錄產生時間；只在記憶體，重新啟動後重新檢查一次 */
	private String doneCatalogAt;
	/** 送出後等 watcher 回結果的那一次；pendingRequestId 為 null 表示沒有 */
	private String pendingCatalogAt;
	private String pendingRequestId;
	private long pendingSince;

	@Init
	public void start() {
		haService.writeHubSlot();
	}

	/** 由排程每 5 分鐘呼叫 */
	public void tick() {
		haService.writeHubSlot();
		recheckCatalog();
	}

	/** 規則目錄換新後，已存的 WAF 調整產生的設定和生效中的不同就重套；回傳這次有沒有送出 */
	public synchronized boolean recheckCatalog() {
		Catalog catalog = wafTuningService.catalog();
		if (catalog == null || StrUtil.isBlank(catalog.generatedAt())) {
			return false;
		}
		if (pendingRequestId != null) {
			Object state = wafTuningService.status(pendingRequestId).get("state");
			if ("ok".equals(state) && wafTuningService.inSync()) {
				// 記送出當時的版本：等待期間目錄可能又換新，新的那版要另外檢查
				doneCatalogAt = pendingCatalogAt;
				pendingRequestId = null;
				return false;
			}
			if ("pending".equals(state) && clock.getAsLong() - pendingSince < PENDING_TIMEOUT_MS) {
				return false;
			}
			pendingRequestId = null;
		}
		// 產生時間是固定格式的 UTC 時間，字串順序就是時間順序
		if (doneCatalogAt != null && catalog.generatedAt().compareTo(doneCatalogAt) <= 0) {
			return false;
		}
		if (sqlHelper.findAll(WafRuleSetting.class).isEmpty() || wafTuningService.inSync()) {
			doneCatalogAt = catalog.generatedAt();
			return false;
		}
		try {
			pendingRequestId = wafTuningService.apply(List.of(), "");
			pendingCatalogAt = catalog.generatedAt();
			pendingSince = clock.getAsLong();
			return true;
		} catch (IOException | RuntimeException e) {
			logger.warn("cannot reapply WAF tuning for the rule catalog of {}", catalog.generatedAt(), e);
			return false;
		}
	}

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
