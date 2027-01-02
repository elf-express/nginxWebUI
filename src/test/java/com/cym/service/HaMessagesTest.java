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

/** E-957、E-1004、E-1010、E-1018：主備功能的 103 個字串三份語系檔都要有 */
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
			// 套用後自動同步（E-1010）
			"remoteStr.haSyncPendingApply", "remoteStr.haStandbyDown", "remoteStr.haFiles",
			"remoteStr.haStepAccounts", "remoteStr.haStepMail",
			// 只能在主機取消，備機用啟動參數解除（E-1018）
			"remoteStr.haPrimaryDisables", "remoteStr.haReleaseDone", "remoteStr.haReleaseFailed",
			"remoteStr.haRekeyExpired");
	private static final Pattern PLACEHOLDER = Pattern.compile("\\{\\d+}");

	@Test
	void copyTableKeys_inThreeFiles() {
		MessageUtils messages = TestMessages.load();
		Map<String, Properties> files = new LinkedHashMap<>();
		files.put("messages.properties", messages.getProperties());
		files.put("messages_zh_TW.properties", messages.getPropertiesTW());
		files.put("messages_en_US.properties", messages.getPropertiesEN());

		assertEquals(103, KEYS.size());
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

	/** E-1010：改成自動同步之後的說法，三個語系逐字照設計稿 */
	@Test
	void autoSyncTexts_matchTheDesign() {
		assertTexts("haSyncPendingApply", "有未套用的修改，套用後會自動同步", "Unapplied changes sync automatically after you apply",
				"有未应用的修改，应用后会自动同步");
		assertTexts("haSyncReason", "備節點已寫入資料，但未能確認套用成功：{0}。系統會自動重試。",
				"The standby node saved the data but the update is not confirmed: {0}. Retrying automatically.",
				"备节点已写入数据，但未能确认应用成功：{0}。系统会自动重试。");
		assertTexts("haStandbyDown", "備節點 {0} 連不到。網站仍由主節點服務，但現在沒有備援。備節點恢復後會自動重新同步。",
				"Cannot reach standby node {0}. The primary node still serves the site, but there is no failover protection now. "
						+ "Sync resumes automatically when the standby node is back.",
				"备节点 {0} 连不到。网站仍由主节点服务，但现在没有备援。备节点恢复后会自动重新同步。");
		assertTexts("haFiles", "備節點憑證檔與同步封包不一致", "Standby node certificate files do not match the synced package",
				"备节点证书文件与同步包不一致");
		assertTexts("haApplyPending", "備節點尚未確認「{0}」套用成功，系統會自動重試",
				"The standby node has not confirmed the update for {0}. The system will retry automatically",
				"备节点尚未确认“{0}”应用成功，系统将自动重试");
		assertTexts("haRestored", "全部項目已一致", "All categories are now in sync", "全部项目已一致");
		assertTexts("haRetryDiff", "憑證重試推送成功，其餘差異會自動同步",
				"Certificate delivery succeeded on retry. The remaining differences will sync automatically",
				"证书重试推送成功，其余差异会自动同步");
		assertTexts("haStepAccounts", "登入帳號", "Login accounts", "登录账号");
		assertTexts("haStepMail", "郵件設定", "Mail settings", "邮件设置");
	}

	private static void assertTexts(String key, String zhTw, String en, String zhCn) {
		MessageUtils messages = TestMessages.load();
		assertEquals(zhTw, messages.getPropertiesTW().getProperty("remoteStr." + key));
		assertEquals(en, messages.getPropertiesEN().getProperty("remoteStr." + key));
		assertEquals(zhCn, messages.getProperties().getProperty("remoteStr." + key));
	}

	private static List<String> placeholders(String value) {
		return PLACEHOLDER.matcher(value).results().map(r -> r.group()).sorted().toList();
	}
}
