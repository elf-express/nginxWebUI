package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.DenyAllow;
import com.cym.model.OperateLog;
import com.cym.testsupport.FakeLapi;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.utils.CrowdSecCredentials;

import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;

class CrowdSecWhitelistServiceTest {
	private InMemorySqlHelper sql;
	private CrowdSecWhitelistService svc;
	private final List<String> deletedFor = new ArrayList<>();
	private final Map<String, String> settingStore = new HashMap<>();
	private boolean configured = true;
	private RuntimeException failure;
	/** 網段放行測試用，由 useLapi 建立 */
	private FakeLapi lapi;
	/** 刪這個 id 時假 LAPI 回 503，其他 id 照常 */
	private String failDeleteId;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		DenyAllowService das = new DenyAllowService();
		das.sqlHelper = sql;
		OperateLogService ols = new OperateLogService();
		ols.sqlHelper = sql;
		SettingService settings = new SettingService() {
			@Override
			public String get(String key) {
				return settingStore.get(key);
			}

			@Override
			public void set(String key, String value) {
				settingStore.put(key, value);
			}
		};
		svc = new CrowdSecWhitelistService();
		svc.sqlHelper = sql;
		svc.denyAllowService = das;
		svc.operateLogService = ols;
		svc.settingService = settings;
		svc.crowdsecReady = () -> configured;
		svc.deleteIp = ip -> {
			if (failure != null) {
				throw failure;
			}
			deletedFor.add(ip);
			return new CrowdSecClient.DeleteResult(1, 1);
		};
	}

	@AfterEach
	void closeLapi() {
		if (lapi != null) {
			lapi.close();
		}
	}

	private List<DenyAllow> allows() {
		return sql.findAll(DenyAllow.class).stream().filter(d -> "allow".equals(d.getType())).toList();
	}

	@Test
	void deletesDecisionsAndAddsAllowlist() {
		CrowdSecWhitelistService.Outcome o = svc.whitelist("203.0.113.5", "admin");
		assertEquals("added", o.denyAllow());
		assertEquals("ok", o.crowdsec());
		assertEquals(1, o.deleted());
		assertEquals(1, o.rangesKept());
		assertEquals(List.of("203.0.113.5"), deletedFor);
		assertEquals("203.0.113.5", allows().get(0).getIp());
		assertEquals(1, sql.findAll(OperateLog.class).size());
	}

	@Test
	void existingAllowEntryNotDuplicated() {
		DenyAllow da = new DenyAllow();
		da.setType("allow");
		da.setName("office");
		da.setIp("203.0.113.0/24");
		sql.insertOrUpdate(da);
		assertEquals("exists", svc.whitelist("203.0.113.5", "admin").denyAllow());
		assertEquals(1, allows().size());
	}

	private void allow(String name, String ips) {
		DenyAllow da = new DenyAllow();
		da.setType("allow");
		da.setName(name);
		da.setIp(ips);
		sql.insertOrUpdate(da);
	}

	@Test
	void slashZeroAllAndGarbageLinesDoNotCountAsAlreadyAllowed() {
		// ConfService.collectIps 略過 all、/0 與非法行，nginx 的白名單裡沒有這些，所以照常新增
		allow("world v4", "0.0.0.0/0");
		allow("world v6 and junk", "::/0\nall\n203.0.113.5/abc\nnot-an-ip");
		CrowdSecWhitelistService.Outcome o = svc.whitelist("203.0.113.5", "admin");
		assertEquals("added", o.denyAllow());
		assertEquals(3, allows().size());
		assertTrue(allows().stream().anyMatch(a -> "203.0.113.5".equals(a.getIp())));
	}

	@Test
	void normalRangeNextToSlashZeroStillCountsAsAllowed() {
		allow("mixed", "0.0.0.0/0\n203.0.113.0/24");
		assertEquals("exists", svc.whitelist("203.0.113.5", "admin").denyAllow());
		assertEquals(1, allows().size());
	}

	@Test
	void crowdsecNotConfiguredStillWritesAllowlist() {
		configured = false;
		CrowdSecWhitelistService.Outcome o = svc.whitelist("203.0.113.5", "admin");
		assertEquals("notConfigured", o.crowdsec());
		assertEquals("added", o.denyAllow());
		assertTrue(deletedFor.isEmpty());
	}

	@Test
	void crowdsecFailureStillWritesAllowlist() {
		failure = new CrowdSecClient.MachineAuthException();
		CrowdSecWhitelistService.Outcome o = svc.whitelist("203.0.113.5", "admin");
		assertEquals("failed", o.crowdsec());
		assertEquals(CrowdSecClient.MachineAuthException.CODE, o.error());
		assertEquals(1, allows().size());
	}

	@Test
	void lapiUnavailableFailureCarriesItsOwnErrorCode() {
		failure = new CrowdSecClient.LapiUnavailableException("down");
		CrowdSecWhitelistService.Outcome o = svc.whitelist("203.0.113.5", "admin");
		assertEquals("failed", o.crowdsec());
		assertEquals(CrowdSecClient.LapiUnavailableException.CODE, o.error());
	}

	@Test
	void serverErrorOnDecisionDeleteReportsLapiUnavailable() throws Exception {
		String password = TestEnv.fixturePass("crowdsec-machine");
		try (FakeLapi lapi = new FakeLapi("nginxwebui", password, "bouncer-key-0123456789")) {
			lapi.decisionsJson = "[{\"id\":7,\"scope\":\"Ip\",\"value\":\"203.0.113.5\"}]";
			lapi.deleteStatus = 503;
			Map<String, String> env = Map.of("CROWDSEC_LAPI_URL", lapi.url(), "CROWDSEC_MACHINE_PASSWORD", password,
					"CROWDSEC_BOUNCER_KEY", "bouncer-key-0123456789");
			CrowdSecClient client = new CrowdSecClient();
			client.credentials = new CrowdSecCredentials(env::get, Path.of("target", "no-secrets-whitelist"));
			svc.deleteIp = client::deleteIpDecisions;

			CrowdSecWhitelistService.Outcome o = svc.whitelist("203.0.113.5", "admin");

			assertEquals("failed", o.crowdsec());
			assertEquals(CrowdSecClient.LapiUnavailableException.CODE, o.error());
			assertEquals(List.of("/v1/decisions/7"), lapi.deletes);
		}
	}

	private void deny(String name, String ips) {
		DenyAllow da = new DenyAllow();
		da.setType("deny");
		da.setName(name);
		da.setIp(ips);
		sql.insertOrUpdate(da);
	}

	@Test
	void reportsDenylistsHoldingTheExactIpWithoutTouchingThem() {
		deny("bad ips", "198.51.100.1\n203.0.113.5\n");
		deny("bad range", "203.0.113.0/24");
		deny("other", "203.0.113.50");
		CrowdSecWhitelistService.Outcome o = svc.whitelist("203.0.113.5", "admin");
		assertEquals(List.of("bad ips"), o.denyConflicts());
		assertEquals("added", o.denyAllow());
		// 不改使用者的黑名單
		List<String> denyIps = sql.findAll(DenyAllow.class).stream().filter(d -> "deny".equals(d.getType()))
				.map(DenyAllow::getIp).toList();
		assertTrue(denyIps.contains("198.51.100.1\n203.0.113.5\n"));
		assertEquals(3, denyIps.size());
	}

	@Test
	void partialDeleteFailureReportsDeletedCountAndTheUnderlyingErrorCode() {
		failure = new CrowdSecClient.PartialDeleteException(2, new CrowdSecClient.LapiUnavailableException("down"));
		CrowdSecWhitelistService.Outcome o = svc.whitelist("203.0.113.5", "admin");
		assertEquals("failed", o.crowdsec());
		assertEquals(2, o.deleted());
		assertEquals(CrowdSecClient.LapiUnavailableException.CODE, o.error());
		assertEquals("added", o.denyAllow());
		assertTrue(sql.findAll(OperateLog.class).get(0).getAfterConf().contains("decisions deleted: 2"));
	}

	@Test
	void allowExactTellsWhetherAnAllowlistHoldsTheIpItself() {
		deny("bad ips", "203.0.113.5");
		// 新增的白名單就是這個 IP 的精確行：之後編輯那份黑名單會被黑白衝突檢查擋下
		CrowdSecWhitelistService.Outcome added = svc.whitelist("203.0.113.5", "admin");
		assertEquals("added", added.denyAllow());
		assertTrue(added.allowExact());
		assertEquals(List.of("bad ips"), added.denyConflicts());

		// 只被白名單網段涵蓋：沒有精確行，衝突檢查（逐行比對）不會擋
		deny("more bad ips", "198.51.100.7");
		allow("office", "198.51.100.0/24");
		CrowdSecWhitelistService.Outcome covered = svc.whitelist("198.51.100.7", "admin");
		assertEquals("exists", covered.denyAllow());
		assertFalse(covered.allowExact());
		assertEquals(List.of("more bad ips"), covered.denyConflicts());
	}

	@Test
	void noDenyConflictsWhenNoListHasTheExactIp() {
		deny("bad range", "203.0.113.0/24");
		assertTrue(svc.whitelist("203.0.113.5", "admin").denyConflicts().isEmpty());
	}

	@Test
	void rejectsCidrAndGarbage() {
		assertThrows(IllegalArgumentException.class, () -> svc.whitelist("203.0.113.0/24", "admin"));
		assertThrows(IllegalArgumentException.class, () -> svc.whitelist("example.com", "admin"));
		assertTrue(allows().isEmpty());
	}

	/** 網段放行走真的 client 與假 LAPI；假 LAPI 不看 origins，這裡照真的 LAPI 依來源篩選，沒有資料時回 null */
	private void useLapi() throws Exception {
		String password = TestEnv.fixturePass("crowdsec-machine");
		lapi = new FakeLapi("nginxwebui", password, "bouncer-key-0123456789");
		Map<String, String> env = Map.of("CROWDSEC_LAPI_URL", lapi.url(), "CROWDSEC_MACHINE_PASSWORD", password,
				"CROWDSEC_BOUNCER_KEY", "bouncer-key-0123456789");
		CrowdSecClient client = new CrowdSecClient() {
			@Override
			public String listBansRaw(boolean community) {
				JSONArray all = parseArray(super.listBansRaw(community));
				List<String> origins = List.of((community ? COMMUNITY_ORIGINS : LOCAL_ORIGINS).split(","));
				JSONArray kept = new JSONArray();
				for (int i = 0; i < all.size(); i++) {
					if (origins.contains(all.getJSONObject(i).getStr("origin"))) {
						kept.add(all.getJSONObject(i));
					}
				}
				return kept.isEmpty() ? "null" : kept.toString();
			}

			@Override
			public void deleteDecision(String decisionId) {
				lapi.deleteStatus = decisionId.equals(failDeleteId) ? 503 : 0;
				super.deleteDecision(decisionId);
			}
		};
		client.credentials = new CrowdSecCredentials(env::get, Path.of("target", "no-secrets-whitelist"));
		svc.crowdSecClient = client;
	}

	private static String decision(int id, String origin, String scope, String value) {
		return new JSONObject().set("id", id).set("origin", origin).set("type", "ban").set("scope", scope).set("value", value)
				.toString();
	}

	private void lapiHas(String... decisions) {
		lapi.decisionsJson = "[" + String.join(",", decisions) + "]";
	}

	/** 本機名單：段內、段外各一個 IP，加一筆涵蓋兩者的網段封鎖 */
	private void lapiHasLocalBans() {
		lapiHas(decision(5, "crowdsec", "Ip", "203.0.113.5"), decision(200, "cscli", "Ip", "203.0.113.200"),
				decision(24, "cscli", "Range", "203.0.113.0/24"));
	}

	private List<String> allowIps() {
		return allows().stream().map(DenyAllow::getIp).toList();
	}

	private List<String> logs() {
		return sql.findAll(OperateLog.class).stream().map(OperateLog::getAfterConf).toList();
	}

	@Test
	void whitelistRangeDeletesIpsInside() throws Exception {
		useLapi();
		lapiHasLocalBans();
		CrowdSecWhitelistService.Outcome o = svc.whitelistRange("203.0.113.0/28", "admin");
		assertEquals("ok", o.crowdsec());
		assertEquals("added", o.denyAllow());
		assertEquals(1, o.deleted());
		assertEquals(1, o.rangesKept());
		assertEquals(List.of("/v1/decisions/5"), lapi.deletes);
		assertEquals(List.of("203.0.113.0/28"), allowIps());
		assertEquals("CrowdSec FP 203.0.113.0/28", allows().get(0).getName());

		// 刪到一半失敗：回報已刪的筆數，白名單照樣寫入
		lapi.deletes.clear();
		lapiHas(decision(1, "crowdsec", "Ip", "198.51.100.1"), decision(2, "crowdsec", "Ip", "198.51.100.2"),
				decision(3, "crowdsec", "Ip", "198.51.100.3"));
		failDeleteId = "2";
		o = svc.whitelistRange("198.51.100.0/28", "admin");
		assertEquals("failed", o.crowdsec());
		assertEquals(CrowdSecClient.LapiUnavailableException.CODE, o.error());
		assertEquals(1, o.deleted());
		assertEquals("added", o.denyAllow());
		assertEquals(List.of("/v1/decisions/1", "/v1/decisions/2"), lapi.deletes);
		assertEquals(List.of("203.0.113.0/28", "198.51.100.0/28"), allowIps());

		// 讀不到本機名單算失敗，不當成零筆
		lapi.deletes.clear();
		lapi.decisionsStatus = 503;
		o = svc.whitelistRange("192.0.2.0/28", "admin");
		assertEquals("failed", o.crowdsec());
		assertEquals(CrowdSecClient.LapiUnavailableException.CODE, o.error());
		assertEquals(0, o.deleted());
		assertEquals("added", o.denyAllow());
		assertTrue(lapi.deletes.isEmpty());
	}

	@Test
	void whitelistRangeKeepsOutsideIps() throws Exception {
		useLapi();
		lapiHas(decision(200, "crowdsec", "Ip", "203.0.113.200"),
				// 緊鄰網段的第一個段外位址
				decision(16, "crowdsec", "Ip", "203.0.113.16"),
				decision(5, "crowdsec", "Ip", "203.0.113.5"),
				// scope 是 Ip 但值比放行的網段大：不刪，也不算網段封鎖
				decision(8, "cscli", "Ip", "203.0.113.0/24"),
				// 涵蓋網段的、段內的網段封鎖都保留並計數
				decision(24, "cscli", "Range", "203.0.113.0/24"), decision(30, "cscli", "Range", "203.0.113.0/30"),
				// 不重疊的網段封鎖不計
				decision(28, "cscli", "Range", "203.0.113.16/28"), decision(51, "cscli", "Range", "198.51.100.0/24"));
		deny("same range", "198.51.100.1\n203.0.113.0/28");
		deny("bigger range", "203.0.113.0/24");
		// 主機位元不是 0 的寫法轉成網路位址，黑名單衝突也用轉換後的寫法比對
		CrowdSecWhitelistService.Outcome o = svc.whitelistRange("203.0.113.5/28", "admin");
		assertEquals("ok", o.crowdsec());
		assertEquals(1, o.deleted());
		assertEquals(2, o.rangesKept());
		assertEquals(List.of("/v1/decisions/5"), lapi.deletes);
		assertEquals(List.of("203.0.113.0/28"), allowIps());
		assertEquals("CrowdSec FP 203.0.113.0/28", allows().get(0).getName());
		assertEquals(List.of("same range"), o.denyConflicts());
		assertTrue(o.allowExact());

		// IPv6：壓縮、大寫寫法都算段內；白名單寫入 rangeKey 的完整寫法
		lapi.deletes.clear();
		lapiHas(decision(61, "crowdsec", "Ip", "2001:db8::1"), decision(62, "crowdsec", "Ip", "2001:DB8:0:0:A::5"),
				decision(63, "crowdsec", "Ip", "2001:db8:0:1::1"));
		o = svc.whitelistRange("2001:DB8::/64", "admin");
		assertEquals("ok", o.crowdsec());
		assertEquals("added", o.denyAllow());
		assertEquals(2, o.deleted());
		assertEquals(0, o.rangesKept());
		assertEquals(List.of("/v1/decisions/61", "/v1/decisions/62"), lapi.deletes);
		assertEquals(List.of("203.0.113.0/28", "2001:db8:0:0:0:0:0:0/64"), allowIps());
	}

	@Test
	void whitelistRangeDeletesPrefixedIpScope() throws Exception {
		useLapi();
		// 舊資料：scope 是 Ip、value 帶前綴；預覽會列出它，放行時也要刪掉
		lapiHas(decision(8, "cscli", "Ip", "203.0.113.4/30"));
		CrowdSecWhitelistService.Outcome o = svc.whitelistRange("203.0.113.0/28", "admin");
		assertEquals(1, o.deleted());
		assertEquals(0, o.rangesKept());
		assertEquals(List.of("/v1/decisions/8"), lapi.deletes);
	}

	@Test
	void whitelistRangeExistsWhenCovered() throws Exception {
		useLapi();
		// /0 與 all 不會寫進 nginx 白名單，/30 只涵蓋一部分，都不算已放行
		allow("not covering", "0.0.0.0/0\nall\n198.51.100.0/30");
		CrowdSecWhitelistService.Outcome o = svc.whitelistRange("198.51.100.0/28", "admin");
		assertEquals("added", o.denyAllow());
		assertEquals("ok", o.crowdsec());
		assertEquals(0, o.deleted());
		assertEquals(2, allows().size());
		assertTrue(allowIps().contains("198.51.100.0/28"));

		// 已被較大的網段涵蓋：不重複新增，段內的封鎖照刪
		allow("office", "203.0.113.0/24");
		lapiHasLocalBans();
		o = svc.whitelistRange("203.0.113.0/28", "admin");
		assertEquals("exists", o.denyAllow());
		assertFalse(o.allowExact());
		assertEquals(1, o.deleted());
		assertEquals(3, allows().size());
	}

	@Test
	void whitelistRangeLogsLikeSingleIp() throws Exception {
		useLapi();
		lapiHasLocalBans();
		// 單一 IP、/0、垃圾值，以及 ConfService 收但 rangeKey 不收的 /+24
		for (String bad : List.of("203.0.113.5", "203.0.113.0/0", "::/0", "203.0.113.0/33", "203.0.113.999/24",
				"203.0.113.0/abc", "203.0.113.0/+24", "example.com/24", "example.com", "")) {
			IllegalArgumentException e = assertThrows(IllegalArgumentException.class, () -> svc.whitelistRange(bad, "admin"),
					bad);
			assertEquals("invalid_cidr", e.getMessage(), bad);
		}
		assertTrue(logs().isEmpty());
		assertTrue(allows().isEmpty());
		assertTrue(lapi.decisionQueries.isEmpty());
		assertTrue(lapi.deletes.isEmpty());

		svc.whitelistRange("203.0.113.0/28", "admin");
		assertEquals(List.of("[CrowdSec] whitelist 203.0.113.0/28 (decisions deleted: 1, ranges kept: 1, "
				+ "allowlist: added, crowdsec: ok)"), logs());
		assertEquals("admin", sql.findAll(OperateLog.class).get(0).getAdminName());

		// CrowdSec 沒設定：不連 LAPI，仍寫白名單與紀錄
		configured = false;
		lapi.decisionQueries.clear();
		lapi.deletes.clear();
		CrowdSecWhitelistService.Outcome o = svc.whitelistRange("198.51.100.0/28", "admin");
		assertEquals("notConfigured", o.crowdsec());
		assertEquals("added", o.denyAllow());
		assertEquals(List.of("203.0.113.0/28", "198.51.100.0/28"), allowIps());
		assertTrue(lapi.decisionQueries.isEmpty());
		assertTrue(lapi.deletes.isEmpty());
		assertEquals("[CrowdSec] whitelist 198.51.100.0/28 (decisions deleted: 0, ranges kept: 0, "
				+ "allowlist: added, crowdsec: notConfigured)", logs().get(1));
	}

	@Test
	void whitelistRangeIgnoresCommunity() throws Exception {
		useLapi();
		// 段內的社群決定與一筆本機決定放在一起：只刪本機那筆，證明真的掃過名單
		lapiHas(decision(24, "CAPI", "Ip", "198.51.100.24"), decision(25, "lists", "Ip", "198.51.100.25"),
				decision(26, "CAPI", "Range", "198.51.100.0/25"), decision(7, "crowdsec", "Ip", "198.51.100.7"));
		CrowdSecWhitelistService.Outcome o = svc.whitelistRange("198.51.100.0/24", "admin");
		assertEquals("ok", o.crowdsec());
		assertEquals(1, o.deleted());
		assertEquals(0, o.rangesKept());
		assertEquals(List.of("/v1/decisions/7"), lapi.deletes);
		// 只查一次本機來源，沒有 ip= 查詢（decisionsForIpRaw 不分來源）
		assertEquals(List.of("type=ban&origins=" + CrowdSecClient.LOCAL_ORIGINS), lapi.decisionQueries);
	}

	@Test
	void legacyCleanupSetsFlagOnlyOnSuccess() {
		svc.deleteLegacy = () -> {
			throw new CrowdSecClient.LapiUnavailableException("down");
		};
		assertFalse(svc.cleanupLegacyWhitelistDecisions());
		svc.deleteLegacy = () -> 2;
		assertTrue(svc.cleanupLegacyWhitelistDecisions());
		svc.deleteLegacy = () -> {
			throw new AssertionError("must not run again");
		};
		assertTrue(svc.cleanupLegacyWhitelistDecisions());
	}
}
