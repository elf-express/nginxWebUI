package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import java.util.stream.Stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import com.cym.controller.adminPage.CrowdSecController;
import com.cym.model.DenyAllow;
import com.cym.model.OperateLog;
import com.cym.service.CrowdSecTargetService.Applied;
import com.cym.service.CrowdSecTargetService.Done;
import com.cym.service.CrowdSecTargetService.Failed;
import com.cym.service.CrowdSecTargetService.Parsed;
import com.cym.service.CrowdSecTargetService.Preview;
import com.cym.service.CrowdSecTargetService.Target;
import com.cym.testsupport.FakeLapi;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.CrowdSecCredentials;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

class CrowdSecTargetServiceTest {
	private static final String BOUNCER_KEY = "bouncer-key-0123456789";
	private static final String LOCAL_QUERY = "type=ban&origins=" + CrowdSecClient.LOCAL_ORIGINS;
	private static final String UNREACHABLE = "連不到 CrowdSec";
	private static final Preview NO_CHANGE = new Preview(List.of(), 0, 0, null);

	private final String password = TestEnv.fixturePass("crowdsec-machine");
	private final Map<String, String> env = new HashMap<>();
	private FakeLapi lapi;
	private InMemorySqlHelper sql;
	private CrowdSecTargetService svc;
	/** 封鎖這個值時假 LAPI 回 503，其他值照常 */
	private String failBanFor;
	/** 為 true 時寫操作紀錄丟例外（資料庫出錯） */
	private boolean failLog;
	/** 每次 whitelistRange 收到的「網段 操作者」 */
	private final List<String> rangeCalls = new ArrayList<>();

	/** 真的 client、封鎖與白名單程式，只有 LAPI 與資料庫是替身 */
	@BeforeEach
	void setUp() throws Exception {
		lapi = new FakeLapi("nginxwebui", password, BOUNCER_KEY);
		env.put("CROWDSEC_LAPI_URL", lapi.url());
		env.put("CROWDSEC_MACHINE_PASSWORD", password);
		env.put("CROWDSEC_BOUNCER_KEY", BOUNCER_KEY);
		CrowdSecClient client = new CrowdSecClient() {
			@Override
			void postDecision(String duration, String reason, String scope, String value, String type) {
				lapi.postAlertsStatus = value.equals(failBanFor) ? 503 : 0;
				super.postDecision(duration, reason, scope, value, type);
			}
		};
		client.credentials = new CrowdSecCredentials(env::get, Path.of("target", "no-secrets-targets"));
		MessageUtils messages = TestMessages.load();
		messages.setSettingService(new SettingService() {
			@Override
			public String get(String key) {
				return "lang".equals(key) ? "zh_TW" : null;
			}
		});
		sql = new InMemorySqlHelper();
		DenyAllowService denyAllow = new DenyAllowService();
		denyAllow.sqlHelper = sql;
		OperateLogService operateLog = new OperateLogService() {
			@Override
			public void addLog(String beforeConf, String afterConf, String adminName) {
				if (failLog) {
					throw new IllegalStateException("database unavailable");
				}
				super.addLog(beforeConf, afterConf, adminName);
			}
		};
		operateLog.sqlHelper = sql;
		CrowdSecWhitelistService whitelist = new CrowdSecWhitelistService() {
			@Override
			public Outcome whitelistRange(String cidr, String adminName) {
				rangeCalls.add(cidr + " " + adminName);
				return super.whitelistRange(cidr, adminName);
			}
		};
		whitelist.sqlHelper = sql;
		whitelist.denyAllowService = denyAllow;
		whitelist.operateLogService = operateLog;
		whitelist.crowdSecClient = client;
		whitelist.init();
		CrowdSecController bans = new CrowdSecController();
		ReflectUtil.setFieldValue(bans, "crowdSecClient", client);
		ReflectUtil.setFieldValue(bans, "m", messages);
		svc = new CrowdSecTargetService();
		svc.crowdSecClient = client;
		svc.crowdSecController = bans;
		svc.crowdSecWhitelistService = whitelist;
		svc.denyAllowService = denyAllow;
		svc.operateLogService = operateLog;
		svc.m = messages;
	}

