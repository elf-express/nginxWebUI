package com.cym.utils;

import java.util.regex.Pattern;

import com.cym.model.Server;

/** 存檔時只檢查監聽埠，不限制主機段或範圍順序。 */
public final class ListenPortRule {
	/** 一個 server 展開後最多的埠數（重複的埠也算，不含開 IPv6 多出來的那一倍）。 */
	public static final int MAX_PORTS = 4096;
	private static final Pattern PORT_OR_RANGE = Pattern.compile("[0-9]{1,5}(-[0-9]{1,5})?");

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
	 * null、端點不在 0–65535 或總數為 0 丟 IllegalArgumentException；超過 MAX_PORTS 由呼叫端比較。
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
		if (port < 0 || port > 65535) {
			throw new IllegalArgumentException("port out of range");
		}
		return port;
	}

	/** 這筆 server 產生得出 listen 嗎：埠數在上限內、端點合格，HTTP 的 IPv6 轉址監聽也取得到埠。 */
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
				&& Integer.valueOf(1).equals(server.getRewrite()) && Integer.valueOf(1).equals(server.getIpv6())
				&& server.getRewriteListen() != null && !server.getRewriteListen().isEmpty()
				&& portPart(server.getRewriteListen()).isEmpty()) {
			return false;
		}
		return true;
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
