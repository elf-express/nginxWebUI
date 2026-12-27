package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertAll;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Properties;
import java.util.Set;
import java.util.TreeSet;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;

/**
 * E-836 Task 3：日誌檢視器與日誌分頁的 22 個新鍵，三語文字逐字照 E-832 設計稿 v5 文案表。
 */
public class LogI18nKeysTest {

	private static final String PREFIX = "logStr.";

	// 順序對應 NEW_KEYS 每列鍵名後的三欄（en_US、zh_TW、簡中）。
	private static final String[] FILES = { "messages_en_US.properties", "messages_zh_TW.properties",
			"messages.properties" };

	private static final String[][] NEW_KEYS = {
			{ "colTime", "Time", "時間", "时间" },
			{ "colLevel", "Level", "等級", "等级" },
			{ "colProcess", "Process", "程序", "进程" },
			{ "colMessage", "Message", "訊息", "消息" },
			{ "colIp", "Source IP", "來源 IP", "来源 IP" },
			{ "colMethod", "Method", "方法", "方法" },
			{ "colPath", "Path", "路徑", "路径" },
			{ "colStatus", "Status", "狀態碼", "状态码" },
			{ "colSize", "Size", "大小", "大小" },
			{ "colReferer", "Referer", "來源頁", "来源页" },
			{ "colUserAgent", "User-Agent", "User-Agent", "User-Agent" },
			{ "colHost", "Host", "Host", "Host" },
			{ "unitByte", "B", "B", "B" },
			{ "rawLine", "Raw", "原文", "原文" },
			{ "rawLineHint", "Format not recognized; showing the original line", "格式無法辨識，顯示原文", "格式无法识别，显示原文" },
			{ "unparsedNotice", "{0} lines could not be parsed and are shown as raw text", "{0} 行無法解析，已以原文顯示",
					"{0} 行无法解析，已以原文显示" },
			{ "sourceAuto", "Auto-discovered", "自動探索", "自动探索" },
			{ "sourceManual", "Manual", "手動", "手动" },
			{ "autoSourceHint", "Found in the nginx configuration. To change it, edit the nginx configuration",
					"由 Nginx 設定自動探索；如需變更，請修改 Nginx 設定", "由 Nginx 配置自动探索；如需变更，请修改 Nginx 配置" },
			{ "logTabs", "Logs", "日誌", "日志" },
			{ "noLogs", "No logs found", "找不到日誌", "找不到日志" },
			{ "noLogsHint", "Check the nginx configuration, or add a log file manually", "請確認 Nginx 設定，或手動添加日誌文件",
					"请确认 Nginx 配置，或手动添加日志文件" },
	};

	private Properties load(String file) throws IOException {
		Properties properties = new Properties();
		InputStream in = getClass().getClassLoader().getResourceAsStream(file);
		assertNotNull(in, file);
		try (InputStreamReader reader = new InputStreamReader(in, StandardCharsets.ISO_8859_1)) {
			properties.load(reader);
		}
		return properties;
	}

	@Test
	void newKeysHaveTheApprovedTextInEveryLanguage() throws IOException {
		List<Executable> checks = new ArrayList<>();
		for (int i = 0; i < FILES.length; i++) {
			String file = FILES[i];
			int column = i + 1;
			Properties properties = load(file);
			for (String[] row : NEW_KEYS) {
				String key = PREFIX + row[0];
				checks.add(() -> assertEquals(row[column], properties.getProperty(key), file + " -> " + key));
			}
		}
		// 一次列出所有不符的格子，不停在第一個
		assertAll(checks);
	}

	@Test
	void logKeySetsMatchAcrossFiles() throws IOException {
		Set<String> reference = logKeys(load(FILES[0]));
		for (String file : FILES) {
			assertEquals(reference, logKeys(load(file)), file);
		}
	}

	private static Set<String> logKeys(Properties properties) {
		Set<String> keys = new TreeSet<>();
		for (String key : properties.stringPropertyNames()) {
			if (key.startsWith(PREFIX)) {
				keys.add(key);
			}
		}
		return keys;
	}
}