	@AfterEach
	void tearDown() {
		lapi.close();
	}

	private static Target ip(String value) {
		return new Target(value, "ip");
	}

	private static Target range(String value) {
		return new Target(value, "range");
	}

	private static String decision(int id, String origin, String scope, String value) {
		return new JSONObject().set("id", id).set("origin", origin).set("type", "ban").set("scope", scope).set("value", value)
				.toString();
	}

	private void lapiHas(String... decisions) {
		lapi.decisionsJson = "[" + String.join(",", decisions) + "]";
	}

	private void addList(String type, String name, String ips) {
		DenyAllow da = new DenyAllow();
		da.setType(type);
		da.setName(name);
		da.setIp(ips);
		sql.insertOrUpdate(da);
	}

	private List<String> allowIps() {
		return sql.findAll(DenyAllow.class).stream().filter(d -> "allow".equals(d.getType())).map(DenyAllow::getIp).toList();
	}

	private List<String> logs() {
		return sql.findAll(OperateLog.class).stream().map(OperateLog::getAfterConf).toList();
	}

	private JSONObject sentBan(int index) {
		return JSONUtil.parseArray(lapi.alertBodies.get(index)).getJSONObject(0).getJSONArray("decisions").getJSONObject(0);
	}

	private static void assertItems(String targets, Target... expected) {
		Parsed p = CrowdSecTargetService.parse(targets);
		assertNull(p.invalidLine());
		assertFalse(p.tooMany());
		assertEquals(List.of(expected), p.items());
	}

	private static void assertInvalid(int line, String targets) {
		Parsed p = CrowdSecTargetService.parse(targets);
		assertEquals(Integer.valueOf(line), p.invalidLine());
		assertFalse(p.tooMany());
		assertTrue(p.items().isEmpty());
	}

	/** 10.0.0.1 起連續 n 個不同的 IP（n 不超過 254），一行一個 */
	private static String distinctIps(int n) {
		return IntStream.rangeClosed(1, n).mapToObj(i -> "10.0.0." + i).collect(Collectors.joining("\n"));
	}

	@Test
	void parseSkipsBlankLinesAndTrims() {
		Target ip = new Target("198.51.100.24", "ip");
		Target range = new Target("203.0.113.0/28", "range");
		assertItems("198.51.100.24\n\n  203.0.113.0/28  ", ip, range);
		assertItems("198.51.100.24\r\n\r\n  203.0.113.0/28  \r\n", ip, range);
		assertItems("");
		assertItems(null);
	}

	@Test
	void parseReportsFirstInvalidLine() {
		assertInvalid(2, "198.51.100.24\n203.0.113.999\nexample.com");
		// 空行也算行號
		assertInvalid(3, "198.51.100.24\n\n203.0.113.999");
		// ConfService 收、但 IpMatch 無法處理的寫法也算無效
		assertInvalid(1, "203.0.113.0/+24");
		assertInvalid(1, "::ffff:102:304");
	}

	@Test
	void parseRejectsZeroPrefix() {
		assertInvalid(1, "10.0.0.0/0");
		assertInvalid(1, "2001:db8::/0");
	}

	@Test
	void parseDedupesSameAddress() {
		assertItems("198.51.100.24\n198.51.100.24/32", new Target("198.51.100.24", "ip"));
		// 保留第一次出現的寫法
		assertItems("2001:DB8::1\n2001:db8::1", new Target("2001:DB8::1", "ip"));
	}

	@Test
	void parseDedupesSameNetwork() {
		assertItems("203.0.113.5/28\n203.0.113.0/28", new Target("203.0.113.0/28", "range"));
		assertItems("2001:db8:0:0::/64\n2001:DB8::/64", new Target("2001:db8:0:0:0:0:0:0/64", "range"));
	}

	@Test
	void parseTreatsHostPrefixAsSingleIp() {
		assertItems("198.51.100.24/32", new Target("198.51.100.24", "ip"));
		assertItems("2001:db8::1\n2001:db8::1/128", new Target("2001:db8::1", "ip"));
		assertItems("2001:db8::1/128", new Target("2001:db8::1", "ip"));
		// IPv6 的 /32 是網段，不是單一 IP
		assertItems("2001:db8::/32", new Target("2001:db8:0:0:0:0:0:0/32", "range"));
	}

