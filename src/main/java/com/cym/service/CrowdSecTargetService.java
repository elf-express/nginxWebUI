package com.cym.service;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.cym.utils.IpMatch;
import com.cym.utils.NetGuard;

/** WAF 事件頁一次封鎖或放行多個 IP 與網段：解析貼上的文字、比對網段。 */
public class CrowdSecTargetService {
	public static final int MAX_TARGETS = 200;
	private static final String KIND_IP = "ip";
	private static final String KIND_RANGE = "range";

	/** kind：ip（value 是去掉 /32、/128 的位址，保留使用者的寫法）／range（value 是 rangeKey） */
	public record Target(String value, String kind) {
	}

	/** invalidLine：第一個無效行的行號（從 1 算，空行也算），沒有為 null；有無效行或 tooMany 時 items 為空 */
	public record Parsed(List<Target> items, Integer invalidLine, boolean tooMany) {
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
			int slash = line.indexOf('/');
			String host = slash < 0 ? line : line.substring(0, slash);
			if (slash < 0 || prefixOf(line) == maxPrefix(host)) {
				items.putIfAbsent(IpMatch.canonical(host), new Target(host, KIND_IP));
			} else {
				String key = rangeKey(line);
				items.putIfAbsent(key, new Target(key, KIND_RANGE));
			}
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

	/** line（IP 或網段）是否涵蓋整個 target（IP 或網段）：同位址族、line 的前綴不長於 target，且 target 的網路位址在 line 內 */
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

	/** 前綴長度；沒有前綴的單一 IP 算 32 或 128。只能傳已通過 NetGuard 且去過空白的值 */
	private static int prefixOf(String cidrOrIp) {
		int slash = cidrOrIp.indexOf('/');
		return slash < 0 ? maxPrefix(cidrOrIp) : Integer.parseInt(cidrOrIp.substring(slash + 1));
	}

	private static int maxPrefix(String host) {
		return host.indexOf(':') >= 0 ? 128 : 32;
	}
}
