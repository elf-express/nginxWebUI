package com.cym.utils;

import java.util.regex.Pattern;

/** Nginx 與負載均衡監控共用通知信箱。 */
public final class MonitorSettingCheck {
	private static final Pattern ADDRESS = Pattern.compile("^[^@\\s]+@[^@\\s]+$");

	private MonitorSettingCheck() {
	}

	public static String errorKey(String mail, String monitor) {
		if (!"true".equals(monitor) && !"false".equals(monitor)) {
			return "remoteStr.notFill";
		}
		String list = normalize(mail);
		if (list.isEmpty()) {
			return "true".equals(monitor) ? "remoteStr.emailTips" : null;
		}
		for (String address : list.split("[,;]", -1)) {
			if (!ADDRESS.matcher(address.trim()).matches()) {
				return "remoteStr.emailTips";
			}
		}
		return null;
	}

	public static String normalize(String mail) {
		return mail == null ? "" : mail.trim();
	}
}
