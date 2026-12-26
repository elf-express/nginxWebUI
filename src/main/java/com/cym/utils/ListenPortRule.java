package com.cym.utils;

import java.util.regex.Pattern;

import com.cym.model.Server;

/** 存檔時只檢查監聽埠，不限制主機段或範圍順序。 */
public final class ListenPortRule {
	/** 一個 server 展開後最多的埠數（重複的埠也算，不含開 IPv6 多出來的那一倍）。 */
	public static final int MAX_PORTS = 4096;
	private static final Pattern PORT_OR_RANGE = Pattern.compile("[0-9]{1,5}(-[0-9]{1,5})?");
	private static final String OCTET = "(25[0-5]|2[0-4][0-9]|[01]?[0-9]{1,2})";
	private static final Pattern IPV4 = Pattern.compile(OCTET + "(\\." + OCTET + "){3}");

	private ListenPortRule() {
	}

	/** 取最後一個 ':' 之後的整段（沒有就是原字串），主機與 IPv6 括號都不含在內。 */
	public static String portPart(String listen) {
		if (listen == null) {
			return "";
		}
		return listen.substring(listen.lastIndexOf(':') + 1);
	}

	/**
	 * 算 portPart(listen) 展開後的埠數，不展開。切法與解析一致：Integer.parseInt 接受 +80 與全形數字，結尾逗號不算一段。
	 * null、端點不在 1–65535 或總數為 0 丟 IllegalArgumentException；超過 MAX_PORTS 由呼叫端比較。
	 */
	public static long countPorts(String listen) {
		if (listen == null) {
			throw new IllegalArgumentException("listen is null");
		}
		long total = 0;
		for (String part : portPart(listen).split(",")) {
			String[] range = part.split("-");
			if (range.length == 2) {
				total += Math.abs((long) endpoint(range[0]) - endpoint(range[1])) + 1;
			} else {
				endpoint(part);
				total++;
			}
		}
		if (total == 0) {
			throw new IllegalArgumentException("listen has no port");
		}
		return total;
	}

	private static int endpoint(String text) {
		int port = Integer.parseInt(text);
		if (port < 1 || port > 65535) {
			throw new IllegalArgumentException("port out of range");
		}
		return port;
	}

	/** 這筆 server 產生得出 listen 嗎：埠數在上限內、端點合格，HTTP 啟用轉址時轉址埠也合規。 */
	public static boolean canGenerate(Server server) {
		if (server == null || server.getListen() == null || server.getListen().isEmpty()) {
			return false;
		}
		try {
			if (countPorts(server.getListen()) > MAX_PORTS) {
				return false;
			}
		} catch (IllegalArgumentException e) {
			return false;
		}
		if (Integer.valueOf(0).equals(server.getProxyType()) && Integer.valueOf(1).equals(server.getSsl())
				&& Integer.valueOf(1).equals(server.getRewrite())) {
			return rewriteListenValid(server.getRewriteListen(), Integer.valueOf(1).equals(server.getIpv6()));
		}
		return true;
	}

	/**
	 * 轉址監聽會原樣接在 listen 後面，寫錯會讓整份設定過不了 nginx -t，所以只放行認得的寫法。
	 * 只看去掉開頭空白後、到第一個空白或分號為止的那段；開 IPv6 時還要取得到埠，才能另外產生 [::]: 那行。
	 */
	public static boolean rewriteListenValid(String rewriteListen, boolean ipv6) {
		if (rewriteListen == null || rewriteListen.isEmpty()) {
			return true;
		}
		int start = 0;
		while (start < rewriteListen.length() && isNginxBlank(rewriteListen.charAt(start))) {
			start++;
		}
		int end = start;
		while (end < rewriteListen.length() && !isNginxBlank(rewriteListen.charAt(end)) && rewriteListen.charAt(end) != ';') {
			end++;
		}
		String address = rewriteListen.substring(start, end);
		if (address.regionMatches(true, 0, "unix:", 0, 5)) {
			return address.length() > 5 && !ipv6;
		}
		if (address.startsWith("[") && address.endsWith("]")) {
			return !ipv6 && ServerInputValidator.isValidListenHost(address + ":");
		}
		if (address.indexOf(':') >= 0) {
			return ServerInputValidator.isValidListenHost(address) && isPortOrRange(portPart(address));
		}
		if (isPortOrRange(address)) {
			return !ipv6 || start == 0;
		}
		return !ipv6 && ("*".equals(address) || "localhost".equals(address) || IPV4.matcher(address).matches());
	}

	/** nginx 認的四種空白 */
	private static boolean isNginxBlank(char c) {
		return c == ' ' || c == '\t' || c == '\n' || c == '\r';
	}

	/** 單一埠，或前不大於後的範圍；1–5 位 ASCII 數字、1–65535。 */
	private static boolean isPortOrRange(String text) {
		if (!PORT_OR_RANGE.matcher(text).matches()) {
			return false;
		}
		int dash = text.indexOf('-');
		int first = Integer.parseInt(dash < 0 ? text : text.substring(0, dash));
		int last = dash < 0 ? first : Integer.parseInt(text.substring(dash + 1));
		return first >= 1 && first <= last && last <= 65535;
	}

	public static boolean isValid(String value) {
		if (value == null || value.isEmpty()) {
			return false;
		}
		String ports = portPart(value);
		for (String item : ports.split(",", -1)) {
			if (!PORT_OR_RANGE.matcher(item).matches()) {
				return false;
			}
			for (String endpoint : item.split("-")) {
				int port = Integer.parseInt(endpoint);
				if (port < 1 || port > 65535) {
					return false;
				}
			}
		}
		return true;
	}
}
