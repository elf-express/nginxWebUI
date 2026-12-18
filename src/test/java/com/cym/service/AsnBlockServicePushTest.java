package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.controller.adminPage.AsnController;
import com.cym.model.AsBlockIntent;
import com.cym.testsupport.FakeLapi;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.CrowdSecCredentials;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** ASN Manual 推送與撤銷經 machine 帳號寫進（假）LAPI。 */
class AsnBlockServicePushTest {
	private static final String PASSWORD = "machine-pass-0123456789";
	private static final String TAG = "nginxwebui:as-ban:AS64500";

	@TempDir
	Path tmp;

	private FakeLapi lapi;
	private InMemorySqlHelper sql;

	@BeforeEach
	void setUp() throws Exception {
		lapi = new FakeLapi("nginxwebui", PASSWORD, "bouncer-key-0123456789");
		sql = new InMemorySqlHelper();
	}

	@AfterEach
	void tearDown() {
		lapi.close();
	}

	private AsnBlockService service(String machinePassword) {
		return service(machinePassword, List.of("198.51.100.0/24", "2001:db8::/32"));
	}

	private AsnBlockService service(String machinePassword, List<String> cidrs) {
		CrowdSecClient client = new CrowdSecClient();
		Map<String, String> env = Map.of("CROWDSEC_LAPI_URL", lapi.url(), "CROWDSEC_MACHINE_PASSWORD", machinePassword);
		client.credentials = new CrowdSecCredentials(env::get, tmp.resolve("no-secrets"));
		AsnBlockService service = new AsnBlockService() {
			@Override
			List<String> fetchAggregatedCidrs(String asn) {
				return cidrs;
			}
		};
		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
		ReflectUtil.setFieldValue(service, "settingService", new SettingService() {
			@Override
			public String get(String key) {
				return AsnBlockService.SETTING_PROFILE.equals(key) ? AsnBlockService.PROFILE_MANUAL : null;
			}
		});
		ReflectUtil.setFieldValue(service, "crowdSecClient", client);
		return service;
	}

	private String intent() {
		AsBlockIntent intent = new AsBlockIntent();
		intent.setAsn("64500");
		intent.setDuration("24h");
		intent.setReasonTag(TAG);
		intent.setStatus(AsBlockIntent.STATUS_CANDIDATE);
		return sql.insertOrUpdate(intent);
	}

	@Test
	void manualPushWritesOneAlertPerRange() {
		String id = intent();

		service(PASSWORD).pushIntent(id);

		assertEquals(2, lapi.alertBodies.size());
		JSONObject d = JSONUtil.parseArray(lapi.alertBodies.get(0)).getJSONObject(0)
				.getJSONArray("decisions").getJSONObject(0);
		assertEquals("range", d.getStr("scope"));
		assertEquals("198.51.100.0/24", d.getStr("value"));
		assertEquals(TAG, d.getStr("scenario"));
		assertEquals("24h", d.getStr("duration"));
		assertEquals("ban", d.getStr("type"));
		assertEquals(1, lapi.logins.get());
		AsBlockIntent saved = sql.findById(id, AsBlockIntent.class);
		assertEquals(AsBlockIntent.STATUS_ACTIVE, saved.getStatus());
		assertEquals("", saved.getLastError());
	}

	@Test
	void wrongMachinePasswordStopsPushWithClearError() {
		String id = intent();

		CrowdSecClient.MachineAuthException e = assertThrows(CrowdSecClient.MachineAuthException.class,
				() -> service("wrong-password").pushIntent(id));

		assertEquals("crowdsec_machine_unauthorized", e.getMessage());
		assertEquals(1, lapi.loginAttempts.get());
		assertTrue(lapi.alertBodies.isEmpty());
		AsBlockIntent saved = sql.findById(id, AsBlockIntent.class);
		assertEquals(AsBlockIntent.STATUS_FAILED, saved.getStatus());
		assertEquals("machine_unauthorized", saved.getLastError());
	}

	@Test
	void lapiUnavailableAtLoginStopsPushAfterOneLoginAttempt() {
		String id = intent();
		lapi.loginStatus = 503;

		CrowdSecClient.LapiUnavailableException e = assertThrows(CrowdSecClient.LapiUnavailableException.class,
				() -> service(PASSWORD, List.of("198.51.100.0/24", "203.0.113.0/24", "2001:db8::/32")).pushIntent(id));

		assertEquals(1, lapi.loginAttempts.get());
		assertTrue(lapi.alertBodies.isEmpty());
		AsBlockIntent saved = sql.findById(id, AsBlockIntent.class);
		assertEquals(AsBlockIntent.STATUS_FAILED, saved.getStatus());
		assertEquals("lapi_unavailable", saved.getLastError());
	}

