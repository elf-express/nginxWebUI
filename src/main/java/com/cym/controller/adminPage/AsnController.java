package com.cym.controller.adminPage;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.AsBlockIntent;
import com.cym.model.AsMeta;
import com.cym.model.AsnRule;
import com.cym.service.AsnBlockService;
import com.cym.service.AsnMetaService;
import com.cym.service.CrowdSecClient;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.NetGuard;

import cn.hutool.core.util.StrUtil;

@Controller
@Mapping("/adminPage/asn")
public class AsnController extends BaseController {
	Logger logger = LoggerFactory.getLogger(this.getClass());

	/** Strict suggestCandidates hard cap (phase-1 safety; bulk Strict post-merge). */
	public static final int MAX_SUGGEST_CANDIDATES = 50;

	@Inject
	AsnMetaService asnMetaService;
	@Inject
	AsnBlockService asnBlockService;

	// ── legacy AsnRule CRUD (deprecated; nginx map only if asn.nginxMapEnabled=true) ──
	// Primary ASN big-block path = AsBlockIntent → CrowdSec. Soft-disable: list/del remain
	// for cleanup; addOver/setEnable still persist AsnRule but do not auto-push CS and do
	// not emit map unless the operator explicitly re-enables asn.nginxMapEnabled.

	@Mapping("list")
	public JsonResult list() {
		List<AsnRule> list = sqlHelper.findAll(AsnRule.class);
		return renderSuccess(list);
	}

	/**
	 * @deprecated Prefer {@link #addIntent}; AsnRule map is not the product primary path.
	 */
	@Deprecated
	@Mapping("addOver")
	public JsonResult addOver(AsnRule asnRule) {
		if (StrUtil.isBlank(asnRule.getAsn()) || !asnRule.getAsn().trim().matches("\\d+")) {
			return renderError(m.get("asnStr.invalidAsn"));
		}
		asnRule.setAsn(asnRule.getAsn().trim());

		// 檢查重複：新增與編輯都查，編輯時排除自己
		boolean duplicate = sqlHelper.findListByQuery(new ConditionAndWrapper().eq("asn", asnRule.getAsn()), AsnRule.class)
				.stream().anyMatch(existing -> !existing.getId().equals(asnRule.getId()));
		if (duplicate) {
			return renderError(m.get("asnStr.duplicate"));
		}

		sqlHelper.insertOrUpdate(asnRule);
		return renderSuccess();
	}

	@Mapping("del")
	public JsonResult del(String id) {
		if (StrUtil.isNotEmpty(id)) {
			String[] ids = id.split(",");
			for (String oneId : ids) {
				sqlHelper.deleteById(oneId.trim(), AsnRule.class);
			}
		}
		return renderSuccess();
	}

	/**
	 * @deprecated Prefer intent revoke/push; map path is opt-in via asn.nginxMapEnabled.
	 */
	@Deprecated
	@Mapping("setEnable")
	public JsonResult setEnable(String id, Boolean enable) {
		AsnRule rule = sqlHelper.findById(id, AsnRule.class);
		if (rule == null) {
			return renderError(m.get("commonStr.errorInfo"));
		}
		rule.setEnable(enable);
		sqlHelper.updateById(rule);
		return renderSuccess();
	}

	// ── AsMeta catalog ─────────────────────────────────────────────────

	/**
	 * Paged AsMeta search. Params: curr, limit (Page), q, category, countryCode.
	 */
	@Mapping("catalog")
	public JsonResult catalog(Page page, String q, String category, String countryCode) {
		if (page == null) {
			page = new Page();
		}
		AsnMetaService.normalizeCatalogPage(page);
		return renderSuccess(asnMetaService.search(page, q, category, countryCode));
	}

	/**
	 * Manual AsMeta sync (async thread + shared single-flight with schedule).
	 */
	@Mapping("syncMeta")
	public JsonResult syncMeta() {
		if (!asnMetaService.tryBeginSync()) {
			return renderError(msgOr("asnStr.syncInProgress", "sync_in_progress"));
		}
		new Thread(() -> {
			try {
				asnMetaService.syncFromRemote();
			} catch (Throwable e) {
				logger.error("AsMeta manual sync failed", e);
			} finally {
				asnMetaService.endSync();
			}
		}, "as-meta-sync-manual").start();
		return renderSuccess();
	}

