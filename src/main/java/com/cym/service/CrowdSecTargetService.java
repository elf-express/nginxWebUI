package com.cym.service;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.controller.adminPage.CrowdSecController;
import com.cym.controller.adminPage.CrowdSecGuardController;
import com.cym.model.DenyAllow;
import com.cym.utils.IpMatch;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.NetGuard;

import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;

/** WAF 事件頁一次封鎖或放行多個 IP 與網段：解析貼上的文字、預覽會變更的項目、逐項執行。 */
@Component
public class CrowdSecTargetService {
	private static final Logger logger = LoggerFactory.getLogger(CrowdSecTargetService.class);
	public static final int MAX_TARGETS = 200;
	private static final String KIND_IP = "ip";
	private static final String KIND_RANGE = "range";
	/** CrowdSecWhitelistService 對其他錯誤也用這個代碼 */
	private static final String UNKNOWN_ERROR = "crowdsec_error";
	/** 超過 MAX_TARGETS：例外訊息，也是端點回應的 status；沒有專用文字，顯示 crowdsecStr.error */
	public static final String TOO_MANY_TARGETS = "WAF_TOO_MANY_TARGETS";
	/** action 不是 ban／allow：同樣顯示 crowdsecStr.error */
	private static final String INVALID_ACTION = "invalid_action";
	/** 不是超級管理員而放行網段：找不到 loginStr.notPermission 的文字時顯示 */
	private static final String NOT_PERMITTED = "not_permitted";

	@Inject
	CrowdSecClient crowdSecClient;
	@Inject
	CrowdSecController crowdSecController;
	@Inject
	CrowdSecWhitelistService crowdSecWhitelistService;
	@Inject
	DenyAllowService denyAllowService;
	@Inject
	OperateLogService operateLogService;
	@Inject
	MessageUtils m;

	/** kind：ip（value 是去掉 /32、/128 的位址，保留使用者的寫法）／range（value 是 rangeKey） */
	public record Target(String value, String kind) {
	}

	/** invalidLine：第一個無效行的行號（從 1 算，空行也算），沒有為 null；有無效行或 tooMany 時 items 為空 */
	public record Parsed(List<Target> items, Integer invalidLine, boolean tooMany) {
	}

	/** items 只含會變更的項目，ips、ranges 是其中 IP 與網段的個數；invalidLine 不為 null 時 items 為空 */
	public record Preview(List<Target> items, int ips, int ranges, Integer invalidLine) {
	}

	/** skipped：已經不需變更、沒有執行；denyConflicts、allowExact 見 {@link CrowdSecWhitelistService.Outcome}，封鎖與略過的項目為空清單、false */
	public record Done(String value, boolean skipped, List<String> denyConflicts, boolean allowExact) {
	}

	/** msg：給使用者看的文字（目前語系） */
	public record Failed(String value, String msg) {
	}

	public record Applied(List<Done> done, List<Failed> failed) {
	}

	/** 本機封鎖名單中 scope 為 Ip、Range 的值（{@link #keyOf} 的寫法） */
	private record LocalBans(Set<String> ips, Set<String> ranges) {
	}

	/** 一行一個 IP 或網段；同一位址或同一網段的不同寫法只留第一筆，上限算去重後的項目，無效行優先於過量 */
	public static Parsed parse(String targets) {
		Map<String, Target> items = new LinkedHashMap<>();
		String[] lines = targets == null ? new String[0] : targets.replace("\r", "").split("\n");
		for (int i = 0; i < lines.length; i++) {
			String line = lines[i].trim();
			if (line.isEmpty()) {
				continue;
			}
			// ConfService 會收 /+24、::ffff:102:304 這類 IpMatch 無法處理的寫法，兩個都過才算有效
			if (!ConfService.isValidIpOrCidr(line) || !NetGuard.isValidCidr(line)) {
				return new Parsed(List.of(), i + 1, false);
			}
			String key = keyOf(line);
			items.putIfAbsent(key, key.indexOf('/') < 0 ? new Target(hostOf(line), KIND_IP) : new Target(key, KIND_RANGE));
		}
		if (items.size() > MAX_TARGETS) {
			return new Parsed(List.of(), null, true);
		}
		return new Parsed(List.copyOf(items.values()), null, false);
	}