	@Test
	void parseFailsOverTwoHundred() {
		Parsed over = CrowdSecTargetService.parse(distinctIps(201));
		assertTrue(over.tooMany());
		assertNull(over.invalidLine());
		assertTrue(over.items().isEmpty());

		Parsed max = CrowdSecTargetService.parse(distinctIps(200));
		assertFalse(max.tooMany());
		assertEquals(200, max.items().size());

		// 上限算去重後的項目；無效行優先於過量
		assertFalse(CrowdSecTargetService.parse(distinctIps(200) + "\n10.0.0.1/32").tooMany());
		assertInvalid(202, distinctIps(201) + "\n203.0.113.999");
	}

	@Test
	void coversNeedsShorterPrefix() {
		assertFalse(CrowdSecTargetService.covers("203.0.113.0/28", "203.0.113.0/24"));
		assertTrue(CrowdSecTargetService.covers("203.0.113.0/24", "203.0.113.0/28"));
		assertTrue(CrowdSecTargetService.covers("203.0.113.0/24", "203.0.113.0/24"));
		assertTrue(CrowdSecTargetService.covers("203.0.113.0/24", "203.0.113.9"));
		assertFalse(CrowdSecTargetService.covers("203.0.113.0/24", "203.0.114.0/28"));
		// 單一 IP 的行不涵蓋網段；不同位址族不涵蓋
		assertFalse(CrowdSecTargetService.covers("203.0.113.0", "203.0.113.0/28"));
		assertFalse(CrowdSecTargetService.covers("203.0.113.0/24", "2001:db8::/64"));
		assertTrue(CrowdSecTargetService.covers("2001:db8::/32", "2001:DB8:1::/48"));
	}

	@Test
	void previewBanSkipsSameValueBan() {
		String mixed = "198.51.100.24\n\n203.0.113.0/28\n198.51.100.24/32";
		// 沒有任何封鎖（LAPI 回 null）：全部列出，同值只算一次
		assertEquals(new Preview(List.of(ip("198.51.100.24"), range("203.0.113.0/28")), 1, 1, null), svc.preview("ban", mixed));

		lapiHas(decision(1, "cscli", "Ip", "198.51.100.24"), decision(2, "cscli", "Range", "203.0.113.0/28"),
				decision(3, "cscli", "Range", "192.0.2.7/32"), decision(4, "cscli", "Ip", "2001:db8::1"),
				decision(5, "cscli", "Country", "TW"), decision(6, "cscli", "AS", "64500"));
		assertEquals(NO_CHANGE, svc.preview("ban", "198.51.100.24"));
		assertEquals(NO_CHANGE, svc.preview("ban", mixed));
		// 寫法不同但同值也略過；名單的 /32 視同單一 IP
		assertEquals(NO_CHANGE, svc.preview("ban", "203.0.113.5/28\n192.0.2.7\n2001:DB8:0:0:0:0:0:1"));
		// 只被別的網段涵蓋、或前綴不同，不是同值
		assertEquals(new Preview(List.of(ip("203.0.113.5"), range("203.0.113.0/24")), 1, 1, null),
				svc.preview("ban", "203.0.113.5\n198.51.100.24\n203.0.113.0/24"));

		// 每次預覽只讀一次本機名單；無效輸入與空白不查
		assertEquals(List.of(LOCAL_QUERY, LOCAL_QUERY, LOCAL_QUERY, LOCAL_QUERY, LOCAL_QUERY), lapi.decisionQueries);
		assertEquals(new Preview(List.of(), 0, 0, 2), svc.preview("ban", "198.51.100.24\n203.0.113.999"));
		assertEquals(NO_CHANGE, svc.preview("ban", " \n"));
		assertEquals(5, lapi.decisionQueries.size());
		assertTrue(lapi.alertBodies.isEmpty());

		// 舊版把網段封鎖存成 scope=ip 帶前綴，bouncer 不處理，不算已封鎖
		lapiHas(decision(9, "cscli", "ip", "203.0.113.0/28"));
		assertEquals(new Preview(List.of(range("203.0.113.0/28")), 0, 1, null), svc.preview("ban", "203.0.113.0/28"));
		lapiHas(decision(9, "cscli", "range", "203.0.113.0/28"));
		assertEquals(NO_CHANGE, svc.preview("ban", "203.0.113.0/28"));
	}

