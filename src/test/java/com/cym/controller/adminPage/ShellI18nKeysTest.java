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
 * E-556 Task 6：頂端列節點名稱的五個 shellStr 鍵，三份 properties 逐字比對（值照 Plan Task 6「產出」）。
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
}
