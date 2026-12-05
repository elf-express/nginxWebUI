package com.cym.service.ai;

import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 從 nginx -t 輸出找第一個錯誤的「路徑:行號」，對應到送來的主檔（temp/nginx.conf）或子檔（temp/conf.d/*） */
public final class NginxErrorLocator {
	public static final String MAIN_FILE = "nginx.conf";

	public record ErrorLocation(boolean main, String file, int line) {
	}

	private static final Pattern LEVEL = Pattern.compile("\\[(?:emerg|alert|crit|error)\\]");
	// 路徑取第一個「 in 」之後到行尾「:行號」之前，容許路徑含空白；之後只看路徑結尾的目錄與檔名
	private static final Pattern LOCATED = Pattern.compile("\\[(?:emerg|alert|crit|error)\\].*?\\s+in\\s+(.+):(\\d{1,9})\\s*$");

	private NginxErrorLocator() {
	}

	public static ErrorLocation locate(String output, List<String> subNames) {
		if (output == null) {
			return null;
		}
		// 只看第一個錯誤等級的行；它定位不到（例如 mime.types）就回 null，不改去指後面的行
		for (String text : output.replace("\r", "").split("\n")) {
			if (!LEVEL.matcher(text).find()) {
				continue;
			}
			Matcher m = LOCATED.matcher(text);
			if (!m.find()) {
				return null;
			}
			String path = m.group(1).replace('\\', '/');
			int slash = path.lastIndexOf('/');
			String name = path.substring(slash + 1);
			String dir = slash < 0 ? "" : path.substring(0, slash);
			int line = Integer.parseInt(m.group(2));
			if (dir.endsWith("/temp/conf.d")) {
				for (String sub : subNames) {
					if (sub != null && sub.replace(" ", "_").equals(name)) {
						return new ErrorLocation(false, sub, line);
					}
				}
			} else if (dir.endsWith("/temp") && MAIN_FILE.equals(name)) {
				return new ErrorLocation(true, MAIN_FILE, line);
			}
			return null;
		}
		return null;
	}
}
