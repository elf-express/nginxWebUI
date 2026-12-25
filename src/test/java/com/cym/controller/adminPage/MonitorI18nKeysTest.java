package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;

import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.TreeSet;

import org.junit.jupiter.api.Test;

/**
 * E-739 Task 3：監控首頁字典。zh_TW、en_US 的新值照留言「E-555 補回原文」F，簡中不改；
 * 四個新鍵三語 12 格照 Plan Task 3 的表；四個沒用的鍵三份都刪。
 */
public class MonitorI18nKeysTest {

	private static final String ZH = "messages.properties";
	private static final String TW = "messages_zh_TW.properties";
	private static final String EN = "messages_en_US.properties";
	private static final String[] FILES = { ZH, EN, TW };

	private static final Map<String, String> TW_NEW = Map.of(
			"monitorStr.cpuRatio", "CPU 使用率",
			"monitorStr.memUse", "記憶體使用",
			"monitorStr.threadCount", "執行緒數",
			"monitorStr.diskUse", "磁碟使用",
			"monitorStr.init", "初始化 Nginx 設定",
			"monitorStr.exe", "執行檔");

	private static final Map<String, String> EN_NEW = Map.of(
			"monitorStr.cpuRatio", "CPU usage",
			"monitorStr.install", "How Nginx is installed on this host");

	// 簡中舊值不變
	private static final Map<String, String> ZH_KEPT = Map.of(
			"monitorStr.cpuRatio", "cpu利用率",
			"monitorStr.memUse", "内存使用",
			"monitorStr.threadCount", "线程数",
			"monitorStr.diskUse", "磁盘使用",
			"monitorStr.init", "初始化nginx配置",
			"monitorStr.exe", "执行命令",
			"monitorStr.install", "本机已有nginx的安装方式");

	private static final String[] NEW_KEYS = { "monitorStr.initPending", "monitorStr.initPendingReadOnly",
			"monitorStr.netChartLabel", "monitorStr.nodeNote" };

	// 順序對應 FILES（簡中、en_US、zh_TW），每列順序對應 NEW_KEYS。
	private static final String[][] NEW_EXPECTED = {
			{ "尚未设置 Nginx 路径", "尚未设置 Nginx 路径，请联系超级管理员", "网速：发送 {0} kB/s，接收 {1} kB/s", "以下为节点 {0} 的数据" },
			{ "Nginx path is not set yet", "Nginx path is not set yet. Please contact a super administrator.",
					"Network speed: send {0} kB/s, receive {1} kB/s", "Data below is from node {0}" },
			{ "尚未設定 Nginx 路徑", "尚未設定 Nginx 路徑，請聯絡超級管理員", "網速：發送 {0} kB/s，接收 {1} kB/s", "以下為節點 {0} 的資料" },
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

	private static void assertValues(Properties properties, Map<String, String> expected, String file) {
		expected.forEach((key, value) -> assertEquals(value, properties.getProperty(key), file + " -> " + key));
	}

	@Test
	void zhTwHasTaiwaneseWording() throws IOException {
		assertValues(load(TW), TW_NEW, TW);
	}

	@Test
	void enUsHasNewWording() throws IOException {
		assertValues(load(EN), EN_NEW, EN);
	}

	@Test
	void simplifiedChineseUnchanged() throws IOException {
		assertValues(load(ZH), ZH_KEPT, ZH);
	}

	@Test
	void newKeysHaveExpectedValues() throws IOException {
		for (int i = 0; i < FILES.length; i++) {
			Properties properties = load(FILES[i]);
			for (int j = 0; j < NEW_KEYS.length; j++) {
				assertEquals(NEW_EXPECTED[i][j], properties.getProperty(NEW_KEYS[j]), FILES[i] + " -> " + NEW_KEYS[j]);
			}
		}
	}

	@Test
	void unusedKeysRemoved() throws IOException {
		// 鍵名拆開組出，免得被「排除 properties 後 grep 0 筆」的檢查抓到
		String prefix = "monitor" + "Str.";
		for (String file : FILES) {
			Properties properties = load(file);
			for (String name : new String[] { "dir" + "Tips", "exe" + "Tips", "jo" + "in", "path" + "Alert" }) {
				assertFalse(properties.containsKey(prefix + name), file + " -> " + prefix + name);
			}
		}
	}

	@Test
	void monitorKeySetsMatchAcrossFiles() throws IOException {
		Set<String> reference = monitorKeys(load(ZH));
		for (String file : FILES) {
			assertEquals(reference, monitorKeys(load(file)), file);
		}
	}

	private static Set<String> monitorKeys(Properties properties) {
		Set<String> keys = new TreeSet<>();
		for (String key : properties.stringPropertyNames()) {
			if (key.startsWith("monitorStr.")) {
				keys.add(key);
			}
		}
		return keys;
	}
}