	@Test
	void previewAllowIpChecksAllOrigins() {
		addList("allow", "office", "0.0.0.0/0\n 198.51.100.0/24 ");
		Preview listed = new Preview(List.of(ip("198.51.100.24")), 1, 0, null);

		lapiHas(decision(7, "CAPI", "Ip", "198.51.100.24"));
		assertEquals(listed, svc.preview("allow", "198.51.100.24"));
		// 單一 IP 查詢不帶來源與類型
		assertEquals(List.of("ip=198.51.100.24"), lapi.decisionQueries);

		lapi.decisionsJson = "null";
		assertEquals(NO_CHANGE, svc.preview("allow", "198.51.100.24"));
		lapiHas();
		assertEquals(NO_CHANGE, svc.preview("allow", "198.51.100.24"));
		// 涵蓋它的網段決定不會因放行單一 IP 而刪除
		lapiHas(decision(8, "cscli", "Range", "198.51.100.0/24"));
		assertEquals(NO_CHANGE, svc.preview("allow", "198.51.100.24"));
		// 不在白名單就要列；nginx 不會寫入的 /0 行不算涵蓋
		assertEquals(new Preview(List.of(ip("192.0.2.9")), 1, 0, null), svc.preview("allow", "192.0.2.9"));

		// 只缺 machine 密碼：照查
		lapiHas(decision(7, "CAPI", "Ip", "198.51.100.24"));
		env.remove("CROWDSEC_MACHINE_PASSWORD");
		assertEquals(listed, svc.preview("allow", "198.51.100.24"));
		assertEquals(6, lapi.decisionQueries.size());
		// 兩種憑證都沒有：不查，只看白名單
		env.clear();
		assertEquals(new Preview(List.of(ip("192.0.2.9")), 1, 0, null), svc.preview("allow", "198.51.100.24\n192.0.2.9"));
		assertEquals(6, lapi.decisionQueries.size());
	}

	@Test
	void previewAllowRangeListsWhenIpsInside() {
		addList("allow", "office", "203.0.113.0/24");
		Preview listed = new Preview(List.of(range("203.0.113.0/28")), 0, 1, null);

		lapiHas(decision(1, "cscli", "Ip", "203.0.113.5"));
		assertEquals(listed, svc.preview("allow", "203.0.113.0/28"));
		assertEquals(List.of(LOCAL_QUERY), lapi.decisionQueries);

		lapi.decisionsJson = "null";
		assertEquals(NO_CHANGE, svc.preview("allow", "203.0.113.0/28"));
		// 段外的 IP 與段內的網段封鎖都不算
		lapiHas(decision(2, "cscli", "Ip", "203.0.113.200"), decision(3, "cscli", "Range", "203.0.113.0/30"));
		assertEquals(NO_CHANGE, svc.preview("allow", "203.0.113.0/28"));
		// 白名單只涵蓋一部分時要列；先清空名單，結果只看白名單涵蓋
		lapiHas();
		assertEquals(new Preview(List.of(range("203.0.112.0/23")), 0, 1, null), svc.preview("allow", "203.0.112.0/23"));
	}