	/**
	 * 名錄同步狀態（syncing / processed / total / lastSyncAt / lastSyncError），前端在同步期間輪詢。
	 * 只收 POST（未列入 GET 白名單）。
	 */
	@Mapping("syncStatus")
	public JsonResult syncStatus() {
		return renderSuccess(asnMetaService.status());
	}

	// ── protection profile ─────────────────────────────────────────────

	@Mapping("profile")
	public JsonResult profile() {
		Map<String, Object> map = new HashMap<>();
		map.put("profile", asnBlockService.getProfile());
		map.put("crowdsecConfigured", asnBlockService.isCrowdSecConfigured());
		return renderSuccess(map);
	}

	/**
	 * Set profile=light|manual|strict (exact, case-sensitive). When switching to light,
	 * revokeMode=keep|revoke (Z). Invalid/blank profile is rejected (no silent normalize).
	 */
	@Mapping("setProfile")
	public JsonResult setProfile(String profile, String revokeMode) {
		if (!AsnBlockService.isValidProfile(profile)) {
			return renderError(mapServiceError("invalid_profile"));
		}
		String previous = asnBlockService.getProfile();
		String next = profile;

		// Z: leaving non-light → light, optionally revoke all WebUI ASN range bans
		boolean wantRevoke = AsnBlockService.PROFILE_LIGHT.equals(next)
				&& !AsnBlockService.PROFILE_LIGHT.equals(previous)
				&& "revoke".equalsIgnoreCase(StrUtil.blankToDefault(revokeMode, "keep"));

		// Check CrowdSec before mutating profile when revoke was requested
		if (wantRevoke && !asnBlockService.isCrowdSecConfigured()) {
			return renderError(mapServiceError("crowdsec_not_configured"));
		}

		// Revoke first, then switch profile — avoids light + leftover bans / desync
		if (wantRevoke) {
			try {
				int n = asnBlockService.revokeAllWebuiAsnBans();
				asnBlockService.setProfile(next);
				return renderSuccess(n);
			} catch (CrowdSecClient.MachineAuthException | CrowdSecClient.NotConfiguredException
					| CrowdSecClient.LapiUnavailableException e) {
				return renderError(mapException(e));
			} catch (Exception e) {
				logger.error("revoke on setProfile light failed", e);
				// profile unchanged (still previous); never leak internals
				return renderError(mapServiceError("crowdsec_error"));
			}
		}
		asnBlockService.setProfile(next);
		return renderSuccess();
	}

	// ── block intents ──────────────────────────────────────────────────

	@Mapping("intents")
	public JsonResult intents() {
		return renderSuccess(asnBlockService.listIntents());
	}

	@Mapping("addIntent")
	public JsonResult addIntent(String asn, String duration, String note) {
		try {
			AsBlockIntent intent = asnBlockService.addIntent(asn, duration, note);
			return renderSuccess(intent);
		} catch (IllegalStateException e) {
			return renderError(mapServiceError(e.getMessage()));
		} catch (IllegalArgumentException e) {
			return renderError(mapServiceError(e.getMessage()));
		} catch (Exception e) {
			logger.error("addIntent failed", e);
			return renderError(mapServiceError("crowdsec_error"));
		}
	}

	@Mapping("pushIntent")
	public JsonResult pushIntent(String id) {
		if (StrUtil.isBlank(id)) {
			return renderError(mapServiceError("intent_not_found"));
		}
		try {
			asnBlockService.pushIntent(id);
			AsBlockIntent intent = sqlHelper.findById(id, AsBlockIntent.class);
			return renderSuccess(intent);
		} catch (IllegalStateException e) {
			return renderError(mapException(e));
		} catch (IllegalArgumentException e) {
			return renderError(mapServiceError(e.getMessage()));
		} catch (Exception e) {
			logger.error("pushIntent failed", e);
			return renderError(mapServiceError("crowdsec_error"));
		}
	}

