package com.cym.utils;

/** 產生 nginx 設定前，對使用者輸入值做的正規化 */
public class ConfValueUtils {

	private ConfValueUtils() {
	}

	/**
	 * 去掉值結尾的分號與空白。NgxParam 輸出時會自己補一個分號，值若自帶分號會變成 ";;"。
	 * 只處理結尾，多行值中間行的分號不動。
	 */
	public static String stripTrailingSemicolons(String value) {
		if (value == null) {
			return "";
		}
		int end = value.length();
		while (end > 0) {
			char ch = value.charAt(end - 1);
			if (ch != ';' && !Character.isWhitespace(ch)) {
				break;
			}
			end--;
		}
		return value.substring(0, end).trim();
	}

	/**
	 * 組出一行參數：「名稱 值」。值先去掉結尾分號；值為空時只回名稱，不留尾端空白。
	 * E-535：逐行存的 "}"（值為空）過去組成 "} " 再補分號變 "} ;"，躲過 handleConf 的 "};" 處理。
	 */
	public static String buildParamLine(String name, String value) {
		String n = name == null ? "" : name.trim();
		String v = stripTrailingSemicolons(value);
		if (n.isEmpty()) {
			return v;
		}
		if (v.isEmpty()) {
			return n;
		}
		return n + " " + v;
	}

	/** server_name 去頭尾空白，中間連續空白壓成單一空格；null 回空字串 */
	public static String normalizeServerName(String serverName) {
		if (serverName == null) {
			return "";
		}
		return serverName.trim().replaceAll("\\s+", " ");
	}
}