	/**
	 * 網段的固定寫法：遮罩後的網路位址（IpMatch.canonical）加前綴長度，例如 203.0.113.5/28 → 203.0.113.0/28；
	 * 不是帶前綴的網段（含 NetGuard 不收的寫法）回 null
	 */
	public static String rangeKey(String cidr) {
		if (!NetGuard.isValidCidr(cidr) || cidr.indexOf('/') < 0) {
			return null;
		}
		String c = cidr.trim();
		int prefix = prefixOf(c);
		try {
			// NetGuard 已確認是 IP 字面值，不會查 DNS
			byte[] net = InetAddress.getByName(c.substring(0, c.indexOf('/'))).getAddress();
			for (int i = prefix; i < net.length * 8; i++) {
				net[i / 8] &= (byte) ~(0x80 >> (i % 8));
			}
			return IpMatch.canonical(InetAddress.getByAddress(net).getHostAddress()) + "/" + prefix;
		} catch (UnknownHostException e) {
			return null;
		}
	}

	/**
	 * line（IP 或網段）是否涵蓋整個 target（IP 或網段）：同位址族、line 的前綴不長於 target，且 target 的網路位址在 line 內。
	 * 比對白名單行前，先過 ConfService.isValidIpOrCidr（nginx 不會寫入 /0 與非法行，這裡不擋）
	 */
	public static boolean covers(String line, String target) {
		if (target == null || target.indexOf('/') < 0) {
			return IpMatch.contains(line, target);
		}
		String key = rangeKey(target);
		if (key == null) {
			return false;
		}
		// contains 為 true 表示 line 格式有效且位址族相同，之後才能比前綴
		return IpMatch.contains(line, key.substring(0, key.indexOf('/'))) && prefixOf(line.trim()) <= prefixOf(key);
	}

	/**
	 * 預覽：只列會變更的項目，不寫入。有無效行時只回行號。
	 *
	 * @throws IllegalStateException    超過 MAX_TARGETS，或本機名單、單一 IP 查詢失敗（不當作零筆）
	 * @throws IllegalArgumentException action 不是 ban／allow
	 */
	public Preview preview(String action, String targets) {
		boolean ban = isBan(action);
		Parsed parsed = parse(targets);
		if (parsed.invalidLine() != null) {
			return new Preview(List.of(), 0, 0, parsed.invalidLine());
		}
		if (parsed.tooMany()) {
			throw new IllegalStateException(TOO_MANY_TARGETS);
		}
		LocalBans localBans = localBansFor(ban, parsed.items());
		List<Target> items = parsed.items().stream().filter(t -> needsChange(ban, t, localBans)).toList();
		int ips = (int) items.stream().filter(t -> KIND_IP.equals(t.kind())).count();
		return new Preview(items, ips, items.size() - ips, null);
	}

	/**
	 * 逐項執行，一項失敗不影響其他項；每項執行前各自重讀名單、照預覽的判準重查，已不需變更的不執行也不寫紀錄。
	 * 封鎖照 CrowdSecController.addDecision，放行照 CrowdSecWhitelistService 的 whitelist（IP）與
	 * whitelistRange（網段），紀錄由它寫。
	 *
	 * @param superAdmin 操作者是不是超級管理員；放行網段只有超級管理員能做，其他人這一項直接失敗、不重查
	 * @throws IllegalArgumentException action 不是 ban／allow，或輸入有無效行、超過 MAX_TARGETS；此時整批都沒有執行
	 */
	public Applied apply(String action, String targets, String duration, String reason, String adminName,
			boolean superAdmin) {
		boolean ban = isBan(action);
		Parsed parsed = parse(targets);
		if (parsed.invalidLine() != null) {
			throw new IllegalArgumentException(NetGuard.ERR_INVALID_CIDR);
		}
		if (parsed.tooMany()) {
			throw new IllegalArgumentException(TOO_MANY_TARGETS);
		}
		List<Done> done = new ArrayList<>();
		List<Failed> failed = new ArrayList<>();
		for (Target t : parsed.items()) {
			String value = t.value();
			boolean range = KIND_RANGE.equals(t.kind());
			if (!ban && range && !superAdmin) {
				failed.add(new Failed(value, msgOr("loginStr.notPermission", NOT_PERMITTED)));
				continue;
			}
			try {
				if (!needsChange(ban, t, localBansFor(ban, List.of(t)))) {
					done.add(new Done(value, true, List.of(), false));
				} else if (ban) {
					JsonResult<?> r = crowdSecController.addDecision(value, duration, reason);
					if (r.isSuccess()) {
						logBan(value, duration, reason, adminName);
						done.add(new Done(value, false, List.of(), false));
					} else {
						failed.add(new Failed(value, r.getMsg()));
					}
				} else {
					CrowdSecWhitelistService.Outcome o = range ? crowdSecWhitelistService.whitelistRange(value, adminName)
							: crowdSecWhitelistService.whitelist(value, adminName);
					if ("failed".equals(o.crowdsec())) {
						failed.add(new Failed(value, textOf(o.error())));
					} else {
						done.add(new Done(value, false, o.denyConflicts(), o.allowExact()));
					}
				}
			} catch (RuntimeException e) {
				failed.add(new Failed(value, errorText(e)));
			}
		}
		return new Applied(done, failed);
	}

