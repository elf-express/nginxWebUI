package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Properties;

import org.junit.jupiter.api.Test;

/**
 * E-556 Task 6：頂端列節點名稱的五個 shellStr 鍵；Task 7：選單三個群組名稱與 upstream 名稱。
 * 三份 properties 逐字比對（值照 Plan Task 6、7「產出」）。
 */
public class ShellI18nKeysTest {

	private static final String ZH = "messages.properties";
	private static final String TW = "messages_zh_TW.properties";
	private static final String EN = "messages_en_US.properties";
	private static final String[] FILES = { ZH, EN, TW };

	private static final String[] NODE_KEYS = { "shellStr.nodeLocal", "shellStr.nodeRemote", "shellStr.nodeUnnamed",
			"shellStr.nodeAriaLocal", "shellStr.nodeAriaRemote" };

	// 順序對應 FILES（簡中、en_US、zh_TW），每列順序對應 NODE_KEYS。
	private static final String[][] NODE_EXPECTED = {
			{ "本地", "远程", "未命名节点", "当前节点：本地", "当前节点：远程 {0}" },
			{ "Local", "Remote", "Unnamed node", "Current node: local", "Current node: remote {0}" },
			{ "本地", "遠端", "未命名節點", "目前節點：本地", "目前節點：遠端 {0}" },
	};

	private static final String[] MENU_KEYS = { "menuStr.groupConfig", "menuStr.groupSecurity",
			"menuStr.groupObservability" };

	// 順序對應 FILES（簡中、en_US、zh_TW），每列順序對應 MENU_KEYS。
	private static final String[][] MENU_EXPECTED = {
			{ "设置", "安全与资源", "观测与数据" },
			{ "Configuration", "Security & Files", "Logs & Data" },
			{ "設定", "安全與資源", "觀測與資料" },
	};

	// 順序對應 FILES：簡中與 zh_TW 改名，en_US 不變。
	private static final String[] UPSTREAM_EXPECTED = { "upstream配置", "Upstream configuration", "upstream配置" };

	// E-815，順序對應 FILES。
	private static final String[] NODE_OUTDATED_EXPECTED = { "节点版本过旧，请先升级",
			"This node runs an older version. Upgrade it first.", "節點版本過舊，請先升級" };

	private Properties load(String file) throws IOException {
		Properties properties = new Properties();
		try (InputStream in = getClass().getClassLoader().getResourceAsStream(file)) {
			assertNotNull(in, file);
			properties.load(new InputStreamReader(in, StandardCharsets.ISO_8859_1));
		}
		return properties;
	}

	@Test
	void nodeKeysHaveExpectedValues() throws IOException {
		for (int i = 0; i < FILES.length; i++) {
			Properties properties = load(FILES[i]);
			for (int j = 0; j < NODE_KEYS.length; j++) {
				assertEquals(NODE_EXPECTED[i][j], properties.getProperty(NODE_KEYS[j]), FILES[i] + " -> " + NODE_KEYS[j]);
			}
		}
	}

	@Test
	void menuKeysHaveExpectedValues() throws IOException {
		for (int i = 0; i < FILES.length; i++) {
			Properties properties = load(FILES[i]);
			for (int j = 0; j < MENU_KEYS.length; j++) {
				assertEquals(MENU_EXPECTED[i][j], properties.getProperty(MENU_KEYS[j]), FILES[i] + " -> " + MENU_KEYS[j]);
			}
		}
	}

	@Test
	void upstreamNameUpdated() throws IOException {
		for (int i = 0; i < FILES.length; i++) {
			assertEquals(UPSTREAM_EXPECTED[i], load(FILES[i]).getProperty("menuStr.upstream"), FILES[i]);
		}
	}

	@Test
	void nodeOutdatedHasExpectedValues() throws IOException {
		for (int i = 0; i < FILES.length; i++) {
			assertEquals(NODE_OUTDATED_EXPECTED[i], load(FILES[i]).getProperty("shellStr.nodeOutdated"), FILES[i]);
		}
	}
}
