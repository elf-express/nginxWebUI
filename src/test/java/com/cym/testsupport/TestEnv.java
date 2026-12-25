package com.cym.testsupport;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.HashMap;
import java.util.Map;

/**
 * E-775：測試用帳密從 repo 根目錄的 .env.test 讀（沒有就讀 .env.test.example），環境變數優先。
 * 與 tests/e2e/test-env.js 讀同一組變數，測試程式不再寫死密碼字面值。
 */
public final class TestEnv {
	private static final Map<String, String> FILE_VARS = load();

	private TestEnv() {
	}

	public static String get(String key) {
		String value = System.getenv(key);
		if (value == null || value.isBlank()) {
			value = FILE_VARS.get(key);
		}
		if (value == null || value.isBlank()) {
			throw new IllegalStateException("缺少測試變數 " + key + "：請設定環境變數，或寫進 .env.test（範例見 .env.test.example）");
		}
		return value;
	}

	/** 測試資料用的密碼：同一個標籤每次都得到同一個值 */
	public static String fixturePass(String label) {
		return get("NWU_TEST_FIXTURE_PASS") + "-" + label;
	}

	private static Map<String, String> load() {
		Path root = findRoot();
		Map<String, String> vars = new HashMap<>();
		if (root != null) {
			parse(root.resolve(".env.test.example"), vars);
			parse(root.resolve(".env.test"), vars);
		}
		return vars;
	}

	private static Path findRoot() {
		for (Path dir = Paths.get("").toAbsolutePath(); dir != null; dir = dir.getParent()) {
			if (Files.isRegularFile(dir.resolve(".env.test.example"))) {
				return dir;
			}
		}
		return null;
	}

	private static void parse(Path file, Map<String, String> vars) {
		if (!Files.isRegularFile(file)) {
			return;
		}
		try {
			for (String raw : Files.readAllLines(file, StandardCharsets.UTF_8)) {
				String line = raw.trim();
				int eq = line.indexOf('=');
				if (line.isEmpty() || line.startsWith("#") || eq < 1) {
					continue;
				}
				vars.put(line.substring(0, eq).trim(), line.substring(eq + 1).trim());
			}
		} catch (IOException e) {
			throw new IllegalStateException("讀不到 " + file, e);
		}
	}
}
