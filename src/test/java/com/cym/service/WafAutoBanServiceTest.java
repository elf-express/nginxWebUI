package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.WafAutoBanService.Settings;
import com.cym.testsupport.InMemorySqlHelper;

/** WAF 自動封鎖的設定：預設值、三欄的範圍（不論開關都驗）、被拒後不變 */
class WafAutoBanServiceTest {
	private static final Settings DEFAULTS = new Settings(false, 10, 20, 4, false);

	private InMemorySqlHelper sql;
	private WafAutoBanService service;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		service = newService();
	}

	/** 每次都是新的 service 與 SettingService，只共用資料庫（等同重啟） */
	private WafAutoBanService newService() {
		SettingService settings = new SettingService();
		settings.sqlHelper = sql;
		WafAutoBanService s = new WafAutoBanService();
		s.settingService = settings;
		return s;
	}

	/** 從資料庫重新讀設定 */
	private Settings reread() {
		return newService().settings();
	}

	/** 先存 開、30、5、12，再把 key 的值直接改成 raw，回重新讀到的設定 */
	private Settings withStored(String key, String raw) {
		service.save(true, 30, 5, 12);
		service.settingService.set(key, raw);
		return reread();
	}

	/** 只有一欄不合法的 {時間窗, 次數, 時數}；合法的欄位是 60、6、24 */
	private static List<Integer[]> invalidRows() {
		List<Integer[]> rows = new ArrayList<>();
		for (Integer window : new Integer[] { null, -1, 0, 1441 }) {
			rows.add(new Integer[] { window, 6, 24 });
		}
		for (Integer threshold : new Integer[] { null, -1, 0, 100_001 }) {
			rows.add(new Integer[] { 60, threshold, 24 });
		}
		for (Integer hours : new Integer[] { null, -1, 0, 8761 }) {
			rows.add(new Integer[] { 60, 6, hours });
		}
		return rows;
	}

	private void assertRejected(boolean enabled, Integer[] row) {
		assertThrows(IllegalArgumentException.class, () -> service.save(enabled, row[0], row[1], row[2]),
				() -> enabled + " " + Arrays.toString(row));
	}

	@Test
	void settingsDefaultWhenNeverSaved() {
		assertEquals(DEFAULTS, service.settings());

		// 存過之後某一欄的值壞掉：只有那一欄回預設值
		for (String bad : new String[] { "abc", "0", "100001" }) {
			assertEquals(new Settings(true, 10, 5, 12, true), withStored(WafAutoBanService.KEY_WINDOW_MINUTES, bad), bad);
			assertEquals(new Settings(true, 30, 20, 12, true), withStored(WafAutoBanService.KEY_THRESHOLD, bad), bad);
			assertEquals(new Settings(true, 30, 5, 4, true), withStored(WafAutoBanService.KEY_HOURS, bad), bad);
		}
		assertEquals(new Settings(true, 10, 5, 12, true), withStored(WafAutoBanService.KEY_WINDOW_MINUTES, "1441"));
		assertEquals(new Settings(true, 30, 5, 4, true), withStored(WafAutoBanService.KEY_HOURS, "8761"));
	}

	@Test
	void saveRejectsOutOfRange() {
		for (boolean enabled : new boolean[] { true, false }) {
			for (Integer[] row : invalidRows()) {
				assertRejected(enabled, row);
			}
		}
		// 每欄的上下限本身都能存，存了讀得回來
		int[][] accepted = { { 1, 6, 24 }, { 1440, 6, 24 }, { 60, 1, 24 }, { 60, 100_000, 24 }, { 60, 6, 1 }, { 60, 6, 8760 } };
		for (boolean enabled : new boolean[] { true, false }) {
			for (int[] row : accepted) {
				service.save(enabled, row[0], row[1], row[2]);
				assertEquals(new Settings(enabled, row[0], row[1], row[2], true), reread());
			}
		}
	}

	@Test
	void saveKeepsOldOnReject() {
		for (boolean enabled : new boolean[] { true, false }) {
			for (Integer[] row : invalidRows()) {
				assertRejected(enabled, row);
				assertEquals(DEFAULTS, reread(), () -> "never saved " + Arrays.toString(row));
			}
		}
		// 送出的合法欄位都與舊值不同：只要存了任何一欄，再讀就會不同
		for (boolean old : new boolean[] { true, false }) {
			service.save(old, 30, 5, 12);
			Settings before = new Settings(old, 30, 5, 12, true);
			assertEquals(before, reread());
			for (boolean enabled : new boolean[] { true, false }) {
				for (Integer[] row : invalidRows()) {
					assertRejected(enabled, row);
					assertEquals(before, service.settings(), () -> "same service " + Arrays.toString(row));
					assertEquals(before, reread(), () -> "reread " + Arrays.toString(row));
				}
			}
		}
	}
}