	/** 封鎖已生效，寫不進操作紀錄時只記錯誤，不能讓這一項變成失敗 */
	private void logBan(String value, String duration, String reason, String adminName) {
		try {
			operateLogService.addLog("", CrowdSecGuardController.banLogText(value, duration, reason), adminName);
		} catch (RuntimeException e) {
			logger.error("crowdsec targets: banned {} but failed to save operate log", value, e);
		}
	}

	private static boolean isBan(String action) {
		if ("ban".equals(action)) {
			return true;
		}
		if ("allow".equals(action)) {
			return false;
		}
		throw new IllegalArgumentException(INVALID_ACTION);
	}

	/**
	 * 這一項執行後會不會有變更，預覽與執行共用。封鎖：本機名單沒有同值封鎖（網段只認 scope=Range，
	 * 舊版存成 scope=ip 帶前綴的 bouncer 不處理，等於沒擋）；放行：白名單沒有涵蓋它，或還有放行時會刪的決定。
	 * 放行 IP 一律先查 LAPI 再看白名單：查詢失敗就算失敗，不能因為不在白名單而略過查詢。
	 */
	private boolean needsChange(boolean ban, Target t, LocalBans localBans) {
		String value = t.value();
		if (ban) {
			String key = keyOf(value);
			return !localBans.ranges().contains(key) && (KIND_RANGE.equals(t.kind()) || !localBans.ips().contains(key));
		}
		boolean hasDecision = KIND_RANGE.equals(t.kind()) ? localBans.ips().stream().anyMatch(ip -> covers(value, ip))
				: hasIpDecision(value);
		return hasDecision || !allowlisted(denyAllowService.listByType("allow"), value);
	}

	/** 封鎖與放行網段才需要本機名單，其他情況不查、回空的 */
	private LocalBans localBansFor(boolean ban, List<Target> items) {
		if (items.stream().noneMatch(t -> ban || KIND_RANGE.equals(t.kind()))) {
			return new LocalBans(Set.of(), Set.of());
		}
		JSONArray bans = CrowdSecGuardController.parseBans(crowdSecClient.listBansRaw(false));
		return new LocalBans(keysOf(bans, "ip"), keysOf(bans, "range"));
	}

	/** 有沒有同一位址的 scope=Ip 決定，不限來源與類型。兩種憑證都沒有才不查；只缺 bouncer 金鑰時查詢會丟例外，不當成零筆 */
	private boolean hasIpDecision(String ip) {
		if (!crowdSecClient.isConfigured() && !crowdSecClient.canRead()) {
			return false;
		}
		return keysOf(CrowdSecGuardController.parseBans(crowdSecClient.decisionsForIpRaw(ip)), "ip").contains(keyOf(ip));
	}

	/** decisions 中這個 scope 的值，轉成 keyOf 的寫法；不是 IP 或網段的值略過 */
	private static Set<String> keysOf(JSONArray decisions, String scope) {
		Set<String> keys = new HashSet<>();
		for (int i = 0; i < decisions.size(); i++) {
			JSONObject o = decisions.getJSONObject(i);
			String key = o != null && scope.equalsIgnoreCase(o.getStr("scope")) ? keyOf(o.getStr("value")) : null;
			if (key != null) {
				keys.add(key);
			}
		}
		return keys;
	}