	@Test
	void previewFailsWhenQueryFails() {
		addList("allow", "office", "198.51.100.24\n203.0.113.0/24");
		String[][] cases = { { "ban", "198.51.100.24" }, { "allow", "198.51.100.24" }, { "allow", "203.0.113.0/28" },
				// 不在白名單、本來就會列出的 IP，查詢失敗也不能照列
				{ "allow", "192.0.2.9" } };
		lapi.decisionsStatus = 503;
		for (String[] c : cases) {
			RuntimeException e = assertThrows(CrowdSecClient.LapiUnavailableException.class, () -> svc.preview(c[0], c[1]));
			assertEquals(UNREACHABLE, svc.errorText(e));
		}
		lapi.decisionsStatus = 0;
		lapi.decisionsJson = "{\"message\":\"error\"}";
		for (String[] c : cases) {
			RuntimeException e = assertThrows(IllegalStateException.class, () -> svc.preview(c[0], c[1]));
			assertEquals("CrowdSec 請求失敗", svc.errorText(e));
		}
		// 有 machine 密碼、沒有 bouncer 金鑰：不能當成零筆
		env.remove("CROWDSEC_BOUNCER_KEY");
		for (String[] c : cases) {
			RuntimeException e = assertThrows(CrowdSecClient.NotConfiguredException.class, () -> svc.preview(c[0], c[1]));
			assertEquals("Bouncer 金鑰未設定", svc.errorText(e));
		}

		assertThrows(IllegalStateException.class, () -> svc.preview("ban", distinctIps(201)));
		assertThrows(IllegalArgumentException.class, () -> svc.preview("delete", "198.51.100.24"));
		assertThrows(IllegalArgumentException.class, () -> svc.preview(null, "198.51.100.24"));
	}

	@Test
	void applySkipsUnchanged() {
		lapiHas(decision(1, "cscli", "Ip", "198.51.100.24"), decision(2, "cscli", "Range", "203.0.113.0/28"));
		assertEquals(new Applied(List.of(new Done("198.51.100.24", true, List.of(), false),
				new Done("203.0.113.0/28", true, List.of(), false)), List.of()),
				svc.apply("ban", "198.51.100.24\n203.0.113.0/28", "4h", "scan", "boss", true));
		assertTrue(lapi.alertBodies.isEmpty());
		// 每一項各自重讀名單
		assertEquals(List.of(LOCAL_QUERY, LOCAL_QUERY), lapi.decisionQueries);

		addList("allow", "office", "192.0.2.0/24");
		lapi.decisionsJson = "null";
		assertEquals(new Applied(List.of(new Done("192.0.2.9", true, List.of(), false)), List.of()),
				svc.apply("allow", "192.0.2.9", null, null, "boss", true));
		assertEquals(List.of("192.0.2.0/24"), allowIps());
		assertEquals(List.of(), logs());
	}

	@Test
	void applyContinuesAfterFailure() {
		failBanFor = "198.51.100.25";
		Applied r = svc.apply("ban", "198.51.100.24\n198.51.100.25\n203.0.113.0/28", null, null, "boss", true);

		assertEquals(List.of(new Done("198.51.100.24", false, List.of(), false),
				new Done("203.0.113.0/28", false, List.of(), false)), r.done());
		assertEquals(List.of(new Failed("198.51.100.25", UNREACHABLE)), r.failed());
		assertEquals(List.of("[CrowdSec] ban 198.51.100.24 4h", "[CrowdSec] ban 203.0.113.0/28 4h"), logs());
		assertTrue(sql.findAll(OperateLog.class).stream().allMatch(l -> "boss".equals(l.getAdminName())));
		// 三項都送出過（含失敗那項）
		assertEquals(3, lapi.alertBodies.size());
		assertEquals("ip", sentBan(0).getStr("scope"));
		assertEquals("198.51.100.24", sentBan(0).getStr("value"));
		assertEquals("range", sentBan(2).getStr("scope"));
		assertEquals("203.0.113.0/28", sentBan(2).getStr("value"));
		assertEquals("4h", sentBan(2).getStr("duration"));
		assertEquals("nginxwebui:manual", sentBan(2).getStr("scenario"));

		// 時長與原因照手動封鎖；原因裡的換行不能在紀錄裡多出一行
		svc.apply("ban", "192.0.2.7", "2h", "scan\n[CrowdSec] ban 192.0.2.8 4h", "boss", true);
		assertEquals("2h", sentBan(3).getStr("duration"));
		assertEquals("[CrowdSec] ban 192.0.2.7 2h (scan [CrowdSec] ban 192.0.2.8 4h)", logs().get(2));
		assertEquals(List.of(new Failed("192.0.2.9", "無效的時長（例如 4h）")),
				svc.apply("ban", "192.0.2.9", "soon", null, "boss", true).failed());
		assertEquals(3, logs().size());

		// 封鎖成功但寫不進紀錄：IP 已封鎖，仍算成功
		failLog = true;
		assertEquals(new Applied(List.of(new Done("192.0.2.10", false, List.of(), false)), List.of()),
				svc.apply("ban", "192.0.2.10", null, null, "boss", true));
		assertEquals("192.0.2.10", sentBan(4).getStr("value"));
		assertEquals(3, logs().size());
	}