	@Test
	void revokeByReasonTagDeletesByScenario() {
		String id = intent();

		int n = service(PASSWORD).revokeByReasonTag(TAG);

		assertEquals(2, n);
		assertEquals(List.of("/v1/decisions?scenario=" + TAG), lapi.deletes);
		assertEquals(AsBlockIntent.STATUS_REVOKED, sql.findById(id, AsBlockIntent.class).getStatus());
	}

	@Test
	void crowdSecConfiguredFollowsMachineCredentials() {
		assertTrue(service(PASSWORD).isCrowdSecConfigured());
		assertFalse(service("").isCrowdSecConfigured());
	}

	// ───────────── E-616（D-DA21）：推送一開始就留下 lastPushAt ─────────────

	private record Saved(String status, Long lastPushAt) {
	}

	private AsnBlockService serviceWith(CrowdSecClient client) {
		AsnBlockService service = service(PASSWORD);
		client.credentials = service.crowdSecClient.credentials;
		ReflectUtil.setFieldValue(service, "crowdSecClient", client);
		return service;
	}

	/** InMemorySqlHelper 存的是同一個物件參照，所以記下每次存檔當時的值，才分得出有沒有存 */
	@Test
	void pushStartSavesLastPushAtBeforeFirstBan() {
		List<Saved> saves = new ArrayList<>();
		sql = new InMemorySqlHelper() {
			@Override
			public void updateAllColumnById(Object object) {
				AsBlockIntent intent = (AsBlockIntent) object;
				saves.add(new Saved(intent.getStatus(), intent.getLastPushAt()));
				super.updateAllColumnById(object);
			}
		};
		List<Saved> savedBeforeFirstBan = new ArrayList<>();
		AtomicInteger bans = new AtomicInteger();
		AsnBlockService service = serviceWith(new CrowdSecClient() {
			@Override
			public void banRange(String cidr, String duration, String reason) {
				if (bans.getAndIncrement() == 0) {
					savedBeforeFirstBan.addAll(saves);
				}
				try {
					Thread.sleep(5);
				} catch (InterruptedException e) {
					throw new AssertionError(e);
				}
			}
		});

		service.pushIntent(intent());

		assertEquals(2, bans.get());
		assertEquals(1, savedBeforeFirstBan.size());
		Saved start = savedBeforeFirstBan.get(0);
		assertEquals(AsBlockIntent.STATUS_PENDING, start.status());
		assertNotNull(start.lastPushAt());
		Saved end = saves.get(saves.size() - 1);
		assertEquals(AsBlockIntent.STATUS_ACTIVE, end.status());
		assertTrue(end.lastPushAt() > start.lastPushAt(), start + " → " + end);
	}

	/** 推到一半程序中止：意圖停在 pending，LAPI 上已有封鎖，撤銷仍要呼叫 LAPI */
	@Test
	void interruptedPushStillRevokesThroughLapi() {
		String id = intent();
		Error killed = new Error("e616 process killed");
		AtomicInteger bans = new AtomicInteger();
		AsnBlockService service = serviceWith(new CrowdSecClient() {
			@Override
			public void banRange(String cidr, String duration, String reason) {
				if (bans.getAndIncrement() > 0) {
					throw killed;
				}
				super.banRange(cidr, duration, reason);
			}
		});

		assertSame(killed, assertThrows(Error.class, () -> service.pushIntent(id)));

		AsBlockIntent interrupted = sql.findById(id, AsBlockIntent.class);
		assertEquals(AsBlockIntent.STATUS_PENDING, interrupted.getStatus());
		assertEquals(1, lapi.alertBodies.size());
		assertNotNull(interrupted.getLastPushAt());

		AsnController controller = new AsnController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "asnBlockService", service);
		JsonResult result = controller.revokeIntent(id, null);

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(List.of("/v1/decisions?scenario=" + TAG), lapi.deletes);
		assertEquals(AsBlockIntent.STATUS_REVOKED, sql.findById(id, AsBlockIntent.class).getStatus());
	}
}