	/**
	 * Revoke by intent id (resolve reasonTag) or by reasonTag directly.
	 * Direct reasonTag path must be {@code nginxwebui:*} (NetGuard) before service.
	 * <p>
	 * 帶 id 時，同 reasonTag 尚未撤銷的意圖若只有 candidate，或 lastPushAt 為 null 的 pending（從沒開始推送），
	 * 就略過 LAPI、直接標成 revoked（判斷與寫回見 {@link AsnBlockService#revokeIfNeverPushed}）；
	 * 其餘照舊呼叫 LAPI。已設定 CrowdSec 時，同 reasonTag 有推送過的 revoked（lastPushAt 有值）也呼叫 LAPI：
	 * 上次撤銷期間的新推送可能還留著封鎖，再撤銷一次才清得掉。
	 * 未設定 CrowdSec 時略過這一項（不看推送過的 revoked），因為反正刪不了。只帶 reasonTag 時一律呼叫 LAPI。
	 */
	@Mapping("revokeIntent")
	public JsonResult revokeIntent(String id, String reasonTag) {
		try {
			if (StrUtil.isNotBlank(id)) {
				AsBlockIntent intent = sqlHelper.findById(id, AsBlockIntent.class);
				if (intent == null) {
					return renderError(mapServiceError("intent_not_found"));
				}
				reasonTag = intent.getReasonTag();
				// 從沒開始推送：LAPI 上沒有 decision，只改狀態，CrowdSec 沒設定也能撤銷
				if (StrUtil.isNotBlank(reasonTag) && asnBlockService.revokeIfNeverPushed(reasonTag)) {
					return renderSuccess(0);
				}
			} else if (StrUtil.isNotBlank(reasonTag)) {
				// reasonTag without id: only allow WebUI-owned tags
				if (!NetGuard.isAllowedWebuiReason(reasonTag)) {
					return renderError(mapServiceError("invalid_reason"));
				}
			}
			if (StrUtil.isBlank(reasonTag)) {
				return renderError(mapServiceError("reason_tag_required"));
			}
			if (!asnBlockService.isCrowdSecConfigured()) {
				return renderError(mapServiceError("crowdsec_not_configured"));
			}
			int n = asnBlockService.revokeByReasonTag(reasonTag);
			return renderSuccess(n);
		} catch (CrowdSecClient.MachineAuthException | CrowdSecClient.NotConfiguredException
				| CrowdSecClient.LapiUnavailableException e) {
			return renderError(mapException(e));
		} catch (IllegalArgumentException e) {
			return renderError(mapServiceError(e.getMessage()));
		} catch (Exception e) {
			logger.error("revokeIntent failed", e);
			return renderError(mapServiceError("crowdsec_error"));
		}
	}

	/**
	 * Strict-only: insert candidate intents for AsMeta rows with the given category
	 * when no intent already exists for that asn. Default category=hosting.
	 */
	@Mapping("suggestCandidates")
	public JsonResult suggestCandidates(String category) {
		if (!asnBlockService.canSuggestCandidates()) {
			return renderError(mapServiceError("profile_disallows_suggest"));
		}
		if (StrUtil.isBlank(category)) {
			category = "hosting";
		}
		// Phase-1 safety: do not load unbounded category lists for bulk Strict
		List<AsMeta> metas = sqlHelper.findListByQuery(
				new ConditionAndWrapper().eq("category", category), AsMeta.class);
		String profile = asnBlockService.getProfile();
		int added = 0;
		int scanned = 0;
		boolean capped = false;
		for (AsMeta meta : metas) {
			if (meta == null || StrUtil.isBlank(meta.getAsn())) {
				continue;
			}
			scanned++;
			String asnDigits;
			try {
				asnDigits = com.cym.utils.AsnSourceUrls.digits(meta.getAsn());
			} catch (IllegalArgumentException e) {
				continue;
			}
			AsBlockIntent existing = sqlHelper.findOneByQuery(
					new ConditionAndWrapper().eq("asn", asnDigits), AsBlockIntent.class);
			if (existing != null) {
				continue;
			}
			if (added >= MAX_SUGGEST_CANDIDATES) {
				capped = true;
				break;
			}
			try {
				AsBlockIntent i = new AsBlockIntent();
				i.setAsn(asnDigits);
				i.setStatus(AsBlockIntent.STATUS_CANDIDATE);
				i.setDuration("24h");
				i.setReasonTag(AsnBlockService.reasonTagForAsn(asnDigits));
				i.setCreatedByProfile(profile);
				i.setNote("candidate:" + category);
				sqlHelper.insert(i);
				added++;
			} catch (Exception e) {
				logger.warn("suggestCandidates skip asn={}: {}", asnDigits, e.getMessage());
			}
		}
		Map<String, Object> out = new HashMap<>();
		out.put("added", added);
		out.put("scanned", scanned);
		out.put("capped", capped);
		out.put("max", MAX_SUGGEST_CANDIDATES);
		return renderSuccess(out);
	}

