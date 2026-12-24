package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.DenyAllow;
import com.cym.service.DenyAllowServiceFetchTest.FakeSource;
import com.cym.service.DenyAllowServiceFetchTest.LocalOnlyDenyAllowService;
import com.cym.service.DenyAllowServiceFetchTest.RecordingDenyAllowService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/**
 * E-616（D-DA05、D-DA06、D-DA10、D-DA11）：denyAllow/addOver 先擋 type 與來源 URL，
 * 抓回的 IP 也檢查黑白衝突；del、detail 找不到時回錯誤而不是 500。
 */
class DenyAllowControllerAddOverTest {
	private InMemorySqlHelper sql;
	private MessageUtils m;
	private RecordingDenyAllowService service;
	private DenyAllowController controller;
	private FakeSource source;

	@BeforeEach
	void setUp() throws IOException {
		sql = new InMemorySqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		service = new RecordingDenyAllowService(sql);
		controller = new DenyAllowController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "denyAllowService", service);
		ReflectUtil.setFieldValue(controller, "settingService", settingService);
		source = new FakeSource();
	}

	@AfterEach
	void tearDown() {
		source.close();
	}

	private DenyAllow form(String name, String type, String ip, String sourceUrl) {
		DenyAllow da = new DenyAllow();
		da.setName(name);
		da.setType(type);
		da.setIp(ip);
		da.setSourceUrl(sourceUrl);
		return da;
	}

	/** 沒帶 type 與明傳空字串 */
	private static final String[] BLANK_TYPES = { null, "" };

	/** 某一刻的資料值：InMemorySqlHelper 存的是物件參照，要先記下值才比得出有沒有變 */
	private record Row(String name, String type, String ip, String sourceUrl, Long lastFetchAt) {
	}

	private Row row(String id) {
		DenyAllow da = sql.findById(id, DenyAllow.class);
		return new Row(da.getName(), da.getType(), da.getIp(), da.getSourceUrl(), da.getLastFetchAt());
	}

	private DenyAllow rowNamed(String name) {
		List<DenyAllow> found = rows().stream().filter(r -> name.equals(r.getName())).toList();
		assertEquals(1, found.size(), name);
		return found.get(0);
	}

	private String stored(String name, String type, String ip) {
		return sql.insertOrUpdate(form(name, type, ip, null));
	}

	/** 編輯表單：另外的物件，不是資料庫裡那一個 */
	private DenyAllow edit(String id, String name, String type, String ip, String sourceUrl) {
		DenyAllow da = form(name, type, ip, sourceUrl);
		da.setId(id);
		return da;
	}

	private void assertFailed(JsonResult result, String msg) {
		assertFalse(result.isSuccess());
		assertEquals(msg, result.getMsg());
	}

	private List<DenyAllow> rows() {
		return sql.findAll(DenyAllow.class);
	}

	private List<DenyAllow> rowsOfType(String type) {
		return rows().stream().filter(r -> type.equals(r.getType())).toList();
	}

	private String conflictMsg(String ips) {
		return m.get("denyAllowStr.typeConflict").replace("{ips}", ips);
	}

	@Test
	void metadataUrlBlockedBeforeFetch() {
		JsonResult result = controller.addOver(form("e616-meta", "deny", "1.1.1.1", "http://169.254.169.254/latest/meta-data/"));
		assertFalse(result.isSuccess());
		assertEquals(m.get("denyAllowStr.sourceUrlBlocked"), result.getMsg());
		assertTrue(service.requested.isEmpty());
		assertEquals(0, rows().size());
	}

	@Test
	void fileSchemeBlocked() {
		JsonResult result = controller.addOver(form("e616-file", "deny", "1.1.1.1", "file:///etc/passwd"));
		assertFalse(result.isSuccess());
		assertEquals(m.get("denyAllowStr.sourceUrlBlocked"), result.getMsg());
		assertTrue(service.requested.isEmpty());
		assertEquals(0, rows().size());
	}

	/** E-618：格式不合法、主機無法解析的來源 URL 也在存檔時擋下，不抓取、不寫入 */
	@Test
	void malformedOrUnresolvableUrlBlocked() {
		// 只在這則換成不連外的替身：就算漏擋，也只記下網址、不真的連線
		LocalOnlyDenyAllowService localOnly = new LocalOnlyDenyAllowService(sql, source);
		ReflectUtil.setFieldValue(controller, "denyAllowService", localOnly);
		for (String url : List.of("http://", "not a url", "http://e553-no-such-host.invalid/list")) {
			JsonResult result = controller.addOver(form("e618-bad-url", "deny", "1.1.1.1", url));
			assertFalse(result.isSuccess(), url);
			assertEquals(m.get("denyAllowStr.sourceUrlBlocked"), result.getMsg(), url);
			assertTrue(localOnly.requested.isEmpty(), url);
			assertEquals(0, rows().size(), url);
		}
	}

	@Test
	void redirectToBlockedHopSavesFormIps() {
		source.redirect("/r", "http://169.254.169.254/");
		JsonResult result = controller.addOver(form("e616-redirect", "deny", "1.1.1.1", source.url("/r")));
		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(List.of(source.url("/r")), service.requested);
		assertEquals(1, rows().size());
		DenyAllow saved = rows().get(0);
		assertEquals("1.1.1.1", saved.getIp());
		assertNull(saved.getLastFetchAt());
	}

	@Test
	void fetchedIpConflictNotSaved() {
		sql.insertOrUpdate(form("e616-white", "allow", "10.0.0.1", null));
		source.body("/list", "10.0.0.1\n");

		JsonResult result = controller.addOver(form("e616-black", "deny", "1.1.1.1", source.url("/list")));
		assertFalse(result.isSuccess());
		assertEquals(conflictMsg("10.0.0.1"), result.getMsg());
		assertEquals(List.of(source.url("/list")), service.requested);
		assertEquals(0, rowsOfType("deny").size());
	}

	@Test
	void formIpConflictStillRejected() {
		sql.insertOrUpdate(form("e616-white", "allow", "10.0.0.1", null));
		source.body("/list", "2.2.2.2\n");

		JsonResult result = controller.addOver(form("e616-black", "deny", "10.0.0.1", source.url("/list")));
		assertFalse(result.isSuccess());
		assertEquals(conflictMsg("10.0.0.1"), result.getMsg());
		assertTrue(service.requested.isEmpty());
		assertEquals(0, rowsOfType("deny").size());
	}

	@Test
	void typeOtherThanDenyAllowRejected() {
		JsonResult result = controller.addOver(form("e616-foo", "foo", "1.1.1.1", null));
		assertFalse(result.isSuccess());
		assertEquals(m.get("commonStr.errorInfo"), result.getMsg());
		assertEquals(0, rows().size());
	}

	/** 沒帶 type（舊獨立頁）與明傳空字串都存成 deny；有帶 deny／allow 照用 */
	@Test
	void blankTypeOnAddSavedAsDeny() {
		for (String type : BLANK_TYPES) {
			// 新增時舊獨立頁送的 id 是空字串
			for (String id : new String[] { null, "" }) {
				rows().forEach(r -> sql.deleteById(r.getId(), DenyAllow.class));
				String name = "e616-blank-" + type + "-" + id;
				JsonResult result = controller.addOver(edit(id, name, type, "1.1.1.1\n1.1.1.1", null));
				assertTrue(result.isSuccess(), name + " " + result.getMsg());
				assertEquals(1, rows().size(), name);
				DenyAllow saved = rowNamed(name);
				assertEquals("deny", saved.getType(), name);
				assertEquals("1.1.1.1", saved.getIp(), name);
			}
		}

		for (String type : List.of("deny", "allow")) {
			JsonResult ok = controller.addOver(form("e616-" + type, type, "2.2.2." + type.length(), null));
			assertTrue(ok.isSuccess(), type + " " + ok.getMsg());
			assertEquals(type, rowNamed("e616-" + type).getType());
		}
		assertEquals(3, rows().size());
	}

	/** 空白字元不是空值，照舊當成不合法的類型；編輯時原資料也不變 */
	@Test
	void whitespaceTypeRejected() {
		String id = stored("e616-white", "allow", "10.0.0.1");
		Row before = row(id);
		for (String type : List.of(" ", "\t", "DENY")) {
			assertFailed(controller.addOver(form("e616-space", type, "1.1.1.1", null)), m.get("commonStr.errorInfo"));
			assertFailed(controller.addOver(edit(id, "e616-space", type, "1.1.1.1", null)), m.get("commonStr.errorInfo"));
		}
		assertEquals(1, rows().size());
		assertEquals(before, row(id));
	}

	@Test
	void blankTypeOnEditKeepsStoredType() {
		for (String stored : List.of("allow", "deny")) {
			for (String type : BLANK_TYPES) {
				String id = stored("e616-old", stored, "10.0.0.1");
				JsonResult result = controller.addOver(edit(id, "e616-new", type, "10.0.0.2", null));
				assertTrue(result.isSuccess(), stored + " " + type + " " + result.getMsg());
				assertEquals(new Row("e616-new", stored, "10.0.0.2", null, null), row(id));
				sql.deleteById(id, DenyAllow.class);
			}
		}
	}

	/** 有帶類型就照用，編輯時也能改類型 */
	@Test
	void explicitTypeOnEditIsUsed() {
		String id = stored("e616-old", "allow", "10.0.0.1");
		JsonResult result = controller.addOver(edit(id, "e616-old", "deny", "10.0.0.1", null));
		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals("deny", row(id).type());
	}

	@Test
	void blankTypeOnEditUnknownIdIsDeny() {
		stored("e616-white", "allow", "10.0.0.1");
		for (String type : BLANK_TYPES) {
			String name = "e616-gone-" + type;
			assertFailed(controller.addOver(edit("e616-none", name, type, "10.0.0.1", null)), conflictMsg("10.0.0.1"));
			JsonResult result = controller.addOver(edit("e616-none", name, type, "1.1.1.1", null));
			assertTrue(result.isSuccess(), name + " " + result.getMsg());
			assertEquals("deny", rowNamed(name).getType(), name);
		}
	}

	/** 舊版可能存出空字串等不合法的類型：編輯時沒帶 type 就改回 deny，也照 deny 檢查衝突 */
	@Test
	void blankTypeOnEditRepairsInvalidStoredType() {
		stored("e616-white", "allow", "10.0.0.1");
		for (String bad : new String[] { "", "foo", null }) {
			for (String type : BLANK_TYPES) {
				String id = stored("e616-bad", bad, "1.1.1.1");
				Row before = row(id);
				assertFailed(controller.addOver(edit(id, "e616-fixed", type, "10.0.0.1", null)), conflictMsg("10.0.0.1"));
				assertEquals(before, row(id));

				JsonResult result = controller.addOver(edit(id, "e616-fixed", type, "1.1.1.2", null));
				assertTrue(result.isSuccess(), bad + " " + type + " " + result.getMsg());
				assertEquals(new Row("e616-fixed", "deny", "1.1.1.2", null, null), row(id));
				sql.deleteById(id, DenyAllow.class);
			}
		}
	}

	@Test
	void blankTypeFormIpConflictNotSaved() {
		stored("e616-white", "allow", "10.0.0.1");
		source.body("/list", "2.2.2.2\n");
		for (String type : BLANK_TYPES) {
			assertFailed(controller.addOver(form("e616-black", type, "1.1.1.1\n10.0.0.1", null)), conflictMsg("10.0.0.1"));
			assertFailed(controller.addOver(form("e616-black", type, "10.0.0.1", source.url("/list"))), conflictMsg("10.0.0.1"));
		}
		// 表單 IP 就衝突：還沒抓取
		assertTrue(service.requested.isEmpty());
		assertEquals(1, rows().size());
	}

	/** 舊獨立頁只填來源 URL：抓回的 IP 已在白名單，要擋下來 */
	@Test
	void blankTypeFetchedIpConflictNotSaved() {
		stored("e616-white", "allow", "10.0.0.1");
		source.body("/list", "10.0.0.1\n");
		for (String type : BLANK_TYPES) {
			service.requested.clear();
			assertFailed(controller.addOver(form("e616-black", type, "", source.url("/list"))), conflictMsg("10.0.0.1"));
			assertEquals(List.of(source.url("/list")), service.requested);
		}
		assertEquals(1, rows().size());
	}

	/** 編輯白名單沒帶 type：對照的是黑名單，與自己或其他白名單相同不算衝突 */
	@Test
	void blankTypeOnEditAllowChecksAgainstDeny() {
		stored("e616-black", "deny", "1.1.1.1");
		stored("e616-white2", "allow", "10.0.0.2");
		String id = stored("e616-white", "allow", "10.0.0.1");
		Row before = row(id);
		source.body("/black", "1.1.1.1\n").body("/white", "10.0.0.1\n10.0.0.2\n");
		for (String type : BLANK_TYPES) {
			assertFailed(controller.addOver(edit(id, "e616-new", type, "1.1.1.1", null)), conflictMsg("1.1.1.1"));
			assertEquals(before, row(id));
			assertFailed(controller.addOver(edit(id, "e616-new", type, "10.0.0.9", source.url("/black"))), conflictMsg("1.1.1.1"));
			assertEquals(before, row(id));
		}

		for (String type : BLANK_TYPES) {
			JsonResult formOk = controller.addOver(edit(id, "e616-form", type, "10.0.0.1\n10.0.0.2", null));
			assertTrue(formOk.isSuccess(), type + " " + formOk.getMsg());
			assertEquals(new Row("e616-form", "allow", "10.0.0.1\n10.0.0.2", null, null), row(id));

			JsonResult fetchOk = controller.addOver(edit(id, "e616-fetch", type, "", source.url("/white")));
			assertTrue(fetchOk.isSuccess(), type + " " + fetchOk.getMsg());
			assertEquals("allow", row(id).type());
			assertEquals("10.0.0.1\n10.0.0.2", row(id).ip());
			assertNotNull(row(id).lastFetchAt());
		}
		assertEquals(3, rows().size());
	}

	@Test
	void delWithoutIdReturnsError() {
		sql.insertOrUpdate(form("e616-keep", "deny", "1.1.1.1", null));
		for (String id : new String[] { null, "" }) {
			JsonResult result = assertDoesNotThrow(() -> controller.del(id));
			assertFalse(result.isSuccess(), String.valueOf(id));
			assertEquals(m.get("commonStr.errorInfo"), result.getMsg());
		}
		assertEquals(1, rows().size());
	}

	@Test
	void detailUnknownIdReturnsError() {
		DenyAllow kept = form("e616-keep", "deny", "1.1.1.1", null);
		sql.insertOrUpdate(kept);
		for (String id : new String[] { "e616-none", null, "" }) {
			JsonResult result = controller.detail(id);
			assertFalse(result.isSuccess(), String.valueOf(id));
			assertEquals(m.get("commonStr.errorInfo"), result.getMsg());
		}
		JsonResult found = controller.detail(kept.getId());
		assertTrue(found.isSuccess());
		assertEquals(kept, found.getObj());
	}
}
