package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.DenyAllow;
import com.cym.service.DenyAllowServiceFetchTest.FakeSource;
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

	@Test
	void blankTypePassesValidation() {
		JsonResult result = controller.addOver(form("e616-blank", null, "1.1.1.1\n1.1.1.1", null));
		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(1, rows().size());
		assertEquals("1.1.1.1", rows().get(0).getIp());

		for (String type : List.of("deny", "allow")) {
			JsonResult ok = controller.addOver(form("e616-" + type, type, "2.2.2." + type.length(), null));
			assertTrue(ok.isSuccess(), type + " " + ok.getMsg());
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