	// ── error helpers ──────────────────────────────────────────────────

	/**
	 * Service 丟出的 IllegalStateException 轉成訊息。LapiUnavailableException 的訊息帶 HTTP 狀態碼，
	 * 所以依型別對應固定錯誤碼，不把例外訊息回給前端。
	 */
	private String mapException(IllegalStateException e) {
		if (e instanceof CrowdSecClient.LapiUnavailableException) {
			logger.warn("crowdsec lapi unavailable: {}", e.getMessage());
			return mapServiceError(CrowdSecClient.LapiUnavailableException.CODE);
		}
		return mapServiceError(e.getMessage());
	}

	/**
	 * Prefer i18n key when present; otherwise return English service error code.
	 */
	private String mapServiceError(String code) {
		if (code == null) {
			return "error";
		}
		switch (code) {
		case "profile_disallows_intent":
			return msgOr("asnStr.profileDisallowsIntent", code);
		case "duplicate_intent":
			return msgOr("asnStr.duplicate", code);
		case "profile_disallows_push":
			return msgOr("asnStr.profileDisallowsPush", code);
		case "profile_disallows_suggest":
			return msgOr("asnStr.profileDisallowsSuggest", code);
		case "crowdsec_not_configured":
			return msgOr("asnStr.crowdsecRequired", code);
		case "invalid_asn":
			return msgOr("asnStr.invalidAsn", code);
		case "invalid_profile":
			return msgOr("asnStr.invalidProfile", code);
		case "intent_not_found":
			return msgOr("asnStr.intentNotFound", code);
		case "invalid_cidr":
			return msgOr("asnStr.invalidCidr", code);
		case "invalid_duration":
			return msgOr("asnStr.invalidDuration", code);
		case "invalid_reason":
			return msgOr("asnStr.invalidReason", code);
		case "reason_tag_required":
			return msgOr("asnStr.reasonTagRequired", code);
		case CrowdSecClient.MachineAuthException.CODE:
			return msgOr("crowdsecStr.machineInvalid", code);
		case CrowdSecClient.LapiUnavailableException.CODE:
			return msgOr("crowdsecStr.statusUnreachable", code);
		case CrowdSecClient.NotConfiguredException.BOUNCER_KEY:
			return msgOr("crowdsecStr.bouncerKeyNotConfigured", code);
		case CrowdSecClient.NotConfiguredException.MACHINE:
			return msgOr("crowdsecStr.machineNotConfigured", code);
		case "crowdsec_error":
			return msgOr("crowdsecStr.error", code);
		default:
			// Never return raw unknown exception text to the client
			return msgOr("crowdsecStr.error", "crowdsec_error");
		}
	}

	/** MessageUtils if key resolves; else English fallback. */
	private String msgOr(String key, String fallback) {
		try {
			String s = m.get(key);
			if (StrUtil.isNotBlank(s) && !s.equals(key)) {
				return s;
			}
		} catch (Exception ignored) {
			// fall through
		}
		return fallback;
	}
}