	/**
	 * 白名單有沒有一行涵蓋整個 target；只算 nginx 會寫入的行（all、非法 token 與 /0 都略過），
	 * 與 CrowdSecWhitelistService.alreadyAllowed 一致
	 */
	static boolean allowlisted(List<DenyAllow> allowLists, String target) {
		for (DenyAllow a : allowLists) {
			if (a.getIp() == null) {
				continue;
			}
			for (String line : a.getIp().split("\n")) {
				String entry = line.trim();
				if (ConfService.isValidIpOrCidr(entry) && covers(entry, target)) {
					return true;
				}
			}
		}
		return false;
	}

	/** 例外轉成給使用者看的文字，與 CrowdSecController.fail 的對應相同；不回傳未知例外的訊息，只有未知例外記堆疊 */
	public String errorText(RuntimeException e) {
		String code = codeOf(e);
		if (UNKNOWN_ERROR.equals(code)) {
			logger.error("crowdsec targets failed", e);
		} else {
			logger.warn("crowdsec targets failed: {}", e.getMessage());
		}
		return textOf(code);
	}

	private static String codeOf(RuntimeException e) {
		if (e instanceof CrowdSecClient.MachineAuthException) {
			return CrowdSecClient.MachineAuthException.CODE;
		}
		if (e instanceof CrowdSecClient.LapiUnavailableException) {
			return CrowdSecClient.LapiUnavailableException.CODE;
		}
		String message = e.getMessage();
		if (e instanceof CrowdSecClient.NotConfiguredException
				|| e instanceof IllegalArgumentException && NetGuard.ERR_INVALID_CIDR.equals(message)
				|| TOO_MANY_TARGETS.equals(message) || INVALID_ACTION.equals(message)) {
			return message;
		}
		return UNKNOWN_ERROR;
	}

	/** 錯誤碼轉成目前語系的文字；找不到文字時回代碼 */
	private String textOf(String code) {
		return switch (code) {
		case CrowdSecClient.MachineAuthException.CODE -> msgOr("crowdsecStr.machineInvalid", code);
		case CrowdSecClient.LapiUnavailableException.CODE -> msgOr("crowdsecStr.statusUnreachable", code);
		case CrowdSecClient.NotConfiguredException.BOUNCER_KEY -> msgOr("crowdsecStr.bouncerKeyNotConfigured", code);
		case CrowdSecClient.NotConfiguredException.MACHINE -> msgOr("crowdsecStr.machineNotConfigured", code);
		case NetGuard.ERR_INVALID_CIDR -> msgOr("crowdsecStr.invalidCidr", code);
		default -> msgOr("crowdsecStr.error", UNKNOWN_ERROR);
		};
	}

	private String msgOr(String key, String fallback) {
		try {
			String s = m.get(key);
			if (StrUtil.isNotBlank(s)) {
				return s;
			}
		} catch (RuntimeException e) {
			// 取文字失敗不能中斷其他項目
			logger.debug("message {} unavailable: {}", key, e.getMessage());
		}
		return fallback;
	}

	/** 比對用的固定寫法：單一 IP（含 /32、/128）為 IpMatch.canonical，網段為 rangeKey；都不是回 null */
	private static String keyOf(String value) {
		if (!NetGuard.isValidCidr(value)) {
			return null;
		}
		String v = value.trim();
		String host = hostOf(v);
		return prefixOf(v) == maxPrefix(host) ? IpMatch.canonical(host) : rangeKey(v);
	}

	private static String hostOf(String cidrOrIp) {
		int slash = cidrOrIp.indexOf('/');
		return slash < 0 ? cidrOrIp : cidrOrIp.substring(0, slash);
	}

	/** 前綴長度；沒有前綴的單一 IP 算 32 或 128。只能傳已通過 NetGuard 且去過空白的值 */
	private static int prefixOf(String cidrOrIp) {
		int slash = cidrOrIp.indexOf('/');
		return slash < 0 ? maxPrefix(cidrOrIp) : Integer.parseInt(cidrOrIp.substring(slash + 1));
	}

	private static int maxPrefix(String host) {
		return host.indexOf(':') >= 0 ? 128 : 32;
	}
}