	@Test
	void applyRechecksInput() {
		RuntimeException invalid = assertThrows(IllegalArgumentException.class,
				() -> svc.apply("ban", "198.51.100.24\n203.0.113.999", null, null, "boss", true));
		assertEquals("無效的 IP 或 CIDR", svc.errorText(invalid));
		assertThrows(IllegalArgumentException.class, () -> svc.apply("ban", distinctIps(201), null, null, "boss", true));
		assertThrows(IllegalArgumentException.class, () -> svc.apply("allow", "10.0.0.0/0", null, null, "boss", true));
		assertThrows(IllegalArgumentException.class, () -> svc.apply("delete", "198.51.100.24", null, null, "boss", true));
		assertThrows(IllegalArgumentException.class, () -> svc.apply(null, "198.51.100.24", null, null, "boss", true));

		// 過量與 action 不對沒有專用文字，顯示通用文字
		RuntimeException tooManyPreview = assertThrows(IllegalStateException.class,
				() -> svc.preview("ban", distinctIps(201)));
		RuntimeException tooManyApply = assertThrows(IllegalArgumentException.class,
				() -> svc.apply("ban", distinctIps(201), null, null, "boss", true));
		RuntimeException badAction = assertThrows(IllegalArgumentException.class,
				() -> svc.preview("delete", "198.51.100.24"));
		for (RuntimeException e : List.of(tooManyPreview, tooManyApply, badAction)) {
			assertEquals("CrowdSec 請求失敗", svc.errorText(e));
		}

		// 整批不做：沒有送出任何請求，也沒有紀錄與白名單
		assertTrue(lapi.userAgents.isEmpty());
		assertEquals(List.of(), logs());
		assertEquals(List.of(), allowIps());
	}

	@Test
	void applyAllowFailsWhenCrowdsecFails() {
		String target = "198.51.100.24";
		addList("deny", "bad ips", target);
		lapiHas(decision(7, "CAPI", "Ip", target));

		// 重查失敗：不呼叫 whitelist（它一定會寫白名單與紀錄），其他項照做
		lapi.decisionsStatus = 503;
		assertEquals(new Applied(List.of(), List.of(new Failed(target, UNREACHABLE), new Failed("192.0.2.9", UNREACHABLE))),
				svc.apply("allow", target + "\n192.0.2.9", null, null, "boss", true));
		lapi.decisionsStatus = 0;
		env.remove("CROWDSEC_BOUNCER_KEY");
		assertEquals(new Applied(List.of(), List.of(new Failed(target, "Bouncer 金鑰未設定"))),
				svc.apply("allow", target, null, null, "boss", true));
		env.put("CROWDSEC_BOUNCER_KEY", BOUNCER_KEY);
		assertEquals(List.of(), allowIps());
		assertEquals(List.of(), logs());
		assertTrue(lapi.deletes.isEmpty());

		// 刪決定失敗：白名單已寫入，但這項算失敗，再預覽仍列出
		lapi.deleteStatus = 503;
		assertEquals(new Applied(List.of(), List.of(new Failed(target, UNREACHABLE))),
				svc.apply("allow", target, null, null, "boss", true));
		assertEquals(List.of(target), allowIps());
		assertEquals(List.of(ip(target)), svc.preview("allow", target).items());
		lapi.deleteStatus = 0;
		lapi.rejectAllJwt = true;
		assertEquals(List.of(new Failed(target, "管理憑證無效")), svc.apply("allow", target, null, null, "boss", true).failed());
		lapi.rejectAllJwt = false;

		// LAPI 恢復後重試成功
		assertEquals(new Applied(List.of(new Done(target, false, List.of("bad ips"), true)), List.of()),
				svc.apply("allow", target, null, null, "boss", true));
		assertEquals(List.of("/v1/decisions/7", "/v1/decisions/7"), lapi.deletes);
		assertEquals(List.of(target), allowIps());
		assertEquals("[CrowdSec] whitelist 198.51.100.24 (decisions deleted: 1, ranges kept: 0, allowlist: exists, crowdsec: ok)",
				logs().get(logs().size() - 1));
		lapi.decisionsJson = "null";
		assertEquals(NO_CHANGE, svc.preview("allow", target));

		// 沒有設定 CrowdSec：寫進白名單就算成功
		env.clear();
		assertEquals(new Applied(List.of(new Done("192.0.2.9", false, List.of(), true)), List.of()),
				svc.apply("allow", "192.0.2.9", null, null, "boss", true));
		assertEquals(List.of(target, "192.0.2.9"), allowIps());
	}

