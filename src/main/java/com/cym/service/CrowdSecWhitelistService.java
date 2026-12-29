package com.cym.service;

import java.util.ArrayList;
import java.util.List;
import java.util.function.BooleanSupplier;
import java.util.function.Function;
import java.util.function.IntSupplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Init;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.controller.adminPage.CrowdSecGuardController;
import com.cym.model.DenyAllow;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.IpMatch;
import com.cym.utils.NetGuard;

import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;

/**
 * 「加入白名單」：刪除該 IP 的 CrowdSec decisions，並一律寫入 nginxWebUI 白名單（DenyAllow type=allow）。
 * 不再新增 type=whitelist 的 decision；舊版留下的由 cleanupLegacyWhitelistDecisions 清掉一次。
 */
@Component
public class CrowdSecWhitelistService {
	private static final Logger logger = LoggerFactory.getLogger(CrowdSecWhitelistService.class);
	public static final String LEGACY_FLAG = "crowdsecWhitelistDecisionsCleared20261023";

	@Inject
	SqlHelper sqlHelper;
	@Inject
	DenyAllowService denyAllowService;
	@Inject
	OperateLogService operateLogService;
	@Inject
	SettingService settingService;
	@Inject
	CrowdSecClient crowdSecClient;

	BooleanSupplier crowdsecReady;
	Function<String, CrowdSecClient.DeleteResult> deleteIp;
	IntSupplier deleteLegacy;

	@Init
	public void init() {
		crowdsecReady = () -> crowdSecClient.isConfigured() && crowdSecClient.canRead();
		deleteIp = ip -> crowdSecClient.deleteIpDecisions(ip);
		deleteLegacy = () -> crowdSecClient.deleteLegacyWhitelistDecisions();
	}

	/**
	 * denyAllow：added／exists；crowdsec：ok／notConfigured／failed（error 為錯誤碼，deleted 為失敗前已刪除的筆數）；
	 * denyConflicts：有一行剛好是這個 IP 的黑名單名稱（白名單優先生效）；
	 * allowExact：白名單有一行剛好是這個 IP。為 true 時之後編輯 denyConflicts 的黑名單會因黑白衝突被擋，要先移除此 IP；
	 * 為 false（只被白名單網段涵蓋）時不會被擋。
	 */
	public record Outcome(String denyAllow, String crowdsec, int deleted, int rangesKept, String error,
			List<String> denyConflicts, boolean allowExact) {
	}

	public Outcome whitelist(String ip, String adminName) {
		if (!IpMatch.isSingleIp(ip)) {
			throw new IllegalArgumentException("invalid_ip");
		}
		String target = ip.trim();
		String crowdsec = "notConfigured";
		int deleted = 0;
		int ranges = 0;
		String error = null;
		if (crowdsecReady.getAsBoolean()) {
			try {
				CrowdSecClient.DeleteResult r = deleteIp.apply(target);
				deleted = r.deleted();
				ranges = r.rangesKept();
				crowdsec = "ok";
			} catch (RuntimeException e) {
				crowdsec = "failed";
				Throwable cause = e;
				if (e instanceof CrowdSecClient.PartialDeleteException partial) {
					deleted = partial.deleted();
					cause = partial.getCause();
				}
				error = cause instanceof CrowdSecClient.MachineAuthException ? CrowdSecClient.MachineAuthException.CODE
						: cause instanceof CrowdSecClient.LapiUnavailableException ? CrowdSecClient.LapiUnavailableException.CODE
						: "crowdsec_error";
				logger.warn("whitelist {}: crowdsec delete failed after {} deleted: {}", target, deleted, cause.getMessage());
			}
		}
		String denyAllow = alreadyAllowed(target) ? "exists" : addAllow(target);
		operateLogService.addLog("", "[CrowdSec] whitelist " + target + " (decisions deleted: " + deleted
				+ ", ranges kept: " + ranges + ", allowlist: " + denyAllow + ", crowdsec: " + crowdsec + ")", adminName);
		return new Outcome(denyAllow, crowdsec, deleted, ranges, error, exactListsOf("deny", target),
				!exactListsOf("allow", target).isEmpty());
	}

