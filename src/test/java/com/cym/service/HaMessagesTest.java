package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;

import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;

/** E-957、E-1004、E-1005：主備功能的 154 個字串三份語系檔都要有 */
class HaMessagesTest {
	private static final List<String> KEYS = List.of(
			"remoteStr.haEnable", "remoteStr.haEnableFor", "remoteStr.haPrimary", "remoteStr.haStandby", "remoteStr.haVip",
			"remoteStr.haHint", "remoteStr.haPlaceholder", "remoteStr.haMail", "remoteStr.haCancel",
			"remoteStr.haChecking", "remoteStr.haPermission", "remoteStr.haExists", "remoteStr.haFormat",
			"remoteStr.haSamePrimary", "remoteStr.haSameStandby", "remoteStr.haDomain", "remoteStr.haUnreachable",
			"remoteStr.haVersion", "remoteStr.haMissing", "remoteStr.haStale", "remoteStr.haInterface",
			"remoteStr.haSubnet", "remoteStr.haUsed", "remoteStr.haSyncFirst", "remoteStr.haCleared", "remoteStr.haApply",
			"remoteStr.haRollback", "remoteStr.haFailed", "remoteStr.haEnabled", "remoteStr.haStatus",
			"remoteStr.haHolder", "remoteStr.haConfig", "remoteStr.haMatch", "remoteStr.haDifferent", "remoteStr.haSync",
			"remoteStr.haUnknown", "remoteStr.haLost", "remoteStr.haDual", "remoteStr.haLoading", "remoteStr.haLoadError",
			"remoteStr.haEmpty", "remoteStr.haBlocked", "remoteStr.haDisable", "remoteStr.haConfirm", "remoteStr.haImpact",
			"remoteStr.haLocalConfirm", "remoteStr.haLocalImpact", "remoteStr.haDisabling", "remoteStr.haPartial",
			"remoteStr.haDisableError", "remoteStr.haDisabled", "remoteStr.haLocalDone", "remoteStr.haRestored",
			"remoteStr.haPeerActive", "remoteStr.haSyncUnknown", "remoteStr.haPartialSync", "remoteStr.haUndetermined",
			"remoteStr.haPeerOffline", "remoteStr.haExpired", "remoteStr.haLocalError", "remoteStr.haDetached",
			"remoteStr.haDetachedConfirm", "remoteStr.haDetachedImpact", "remoteStr.haFormer", "remoteStr.haNotPaired",
			"remoteStr.haRole", "remoteStr.haHere", "remoteStr.haChanged", "remoteStr.haYes", "remoteStr.haNo",
			"remoteStr.haPreflight", "remoteStr.haSyncReason", "remoteStr.haCertPending", "remoteStr.haPrimaryOnly",
			"remoteStr.haCheck", "remoteStr.haApplyStep", "remoteStr.haReload", "remoteStr.haCheckUnknown",
			"remoteStr.haApplyUnknown", "remoteStr.haReloadUnknown", "remoteStr.haApplyPending", "remoteStr.haRetryDiff",
			"remoteStr.haFirstCert",
			// 兩台確認相同的三個 IP（E-1004）
			"remoteStr.haPrimaryIpInvalid", "remoteStr.haStandbyIpInvalid", "remoteStr.haPrimaryIpSeen", "remoteStr.haStandbyIpSeen",
			"remoteStr.haMismatchField", "remoteStr.haMismatchSummary", "remoteStr.haRequestCancelled", "remoteStr.haRequestExpired",
			"remoteStr.haConfirmPermission", "remoteStr.haCancelError", "remoteStr.haStandbyIpLocal",
			// 主備區與兩個視窗（E-1005）
			"remoteStr.haOffTitle", "remoteStr.haOffHelp", "remoteStr.haSetPrimary", "remoteStr.haPrimaryIp",
			"remoteStr.haStandbyIp", "remoteStr.haPrimaryIpHint", "remoteStr.haStandbyIpHint", "remoteStr.haPrimaryIpPeerHint",
			"remoteStr.haStandbyIpSelfHint", "remoteStr.haVipSameHint", "remoteStr.haSubmitWait", "remoteStr.haPending",
			"remoteStr.haPendingHint", "remoteStr.haPendingHintOne", "remoteStr.haCancelRequest", "remoteStr.haCancelling",
			"remoteStr.haCancelled", "remoteStr.haExpiredLocal", "remoteStr.haEnabling", "remoteStr.haEnablingTitle",
			"remoteStr.haEnableFailed", "remoteStr.haNoRestore", "remoteStr.haReasonReload", "remoteStr.haIncoming",
			"remoteStr.haIncomingHint", "remoteStr.haConfirmRequest", "remoteStr.haConfirmOk", "remoteStr.haOverwriteWarn",
			"remoteStr.haConfirming", "remoteStr.haConfirmed", "remoteStr.haConfirmedHint", "remoteStr.haVipLabel",
			"remoteStr.haVipAt", "remoteStr.haHeartbeat", "remoteStr.haHeartbeatOn", "remoteStr.haHeartbeatOff",
			"remoteStr.haHeartbeatCenterOn", "remoteStr.haHeartbeatCenterOff", "remoteStr.haSeconds", "remoteStr.haSecondsOne",
			"remoteStr.haSyncState", "remoteStr.haSyncDone", "remoteStr.haSyncSyncing", "remoteStr.haSyncPausedRow",
			"remoteStr.haSyncPaused", "remoteStr.haAutoSync", "remoteStr.haSyncRetrying", "remoteStr.haSyncPendingApply",
			"remoteStr.haSmtpPending", "remoteStr.haThisNode", "remoteStr.haHoldsVip", "remoteStr.haConn",
			"remoteStr.haUnreachableShort", "remoteStr.haKeepalived", "remoteStr.haLastUpdate", "remoteStr.haStandbyDown",
			"remoteStr.haNoProtection", "remoteStr.haKeep", "remoteStr.haCancellingPair", "remoteStr.haCancelledLocal");
	private static final Pattern PLACEHOLDER = Pattern.compile("\\{\\d+}");