	@Test
	void applyRangeAllowUsesWhitelistRange() {
		String target = "203.0.113.0/28";
		addList("deny", "bad nets", target);
		lapiHas(decision(7, "cscli", "Ip", "203.0.113.9"), decision(8, "cscli", "Ip", "203.0.113.200"));

		assertEquals(new Applied(List.of(new Done(target, false, List.of("bad nets"), true)), List.of()),
				svc.apply("allow", target, null, null, "boss", true));
		assertEquals(List.of("203.0.113.0/28 boss"), rangeCalls);
		assertEquals(List.of("/v1/decisions/7"), lapi.deletes);
		assertEquals(List.of(target), allowIps());
		assertEquals(List.of("[CrowdSec] whitelist 203.0.113.0/28 (decisions deleted: 1, ranges kept: 0, allowlist: added, crowdsec: ok)"),
				logs());
		assertEquals("boss", sql.findAll(OperateLog.class).get(0).getAdminName());

		// 已在白名單、段內也沒有封鎖：略過
		lapi.decisionsJson = "null";
		assertEquals(new Applied(List.of(new Done(target, true, List.of(), false)), List.of()),
				svc.apply("allow", target, null, null, "boss", true));
		// 讀不到本機名單：失敗，不當成零筆
		lapi.decisionsStatus = 503;
		List<Failed> unreachable = List.of(new Failed("192.0.2.0/28", UNREACHABLE));
		assertEquals(new Applied(List.of(), unreachable), svc.apply("allow", "192.0.2.5/28", null, null, "boss", true));
		assertEquals(1, rangeCalls.size());
		assertEquals(1, logs().size());
		assertEquals(List.of(target), allowIps());

		// 刪除封鎖失敗：這項算失敗；傳進去的是 rangeKey，不是使用者的寫法
		lapi.decisionsStatus = 0;
		lapi.deleteStatus = 503;
		lapiHas(decision(9, "cscli", "Ip", "192.0.2.9"));
		assertEquals(new Applied(List.of(), unreachable), svc.apply("allow", "192.0.2.5/28", null, null, "boss", true));
		assertEquals(List.of("203.0.113.0/28 boss", "192.0.2.0/28 boss"), rangeCalls);
	}

	/** 依序為：原本不需變更的網段、讀不到本機名單、和單一 IP 一起送 */
	@ParameterizedTest
	@CsvSource({ "203.0.113.0/24, 0, 203.0.113.0/28,", ", 503, 203.0.113.0/28,",
			", 0, 203.0.113.0/28 198.51.100.24, 198.51.100.24" })
	void applyRangeAllowNeedsSuperAdmin(String allowlist, int decisionsStatus, String targets, String allowedIp) {
		if (allowlist != null) {
			addList("allow", "office", allowlist);
		}
		lapi.decisionsStatus = decisionsStatus;

		Applied r = svc.apply("allow", targets.replace(' ', '\n'), null, null, "limited", false);

		assertEquals(List.of(new Failed("203.0.113.0/28", "無接口權限")), r.failed());
		assertEquals(allowedIp == null ? List.of() : List.of(new Done(allowedIp, false, List.of(), true)), r.done());
		assertEquals(List.of(), rangeCalls);
		assertEquals(Stream.of(allowlist, allowedIp).filter(Objects::nonNull).toList(), allowIps());
		assertEquals(allowedIp == null ? 0 : 1, logs().size());
		// 先判權限：網段那項不查本機名單
		assertFalse(lapi.decisionQueries.contains(LOCAL_QUERY));
	}
}
