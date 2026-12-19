package com.cym.utils;

import java.util.regex.Pattern;

/** 存檔時只檢查監聽埠，不限制主機段或範圍順序。 */
public final class ListenPortRule {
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
