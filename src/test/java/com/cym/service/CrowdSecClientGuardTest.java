package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.function.IntConsumer;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;
import org.junit.jupiter.api.io.TempDir;

import com.cym.testsupport.FakeLapi;
import com.cym.utils.CrowdSecCredentials;
import com.cym.testsupport.TestEnv;

/** CrowdSec 防護頁用到的 LAPI 呼叫：依 IP 查、依來源列封鎖、刪除某 IP 的封鎖、清除舊 whitelist decision。 */
class CrowdSecClientGuardTest {
	private static final String MACHINE = "nginxwebui";
	private static final String PASSWORD = TestEnv.fixturePass("crowdsec-machine");
	private static final String KEY = "bouncer-key-0123456789";

	@TempDir
	Path tmp;
	private FakeLapi lapi;
	private final Map<String, String> env = new HashMap<>();

	@BeforeEach
	void setUp() throws Exception {
		lapi = new FakeLapi(MACHINE, PASSWORD, KEY);
		env.put("CROWDSEC_LAPI_URL", lapi.url());
		env.put("CROWDSEC_MACHINE_PASSWORD", PASSWORD);
		env.put("CROWDSEC_BOUNCER_KEY", KEY);
	}

	@AfterEach
	void tearDown() {
		lapi.close();
	}

	private CrowdSecClient client() {
		CrowdSecClient c = new CrowdSecClient();
		c.credentials = new CrowdSecCredentials(env::get, tmp.resolve("no-secrets"));
		return c;
	}

	@Test
	void decisionsForIpQueriesByIp() {
		lapi.decisionsJson = "[{\"id\":7,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"203.0.113.5\",\"origin\":\"crowdsec\"}]";
		String body = client().decisionsForIpRaw("203.0.113.5");
		assertTrue(body.contains("\"id\":7"));
		assertEquals("ip=203.0.113.5", lapi.decisionQueries.get(0));
	}

	@Test
	void decisionsForIpWrapsConnectionFailureAsLapiUnavailable() {
		lapi.close();
		CrowdSecClient.LapiUnavailableException e = assertThrows(CrowdSecClient.LapiUnavailableException.class,
				() -> client().decisionsForIpRaw("203.0.113.5"));
		assertTrue(e.getMessage() != null && !e.getMessage().contains(KEY));
	}

	@Test
	void decisionsForIpKeepsHttpErrorAsPlainFailure() {
		// LAPI 有回應（403 金鑰不對）時仍是一般失敗，不能被當成連不上
		env.put("CROWDSEC_BOUNCER_KEY", "wrong-key-0123456789");
		IllegalStateException e = assertThrows(IllegalStateException.class, () -> client().decisionsForIpRaw("203.0.113.5"));
		assertFalse(e instanceof CrowdSecClient.LapiUnavailableException);
	}

	@Test
	void decisionsForIpRejectsCidr() {
		assertThrows(IllegalArgumentException.class, () -> client().decisionsForIpRaw("203.0.113.0/24"));
		assertTrue(lapi.decisionQueries.isEmpty());
	}

	@Test
	void listBansUsesOriginGroups() {
		client().listBansRaw(false);
		client().listBansRaw(true);
		assertEquals("type=ban&origins=" + CrowdSecClient.LOCAL_ORIGINS, lapi.decisionQueries.get(0));
		assertEquals("type=ban&origins=" + CrowdSecClient.COMMUNITY_ORIGINS, lapi.decisionQueries.get(1));
	}

	@Test
	void activeDecisionAlertsUsesJwt() {
		lapi.alertsJson = "[{\"id\":1,\"created_at\":\"2026-10-23T10:00:00Z\",\"decisions\":[{\"id\":9}]}]";
		assertTrue(client().activeDecisionAlertsRaw().contains("\"id\":9"));
		assertEquals("has_active_decision=true&include_capi=false&limit=1000", lapi.alertQueries.get(0));
	}