	/**
	 * 放行整個網段：刪除本機名單中 scope=Ip 且在網段內的封鎖（值帶前綴的也算），與它重疊的網段封鎖保留並計數，社群名單不查也不刪；
	 * 白名單寫入 {@link CrowdSecTargetService#rangeKey} 的寫法，已有一行涵蓋整個網段時不新增。
	 * Outcome 的 denyConflicts、allowExact 比對的也是這個寫法。
	 *
	 * @throws IllegalArgumentException 不是帶前綴的有效網段（含 /0）
	 */
	public Outcome whitelistRange(String cidr, String adminName) {
		String target = CrowdSecTargetService.rangeKey(cidr);
		if (target == null || !ConfService.isValidIpOrCidr(cidr.trim())) {
			throw new IllegalArgumentException(NetGuard.ERR_INVALID_CIDR);
		}
		// 以下流程與 whitelist 相同但不共用：單一 IP 的流程不因網段而變動
		String crowdsec = "notConfigured";
		int deleted = 0;
		int ranges = 0;
		String error = null;
		if (crowdsecReady.getAsBoolean()) {
			try {
				CrowdSecClient.DeleteResult r = deleteLocalBansInside(target);
				deleted = r.deleted();
				ranges = r.rangesKept();
				crowdsec = "ok";
			} catch (RuntimeException e) {
				crowdsec = "failed";
				Throwable cause = e;
				if (e instanceof CrowdSecClient.PartialDeleteException partial) {
					deleted = partial.deleted();
					cause = partial.getCause();
				}
				error = cause instanceof CrowdSecClient.MachineAuthException ? CrowdSecClient.MachineAuthException.CODE
						: cause instanceof CrowdSecClient.LapiUnavailableException ? CrowdSecClient.LapiUnavailableException.CODE
						: "crowdsec_error";
				logger.warn("whitelist {}: crowdsec delete failed after {} deleted: {}", target, deleted, cause.getMessage());
			}
		}
		String denyAllow = rangeAlreadyAllowed(target) ? "exists" : addAllow(target);
		operateLogService.addLog("", "[CrowdSec] whitelist " + target + " (decisions deleted: " + deleted
				+ ", ranges kept: " + ranges + ", allowlist: " + denyAllow + ", crowdsec: " + crowdsec + ")", adminName);
		return new Outcome(denyAllow, crowdsec, deleted, ranges, error, exactListsOf("deny", target),
				!exactListsOf("allow", target).isEmpty());
	}

	/** 已刪除至少一筆之後才失敗時丟 PartialDeleteException，與 CrowdSecClient.deleteIpDecisions 相同 */
	private CrowdSecClient.DeleteResult deleteLocalBansInside(String rangeKey) {
		JSONArray bans = CrowdSecGuardController.parseBans(crowdSecClient.listBansRaw(false));
		int deleted = 0;
		int ranges = 0;
		for (int i = 0; i < bans.size(); i++) {
			JSONObject o = bans.getJSONObject(i);
			if (o == null) {
				continue;
			}
			String scope = o.getStr("scope");
			String value = o.getStr("value");
			if ("range".equalsIgnoreCase(scope)) {
				if (CrowdSecTargetService.covers(rangeKey, value) || CrowdSecTargetService.covers(value, rangeKey)) {
					ranges++;
				}
				continue;
			}
			if (!"ip".equalsIgnoreCase(scope) || !CrowdSecTargetService.covers(rangeKey, value)) {
				continue;
			}
			try {
				crowdSecClient.deleteDecision(String.valueOf(o.get("id")));
			} catch (RuntimeException e) {
				if (deleted == 0) {
					throw e;
				}
				throw new CrowdSecClient.PartialDeleteException(deleted, e);
			}
			deleted++;
		}
		return new CrowdSecClient.DeleteResult(deleted, ranges);
	}

	/** 白名單有沒有一行涵蓋整個網段；只算 nginx 實際會寫進白名單的行，all、非法 token 與 /0 都略過 */
	private boolean rangeAlreadyAllowed(String rangeKey) {
		for (DenyAllow a : denyAllowService.listByType("allow")) {
			if (a.getIp() == null) {
				continue;
			}
			for (String line : a.getIp().split("\n")) {
				String entry = line.trim();
				if (ConfService.isValidIpOrCidr(entry) && CrowdSecTargetService.covers(entry, rangeKey)) {
					return true;
				}
			}
		}
		return false;
	}

	/** 這個類型的名單中，有一行（去掉前後空白後）等於這個 IP 的名單名稱；只讀，不改使用者的名單 */
	private List<String> exactListsOf(String type, String ip) {
		List<String> names = new ArrayList<>();
		for (DenyAllow d : denyAllowService.listByType(type)) {
			if (d.getIp() == null) {
				continue;
			}
			for (String line : d.getIp().split("\n")) {
				if (ip.equals(line.trim())) {
					names.add(d.getName());
					break;
				}
			}
		}
		return names;
	}

	/** 只算 nginx 實際會寫進白名單的行：與 ConfService.collectIps 相同，all、非法 token 與 /0 都略過 */
	private boolean alreadyAllowed(String ip) {
		for (DenyAllow a : denyAllowService.listByType("allow")) {
			if (a.getIp() == null) {
				continue;
			}
			for (String line : a.getIp().split("\n")) {
				String entry = line.trim();
				if (ConfService.isValidIpOrCidr(entry) && IpMatch.contains(entry, ip)) {
					return true;
				}
			}
		}
		return false;
	}

	private String addAllow(String ip) {
		DenyAllow da = new DenyAllow();
		da.setName("CrowdSec FP " + ip);
		da.setIp(ip);
		da.setType("allow");
		sqlHelper.insertOrUpdate(da);
		return "added";
	}

	/** 清除舊 whitelist decision 一次；成功後設 flag，之後不再呼叫 LAPI。回 true 表示已完成 */
	public boolean cleanupLegacyWhitelistDecisions() {
		if ("1".equals(settingService.get(LEGACY_FLAG))) {
			return true;
		}
		try {
			int n = deleteLegacy.getAsInt();
			settingService.set(LEGACY_FLAG, "1");
			logger.info("Migration: deleted {} legacy nginxwebui whitelist decision(s)", n);
			return true;
		} catch (RuntimeException e) {
			logger.debug("legacy whitelist cleanup deferred: {}", e.getMessage());
			return false;
		}
	}
}
