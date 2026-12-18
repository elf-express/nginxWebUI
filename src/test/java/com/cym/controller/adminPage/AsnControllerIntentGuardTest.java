package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.AsBlockIntent;
import com.cym.service.AsnBlockService;
import com.cym.service.CrowdSecClient;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/**
 * E-616（D-DA19、D-DA21）：同一 ASN 不能重複加入封鎖意圖；
 * 從沒推送過的意圖撤銷時只改狀態，不呼叫 CrowdSec LAPI。
 */
class AsnControllerIntentGuardTest {
	private static final String ASN = "13335";

	/** 只記錄刪除呼叫的 CrowdSec 替身 */
	private static class CountingCrowdSecClient extends CrowdSecClient {
		boolean configured = true;
		int deletes;

		@Override
		public boolean isConfigured() {
			return configured;
		}

		@Override
		public int deleteDecisionsByReasonEquals(String reason) {
			assertEquals(AsnBlockService.reasonTagForAsn(ASN), reason);
			deletes++;
			return 7;
		}
	}

	private InMemorySqlHelper sql;
	private MessageUtils m;
	private CountingCrowdSecClient crowdSec;
	private AsnController controller;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		crowdSec = new CountingCrowdSecClient();
		AsnBlockService service = new AsnBlockService();
		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
		ReflectUtil.setFieldValue(service, "settingService", settingService);
		ReflectUtil.setFieldValue(service, "crowdSecClient", crowdSec);
		service.setProfile(AsnBlockService.PROFILE_MANUAL);
		controller = new AsnController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "asnBlockService", service);
	}

	private String intent(String status) {
		AsBlockIntent intent = new AsBlockIntent();
		intent.setAsn(ASN);
		intent.setDuration("24h");
		intent.setReasonTag(AsnBlockService.reasonTagForAsn(ASN));
		intent.setStatus(status);
		return sql.insert(intent);
	}

	private List<String> statuses() {
		return sql.findAll(AsBlockIntent.class).stream().map(AsBlockIntent::getStatus).toList();
	}

	private void assertDuplicateRejected(String existingStatus) {
		intent(existingStatus);

		for (String asn : List.of(ASN, "AS" + ASN)) {
			JsonResult result = controller.addIntent(asn, "24h", "");

			assertFalse(result.isSuccess(), asn);
			assertEquals(m.get("asnStr.duplicate"), result.getMsg(), asn);
		}
		assertEquals(List.of(existingStatus), statuses());
	}

	/** candidate 加上從沒開始推送的 pending（lastPushAt 為 null） */
	private void assertRevokedWithoutLapi() {
		String id = intent(AsBlockIntent.STATUS_CANDIDATE);
		intent(AsBlockIntent.STATUS_PENDING);
		assertEquals(List.of(AsBlockIntent.STATUS_CANDIDATE, AsBlockIntent.STATUS_PENDING), statuses());
		for (AsBlockIntent intent : sql.findAll(AsBlockIntent.class)) {
			assertNull(intent.getLastPushAt(), intent.getStatus());
		}

		JsonResult result = controller.revokeIntent(id, null);

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(0, result.getObj());
		assertEquals(List.of(AsBlockIntent.STATUS_REVOKED, AsBlockIntent.STATUS_REVOKED), statuses());
		assertEquals(0, crowdSec.deletes);
	}

	/** 點的是沒推送過的那一筆，但同 ASN 有推送過的 → 照舊呼叫 LAPI */
	private void assertRevokedThroughLapi(String pushedStatus) {
		String id = intent(AsBlockIntent.STATUS_PENDING);
		intent(pushedStatus);

		JsonResult result = controller.revokeIntent(id, null);

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(7, result.getObj());
		assertEquals(List.of(AsBlockIntent.STATUS_REVOKED, AsBlockIntent.STATUS_REVOKED), statuses());
		assertEquals(1, crowdSec.deletes);
	}

	@Test
	void duplicatePendingIntentRejected() {
		assertDuplicateRejected(AsBlockIntent.STATUS_PENDING);
	}

	@Test
	void duplicateCandidateIntentRejected() {
		assertDuplicateRejected(AsBlockIntent.STATUS_CANDIDATE);
	}

	@Test
	void revokedIntentAllowsReAdd() {
		intent(AsBlockIntent.STATUS_REVOKED);

		JsonResult result = controller.addIntent(ASN, "24h", "");

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(List.of(AsBlockIntent.STATUS_REVOKED, AsBlockIntent.STATUS_PENDING), statuses());
	}

	@Test
	void revokeNeverPushedSkipsLapi() {
		assertRevokedWithoutLapi();
	}

	@Test
	void revokeNeverPushedWithoutCrowdSec() {
		crowdSec.configured = false;
		assertRevokedWithoutLapi();
	}

	@Test
	void revokeActiveCallsLapi() {
		assertRevokedThroughLapi(AsBlockIntent.STATUS_ACTIVE);
	}

	@Test
	void revokeFailedCallsLapi() {
		assertRevokedThroughLapi(AsBlockIntent.STATUS_FAILED);
	}

	/** 已開始推送（進行中或中途中止）的 pending：LAPI 上可能已有封鎖，照舊呼叫 */
	@Test
	void revokeStartedPendingCallsLapi() {
		String id = intent(AsBlockIntent.STATUS_PENDING);
		sql.findById(id, AsBlockIntent.class).setLastPushAt(1000L);

		JsonResult result = controller.revokeIntent(id, null);

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(List.of(AsBlockIntent.STATUS_REVOKED), statuses());
		assertEquals(1, crowdSec.deletes);
	}
}
