package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.sql.SQLException;
import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.IntStream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.DenyAllow;
import com.cym.model.OperateLog;
import com.cym.model.Setting;
import com.cym.service.WafAutoBanService.Settings;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.WafAlertFixtures;

import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/**
 * WAF 自動封鎖。設定：預設值、三欄的範圍（不論開關都驗）、被拒後不變。
 * 封鎖：真的資料庫與事件寫入路徑，只替換 CrowdSecClient；時間都由 run(now) 傳入。
 */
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

	// ---- run：挑 IP 並封鎖 ----

	private static final long NOW = Instant.parse("2026-10-24T03:00:00Z").toEpochMilli();
	private static final long SEC = 1_000L;
	private static final long MIN = 60_000L;
	private static final long DAY = 1_440 * MIN;
	private static final String SHOP = "shop.example.test";
	private static final String IP_A = "198.51.100.9";
	private static final String IP_B = "198.51.100.10";

	/** banIp 收到的三個參數 */
	private record Ban(String ip, String duration, String reason) {
	}

	private static Ban ban(String ip) {
		return new Ban(ip, "4h", "nginxwebui:waf-auto-ban");
	}

	/** 假的 LAPI 邊界：記下呼叫，封鎖成功的 IP 會出現在下一次的本機名單 */
	private static final class FakeCrowdSec extends CrowdSecClient {
		final List<Boolean> listCalls = new ArrayList<>();
		final List<Ban> bans = new ArrayList<>();
		/** 本機名單中有效的封鎖 */
		final List<JSONObject> active = new ArrayList<>();
		/** 不是 null 時 listBansRaw 原樣回這段內容 */
		String rawList;
		/** 封鎖這個 IP 時丟例外 */
		String failingIp;

		void addActive(String scope, String value) {
			active.add(new JSONObject().set("id", active.size() + 1).set("origin", "crowdsec").set("type", "ban").set("scope", scope)
					.set("value", value).set("duration", "3h59m").set("scenario", "crowdsecurity/http-probing"));
		}

		@Override
		public String listBansRaw(boolean community) {
			listCalls.add(community);
			if (rawList != null) {
				return rawList;
			}
			return active.isEmpty() ? "null" : JSONUtil.toJsonStr(active);
		}

		@Override
		public void banIp(String ip, String duration, String reason) {
			if (ip.equals(failingIp)) {
				throw new LapiUnavailableException("crowdsec lapi unreachable");
			}
			bans.add(new Ban(ip, duration, reason));
			addActive("Ip", ip);
		}
	}

	/** 隔離的資料庫，接上真的設定、事件、名單與操作紀錄服務 */
	private static final class Rig implements AutoCloseable {
		final WafDatabaseFixture db = WafEventWriteIntegrationTest.openWithTables();
		final FakeCrowdSec crowdSec = new FakeCrowdSec();
		final WafEventService events = db.service();
		SettingService settings;
		WafAutoBanService service;
		private long nextAlertId = 1;

		Rig() throws Exception {
			try {
				db.tableUtils.initTable(Setting.class);
				db.tableUtils.initTable(DenyAllow.class);
				db.tableUtils.initTable(OperateLog.class);
				restart();
			} catch (Exception | Error e) {
				db.close();
				throw e;
			}
		}

		/** 重建服務，只留資料庫（等同重啟） */
		void restart() {
			settings = new SettingService();
			settings.sqlHelper = db.sqlHelper;
			settings.jdbcTemplate = db.jdbcTemplate;
			DenyAllowService denyAllow = new DenyAllowService();
			denyAllow.sqlHelper = db.sqlHelper;
			OperateLogService operateLog = new OperateLogService();
			operateLog.sqlHelper = db.sqlHelper;
			service = new WafAutoBanService();
			service.settingService = settings;
			service.crowdSecClient = crowdSec;
			service.wafEventService = events;
			service.denyAllowService = denyAllow;
			service.operateLogService = operateLog;
		}

		/** count 筆被 WAF 擋下的請求，每秒一筆，最新一筆在 newest */
		void blocks(String ip, int count, long newest) {
			store(blockAlerts(ip, count, newest));
		}

		List<JSONObject> blockAlerts(String ip, int count, long newest) {
			return IntStream.range(0, count).mapToObj(i -> at(WafAlertFixtures.vpatch(nextAlertId++, ip, Instant.EPOCH, SHOP), newest - i * SEC))
					.toList();
		}

		/** count 筆只記錄、沒有擋下的請求 */
		void logOnly(String ip, int count, long newest) {
			store(IntStream.range(0, count).mapToObj(i -> at(WafAlertFixtures.crsSqli(nextAlertId++, ip, Instant.EPOCH, SHOP), newest - i * SEC))
					.toList());
		}

		/** 走同步時的解析與寫入；每筆 alert 都要成為一個事件，準備的次數才算數 */
		private void store(List<JSONObject> alerts) {
			String page = WafAlertFixtures.array(alerts.toArray(new JSONObject[0]));
			assertEquals(alerts.size(), events.store(WafAlertParser.parseBatch(page).hits()));
		}

		/** fixture 的時間取整到秒；這裡改成帶毫秒 */
		private static JSONObject at(JSONObject alert, long epochMilli) {
			String iso = DateTimeFormatter.ISO_INSTANT.format(Instant.ofEpochMilli(epochMilli));
			return alert.set("created_at", iso).set("start_at", iso).set("stop_at", iso);
		}

		void addList(String type, String ips) {
			DenyAllow list = new DenyAllow();
			list.setName(type + " list");
			list.setType(type);
			list.setIp(ips);
			db.sqlHelper.insert(list);
		}

		/** 操作紀錄的「帳號|內容」，由舊到新 */
		List<String> logs() {
			List<String> out = new ArrayList<>();
			for (OperateLog log : db.sqlHelper.findAll(OperateLog.class)) {
				out.add(log.getAdminName() + "|" + log.getAfterConf());
			}
			Collections.reverse(out);
			return out;
		}

		/** 存著的上次自動封鎖時間 */
		Map<String, Long> lastBans() {
			Map<String, Long> out = new TreeMap<>();
			String json = settings.get(WafAutoBanService.KEY_LAST_BANS);
			if (json != null) {
				JSONObject stored = JSONUtil.parseObj(json);
				stored.keySet().forEach(ip -> out.put(ip, stored.getLong(ip)));
			}
			return out;
		}

		@Override
		public void close() {
			db.close();
		}
	}

	/** 剛好達門檻才封；時間窗含兩端，晚於 now 或早於時間窗起點的不算 */
	@Test
	void runBansAtThresholdOnly() throws Exception {
		try (Rig rig = new Rig()) {
			rig.service.save(true, 10, 20, 4);
			rig.blocks(IP_A, 18, NOW - SEC);
			rig.blocks(IP_A, 1, NOW);
			rig.blocks(IP_A, 1, NOW - 10 * MIN);
			rig.blocks(IP_B, 19, NOW - SEC);
			rig.blocks("198.51.100.11", 19, NOW - SEC);
			rig.blocks("198.51.100.11", 1, NOW + 1);
			rig.blocks("198.51.100.12", 19, NOW - SEC);
			rig.blocks("198.51.100.12", 1, NOW - 10 * MIN - 1);

			rig.service.run(NOW);

			assertEquals(List.of(new Ban(IP_A, "4h", "nginxwebui:waf-auto-ban")), rig.crowdSec.bans);
			assertEquals(List.of(false), rig.crowdSec.listCalls);
			assertEquals(List.of("|[CrowdSec] auto-ban 198.51.100.9 4h (WAF blocks: 20 in 10 min)"), rig.logs());
		}
		// 時間窗、次數、時數都照設定
		try (Rig rig = new Rig()) {
			rig.service.save(true, 30, 5, 12);
			rig.blocks(IP_A, 6, NOW - 20 * MIN);
			rig.blocks(IP_B, 4, NOW);

			rig.service.run(NOW);

			assertEquals(List.of(new Ban(IP_A, "12h", "nginxwebui:waf-auto-ban")), rig.crowdSec.bans);
			assertEquals(List.of("|[CrowdSec] auto-ban 198.51.100.9 12h (WAF blocks: 6 in 30 min)"), rig.logs());
		}
	}

	@Test
	void runIgnoresLogOnlyEvents() throws Exception {
		try (Rig rig = new Rig()) {
			rig.service.save(true, 10, 20, 4);
			rig.blocks(IP_A, 19, NOW - SEC);
			rig.logOnly(IP_A, 5, NOW - SEC);
			assertEquals(List.of(Map.of("action", "block", "n", 19L), Map.of("action", "log", "n", 5L)),
					rig.db.rows("SELECT action, COUNT(*) AS n FROM waf_event GROUP BY action ORDER BY action"));

			rig.service.run(NOW);
			assertEquals(List.of(), rig.crowdSec.bans);

			// 補到 20 筆 block 就封，次數不含只記錄的 5 筆
			rig.blocks(IP_A, 1, NOW - MIN);
			rig.service.run(NOW);
			assertEquals(List.of(ban(IP_A)), rig.crowdSec.bans);
			assertEquals(List.of("|[CrowdSec] auto-ban 198.51.100.9 4h (WAF blocks: 20 in 10 min)"), rig.logs());
		}
	}

	@Test
	void runSkipsAllowlistedAndLoopback() throws Exception {
		try (Rig rig = new Rig()) {
			rig.service.save(true, 10, 20, 4);
			String control = "203.0.113.9";
			// all 與 /0 不會寫進 nginx 白名單，不算；黑名單裡的 IP 照樣封
			rig.addList("allow", "all\n0.0.0.0/0\n 198.51.100.0/24 \n2001:db8:1::/48");
			rig.addList("deny", control);
			for (String ip : List.of(IP_A, "2001:db8:1::7", "127.0.0.1", "127.8.8.8", "::1", control)) {
				rig.blocks(ip, 20, NOW);
			}

			rig.service.run(NOW);

			assertEquals(List.of(ban(control)), rig.crowdSec.bans);
			assertEquals(1, rig.logs().size());
		}
	}

	@Test
	void runSkipsAlreadyBanned() throws Exception {
		try (Rig rig = new Rig()) {
			rig.service.save(true, 10, 20, 4);
			for (String ip : List.of(IP_A, "203.0.113.9", "2001:db8::5")) {
				rig.blocks(ip, 20, NOW);
			}
			rig.crowdSec.addActive("Country", "TW");
			rig.crowdSec.addActive("Range", "198.51.100.0/24");
			rig.crowdSec.addActive("Ip", "203.0.113.9");
			rig.crowdSec.addActive("Ip", "2001:DB8:0:0::5");

			rig.service.run(NOW);
			assertEquals(List.of(), rig.crowdSec.bans);
			assertEquals(List.of(), rig.logs());
			assertEquals(List.of(false), rig.crowdSec.listCalls);

			// 名單清空（LAPI 回 null）後同一批事件會封：前面沒封只因為名單
			rig.crowdSec.active.clear();
			rig.service.run(NOW);
			assertEquals(List.of(ban(IP_A), ban("2001:db8:0:0:0:0:0:5"), ban("203.0.113.9")), rig.crowdSec.bans);
		}
		// 名單讀不懂時不能當成沒有人被封；空白內容才是沒有封鎖
		try (Rig rig = new Rig()) {
			rig.service.save(true, 10, 20, 4);
			rig.blocks(IP_A, 20, NOW);
			rig.crowdSec.rawList = "{\"message\":\"private body\"}";
			IllegalStateException e = assertThrows(IllegalStateException.class, () -> rig.service.run(NOW));
			assertFalse(String.valueOf(e.getMessage()).contains("private body"), e.getMessage());
			assertEquals(List.of(), rig.crowdSec.bans);

			rig.crowdSec.rawList = " ";
			rig.service.run(NOW);
			assertEquals(List.of(ban(IP_A)), rig.crowdSec.bans);
		}
	}

	/** 自動封鎖過的 IP 只算之後的新事件：手動解除、改時間窗都不會讓同一批舊事件再觸發 */
	@Test
	void runCountsOnlyAfterLastAutoBan() throws Exception {
		try (Rig rig = new Rig()) {
			rig.service.save(true, 10, 20, 4);
			rig.blocks(IP_A, 20, NOW);
			rig.service.run(NOW);
			assertEquals(List.of(ban(IP_A)), rig.crowdSec.bans);
			rig.service.run(NOW + MIN);
			rig.crowdSec.active.clear();
			rig.service.run(NOW + MIN);
			assertEquals(List.of(ban(IP_A)), rig.crowdSec.bans);

			// 時間窗改 1 分鐘，期間封了別的 IP（會重寫時間點），A 的時間點要留著
			rig.service.save(true, 1, 20, 4);
			rig.blocks(IP_B, 20, NOW + 2 * MIN);
			rig.service.run(NOW + 2 * MIN);
			rig.crowdSec.active.clear();
			rig.service.save(true, 10, 20, 4);
			rig.service.run(NOW + 3 * MIN);
			assertEquals(List.of(ban(IP_A), ban(IP_B)), rig.crowdSec.bans);
			assertEquals(Map.of(IP_A, NOW, IP_B, NOW + 2 * MIN), rig.lastBans());

			// 封鎖之後的新事件重新起算；剛好在上次封鎖那一刻的舊事件不算
			rig.blocks(IP_A, 19, NOW + 4 * MIN);
			rig.service.run(NOW + 4 * MIN);
			assertEquals(2, rig.crowdSec.bans.size());
			rig.blocks(IP_A, 1, NOW + 5 * MIN);
			rig.service.run(NOW + 5 * MIN);
			assertEquals(List.of(ban(IP_A), ban(IP_B), ban(IP_A)), rig.crowdSec.bans);
			assertEquals("|[CrowdSec] auto-ban 198.51.100.9 4h (WAF blocks: 20 in 10 min)", rig.logs().get(2));

			// 時間點早於 now − 1440 分鐘才清
			String ipC = "198.51.100.11";
			String ipD = "198.51.100.12";
			long dayAfterB = NOW + 2 * MIN + DAY;
			rig.blocks(ipC, 20, dayAfterB);
			rig.service.run(dayAfterB);
			assertEquals(Map.of(IP_A, NOW + 5 * MIN, IP_B, NOW + 2 * MIN, ipC, dayAfterB), rig.lastBans());
			rig.blocks(ipD, 20, dayAfterB + 1);
			rig.service.run(dayAfterB + 1);
			assertEquals(Map.of(IP_A, NOW + 5 * MIN, ipC, dayAfterB, ipD, dayAfterB + 1), rig.lastBans());

			// 時間點讀不懂：記 warn、當成沒有前次
			rig.crowdSec.active.clear();
			rig.crowdSec.bans.clear();
			rig.settings.set(WafAutoBanService.KEY_LAST_BANS, "not json");
			try (LogCapture log = LogCapture.attach(WafAutoBanService.class)) {
				rig.service.run(dayAfterB + 2);
				assertTrue(log.messages().stream().anyMatch(m -> m.contains(WafAutoBanService.KEY_LAST_BANS)), log.messages().toString());
			}
			assertEquals(List.of(ban(ipC), ban(ipD)), rig.crowdSec.bans);
			assertEquals(Map.of(ipC, dayAfterB + 2, ipD, dayAfterB + 2), rig.lastBans());
		}
		// 封到一半失敗：例外往外丟，已封的那個時間點與紀錄都在，下次只封剩下的
		try (Rig rig = new Rig()) {
			rig.service.save(true, 10, 20, 4);
			rig.blocks(IP_A, 21, NOW);
			rig.blocks(IP_B, 20, NOW);
			rig.crowdSec.failingIp = IP_B;
			assertThrows(CrowdSecClient.LapiUnavailableException.class, () -> rig.service.run(NOW));
			assertEquals(Map.of(IP_A, NOW), rig.lastBans());
			assertEquals(List.of("|[CrowdSec] auto-ban 198.51.100.9 4h (WAF blocks: 21 in 10 min)"), rig.logs());

			rig.crowdSec.failingIp = null;
			rig.crowdSec.active.clear();
			rig.service.run(NOW + MIN);
			assertEquals(List.of(ban(IP_A), ban(IP_B)), rig.crowdSec.bans);
		}
	}

	/** 同一個 IPv6 的不同寫法合併計數，也共用同一個時間點 */
	@Test
	void runKeysIpv6ByCanonical() throws Exception {
		try (Rig rig = new Rig()) {
			Ban expected = ban("2001:db8:0:0:0:0:0:5");
			rig.service.save(true, 10, 20, 4);
			rig.blocks("2001:db8::5", 12, NOW);
			rig.blocks("2001:DB8:0:0::5", 8, NOW - MIN);
			assertEquals(List.of(Map.of("ips", 2L, "ip_keys", 1L)), distinctIps(rig));
			rig.service.run(NOW);
			assertEquals(List.of(expected), rig.crowdSec.bans);

			// 手動解除並重啟後，另一種寫法的舊事件單獨就達門檻，仍不再封
			rig.crowdSec.active.clear();
			rig.restart();
			rig.blocks("2001:DB8:0:0::5", 20, NOW - 2 * MIN);
			rig.service.run(NOW + MIN);
			assertEquals(List.of(expected), rig.crowdSec.bans);

			rig.blocks("2001:DB8:0:0::5", 20, NOW + 2 * MIN);
			rig.service.run(NOW + 2 * MIN);
			assertEquals(List.of(expected, expected), rig.crowdSec.bans);
		}
	}

	private static List<Map<String, Object>> distinctIps(Rig rig) throws SQLException {
		return rig.db.rows("SELECT COUNT(DISTINCT ip) AS ips, COUNT(DISTINCT ip_key) AS ip_keys FROM waf_event");
	}

	/** 一輪最多 100 個，次數多的先；被略過的不占名額，剩下的下一輪接著封 */
	@Test
	void runCapsAtOneHundred() throws Exception {
		try (Rig rig = new Rig()) {
			rig.service.save(true, 10, 2, 4);
			for (int i = 1; i <= 5; i++) {
				rig.blocks("198.51.100." + i, 4, NOW);
			}
			rig.crowdSec.addActive("Range", "198.51.100.0/24");
			for (int i = 100; i < 250; i++) {
				rig.blocks("203.0.113." + i, i < 150 ? 2 : 3, NOW);
			}
			List<Ban> most = IntStream.range(150, 250).mapToObj(i -> ban("203.0.113." + i)).toList();
			List<Ban> rest = IntStream.range(100, 150).mapToObj(i -> ban("203.0.113." + i)).toList();

			rig.service.run(NOW);
			assertEquals(100, rig.crowdSec.bans.size());
			assertEquals(most, rig.crowdSec.bans);
			assertEquals(100, rig.logs().size());

			rig.crowdSec.bans.clear();
			rig.service.run(NOW + MIN);
			assertEquals(rest, rig.crowdSec.bans);

			rig.crowdSec.bans.clear();
			rig.service.run(NOW + 2 * MIN);
			assertEquals(List.of(), rig.crowdSec.bans);
			assertEquals(List.of(false, false, false), rig.crowdSec.listCalls);
		}
	}

	/** 期間內封鎖過的 IP 超過兩批：每批都用各自的封鎖時間重算，不漏、不互相覆蓋 */
	@Test
	void blockCountsSinceCoversEveryChunk() throws Exception {
		int banned = 450;
		assertTrue(banned > 2 * WafEventService.BANNED_CHUNK);
		try (Rig rig = new Rig()) {
			Map<String, Long> lastBans = new HashMap<>();
			Map<String, Long> expected = new HashMap<>();
			List<JSONObject> alerts = new ArrayList<>();
			for (int i = 0; i < banned; i++) {
				String ip = "10.1." + (i / 250) + "." + (i % 250);
				// 封鎖時間兩種交錯：拿到別的 IP 的時間，封鎖那一刻的舊事件就會被算進來
				long lastBan = NOW - (i % 2 == 0 ? 5 : 3) * MIN;
				lastBans.put(ip, lastBan);
				alerts.addAll(rig.blockAlerts(ip, 1, lastBan));
				// 0、1 或 2 筆新事件；沒有新事件的 IP 不在結果裡
				int fresh = i % 3;
				alerts.addAll(rig.blockAlerts(ip, fresh, NOW));
				if (fresh > 0) {
					expected.put(ip, (long) fresh);
				}
			}
			for (int i = 1; i <= 3; i++) {
				String neverBanned = "198.51.100." + i;
				alerts.addAll(rig.blockAlerts(neverBanned, i + 2, NOW));
				expected.put(neverBanned, i + 2L);
			}
			// 封鎖時間早於這段期間：期間內的事件全算
			alerts.addAll(rig.blockAlerts("203.0.113.9", 4, NOW));
			lastBans.put("203.0.113.9", NOW - 11 * MIN);
			expected.put("203.0.113.9", 4L);
			rig.store(alerts);

			assertEquals(expected, rig.events.blockCountsSince(lastBans, NOW - 10 * MIN, NOW));
		}
	}

	@Test
	void runDoesNothingWhenDisabled() throws Exception {
		try (Rig rig = new Rig()) {
			rig.blocks(IP_A, 20, NOW);
			// 從沒存過
			rig.service.run(NOW);
			assertEquals(List.of(), rig.crowdSec.listCalls);
			rig.service.save(false, 10, 20, 4);
			rig.service.run(NOW);
			assertEquals(List.of(), rig.crowdSec.listCalls);
			assertEquals(List.of(), rig.crowdSec.bans);
			assertEquals(List.of(), rig.logs());

			// 同一批事件，打開就封：前面沒封只因為關閉
			rig.service.save(true, 10, 20, 4);
			rig.service.run(NOW);
			assertEquals(List.of(ban(IP_A)), rig.crowdSec.bans);
		}
	}
}