	@Test
	void deleteIpDecisionsDeletesOnlyExactIpDecisions() {
		lapi.decisionsJson = "[{\"id\":7,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"203.0.113.5\"},"
				+ "{\"id\":8,\"type\":\"ban\",\"scope\":\"Range\",\"value\":\"203.0.113.0/24\"},"
				+ "{\"id\":9,\"type\":\"captcha\",\"scope\":\"Ip\",\"value\":\"203.0.113.5\"}]";

		CrowdSecClient.DeleteResult r = client().deleteIpDecisions("203.0.113.5");

		assertEquals(2, r.deleted());
		assertEquals(1, r.rangesKept());
		assertEquals(java.util.List.of("/v1/decisions/7", "/v1/decisions/9"), lapi.deletes);
	}

	@Test
	void deleteIpDecisionsMatchesEquivalentIpv6Spellings() {
		// LAPI 存壓縮寫法；使用者輸入完整寫法或大寫寫法，都是同一個位址
		lapi.decisionsJson = "[{\"id\":7,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"2001:db8::1\"},"
				+ "{\"id\":8,\"type\":\"ban\",\"scope\":\"Range\",\"value\":\"2001:db8::/64\"},"
				+ "{\"id\":9,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"2001:DB8:0:0:0:0:0:1\"},"
				+ "{\"id\":10,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"2001:db8::2\"}]";

		CrowdSecClient.DeleteResult r = client().deleteIpDecisions("2001:db8:0:0:0:0:0:1");

		assertEquals(2, r.deleted());
		assertEquals(2, r.rangesKept());
		assertEquals(java.util.List.of("/v1/decisions/7", "/v1/decisions/9"), lapi.deletes);
	}

	@Test
	void deleteIpDecisionsMatchesUppercaseInput() {
		lapi.decisionsJson = "[{\"id\":7,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"2001:db8::abcd\"}]";

		CrowdSecClient.DeleteResult r = client().deleteIpDecisions("2001:DB8::ABCD");

		assertEquals(1, r.deleted());
		assertEquals(0, r.rangesKept());
		assertEquals(java.util.List.of("/v1/decisions/7"), lapi.deletes);
	}

	@Test
	void deleteIpDecisionsKeepsIpv4ExactMatchAndIgnoresGarbageValues() {
		lapi.decisionsJson = "[{\"id\":7,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"203.0.113.5\"},"
				+ "{\"id\":8,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"203.0.113.50\"},"
				+ "{\"id\":9,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"example.com\"}]";

		CrowdSecClient.DeleteResult r = client().deleteIpDecisions("203.0.113.5");

		assertEquals(1, r.deleted());
		assertEquals(2, r.rangesKept());
		assertEquals(java.util.List.of("/v1/decisions/7"), lapi.deletes);
	}

	@Test
	void deleteLegacyWhitelistDecisionsOnlyTouchesWebuiOnes() {
		lapi.decisionsJson = "[{\"id\":3,\"type\":\"whitelist\",\"scenario\":\"nginxwebui:fp-whitelist\"},"
				+ "{\"id\":4,\"type\":\"whitelist\",\"scenario\":\"manual 'whitelist' from 'localhost'\"}]";

		assertEquals(1, client().deleteLegacyWhitelistDecisions());
		assertEquals("type=whitelist", lapi.decisionQueries.get(0));
		assertEquals(java.util.List.of("/v1/decisions/3"), lapi.deletes);
	}

	@Test
	void deleteIpDecisionsReportsHowManyWereDeletedBeforeAFailure() {
		lapi.decisionsJson = "[{\"id\":7,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"203.0.113.5\"},"
				+ "{\"id\":8,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"203.0.113.5\"},"
				+ "{\"id\":9,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"203.0.113.5\"}]";
		CrowdSecClient failsOnSecond = new CrowdSecClient() {
			private int calls;

			@Override
			public void deleteDecision(String decisionId) {
				if (++calls == 2) {
					throw new LapiUnavailableException("down");
				}
				super.deleteDecision(decisionId);
			}
		};
		failsOnSecond.credentials = new CrowdSecCredentials(env::get, tmp.resolve("no-secrets"));

		CrowdSecClient.PartialDeleteException e = assertThrows(CrowdSecClient.PartialDeleteException.class,
				() -> failsOnSecond.deleteIpDecisions("203.0.113.5"));

		assertEquals(1, e.deleted());
		assertTrue(e.getCause() instanceof CrowdSecClient.LapiUnavailableException);
		assertEquals(java.util.List.of("/v1/decisions/7"), lapi.deletes);
	}