	@Test
	void copyTableKeys_inThreeFiles() {
		MessageUtils messages = TestMessages.load();
		Map<String, Properties> files = new LinkedHashMap<>();
		files.put("messages.properties", messages.getProperties());
		files.put("messages_zh_TW.properties", messages.getPropertiesTW());
		files.put("messages_en_US.properties", messages.getPropertiesEN());

		assertEquals(154, KEYS.size());
		for (String key : KEYS) {
			files.forEach((file, dict) -> {
				String value = dict.getProperty(key);
				assertNotNull(value, file + " 缺 " + key);
				assertFalse(value.isBlank(), file + " 空值 " + key);
			});
			List<String> expected = placeholders(messages.getProperties().getProperty(key));
			files.forEach((file, dict) -> assertEquals(expected, placeholders(dict.getProperty(key)),
					file + " 的 {n} 與 messages.properties 不同 " + key));
		}
	}

	@Test
	void zhTwSyncHints_nameTheStandby() {
		MessageUtils messages = TestMessages.load();
		Properties zhTw = messages.getPropertiesTW();

		assertEquals("請用「{0}」把有差異的項目同步到備機節點（不確定就選全部）", zhTw.getProperty("remoteStr.haSync"));
		assertEquals("仍有項目不一致，請用「{0}」把有差異的項目同步到備機節點（不確定就選全部）",
				zhTw.getProperty("remoteStr.haPartialSync"));
		// 這兩句指被啟用的那台節點，不改
		for (String key : List.of("remoteStr.haSyncFirst", "remoteStr.haSyncUnknown")) {
			assertTrue(zhTw.getProperty(key).contains("這台節點"), key);
		}
		for (String key : List.of("remoteStr.haSync", "remoteStr.haPartialSync")) {
			assertTrue(messages.getProperties().getProperty(key).contains("备机节点"), key);
			assertTrue(messages.getPropertiesEN().getProperty(key).contains("the standby node"), key);
		}
	}

	private static List<String> placeholders(String value) {
		return PLACEHOLDER.matcher(value).results().map(r -> r.group()).sorted().toList();
	}
}