	@Test
	void deleteIpDecisionsFailingOnTheFirstOneKeepsTheOriginalException() {
		lapi.decisionsJson = "[{\"id\":7,\"type\":\"ban\",\"scope\":\"Ip\",\"value\":\"203.0.113.5\"}]";
		lapi.rejectAllJwt = true;
		assertThrows(CrowdSecClient.MachineAuthException.class, () -> client().deleteIpDecisions("203.0.113.5"));
	}

	@Test
	void listDecisionsWrapsConnectionFailureAsLapiUnavailable() {
		lapi.close();
		CrowdSecClient.LapiUnavailableException e = assertThrows(CrowdSecClient.LapiUnavailableException.class,
				() -> client().listDecisionsRaw(10, 0));
		assertTrue(e.getMessage() != null && !e.getMessage().contains(KEY));
	}

	@Test
	void jwtRequestsWrapConnectionFailureAsLapiUnavailable() {
		CrowdSecClient c = client();
		// 先登入一次把 token 快取起來，之後 LAPI 停掉：失敗的是帶 JWT 的請求本身，不是登入
		c.activeDecisionAlertsRaw();
		lapi.close();
		assertThrows(CrowdSecClient.LapiUnavailableException.class, () -> c.deleteDecision("7"));
		assertThrows(CrowdSecClient.LapiUnavailableException.class, () -> c.banIp("203.0.113.5", "4h", "test"));
		CrowdSecClient.LapiUnavailableException e = assertThrows(CrowdSecClient.LapiUnavailableException.class,
				c::activeDecisionAlertsRaw);
		assertTrue(e.getMessage() != null && !e.getMessage().contains(PASSWORD));
	}

	/** 5xx 當成連不上（訊息不含密碼、金鑰與回應內容）；同一個呼叫回 400 時仍是一般失敗 */
	private void assertServerErrorIsLapiUnavailable(String message, IntConsumer setStatus, Executable call) {
		setStatus.accept(503);
		CrowdSecClient.LapiUnavailableException e = assertThrows(CrowdSecClient.LapiUnavailableException.class, call);
		assertEquals(message + " HTTP 503", e.getMessage());
		assertFalse(e.getMessage().contains(PASSWORD), e.getMessage());
		assertFalse(e.getMessage().contains(KEY), e.getMessage());
		assertFalse(e.getMessage().contains("error"), e.getMessage());

		setStatus.accept(400);
		IllegalStateException plain = assertThrows(IllegalStateException.class, call);
		assertFalse(plain instanceof CrowdSecClient.LapiUnavailableException);
		assertEquals(message + " HTTP 400", plain.getMessage());
	}

	@Test
	void activeDecisionAlertsServerErrorIsLapiUnavailable() {
		CrowdSecClient c = client();
		assertServerErrorIsLapiUnavailable("crowdsec activeDecisionAlerts", status -> lapi.alertsStatus = status,
				c::activeDecisionAlertsRaw);
	}

	@Test
	void decisionsForIpServerErrorIsLapiUnavailable() {
		CrowdSecClient c = client();
		assertServerErrorIsLapiUnavailable("crowdsec decisions", status -> lapi.decisionsStatus = status,
				() -> c.decisionsForIpRaw("203.0.113.5"));
		// 封鎖名單走同一個 GET /v1/decisions
		assertServerErrorIsLapiUnavailable("crowdsec decisions", status -> lapi.decisionsStatus = status,
				() -> c.listBansRaw(false));
	}

	@Test
	void deleteIpDecisionsNeedsMachine() {
		env.remove("CROWDSEC_MACHINE_PASSWORD");
		assertThrows(CrowdSecClient.NotConfiguredException.class, () -> client().deleteIpDecisions("203.0.113.5"));
	}
}
