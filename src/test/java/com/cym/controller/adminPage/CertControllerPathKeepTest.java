package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.controller.api.CertApiController;
import com.cym.ext.CertView;
import com.cym.model.Cert;
import com.cym.service.CertService;
import com.cym.service.SettingService;
import com.cym.service.UploadTicketService;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.PemFixtures;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/**
 * E-727（B7）：編輯既有憑證、存檔後類型不是 1 時，空白的 pem、key 保留舊值；
 * 對應 E-664「存檔時空白的憑證路徑保留舊值」表第 1–11 列。
 */
class CertControllerPathKeepTest {
	private static final String OLD_PEM = "/h/old.cer";
	private static final String OLD_KEY = "/h/old.key";
	private static final String NEW_PEM = "/h/new.cer";
	private static final String NEW_KEY = "/h/new.key";

	@TempDir
	Path tmp;

	private PartialUpdateSqlHelper sql;
	private CertController controller;
	private CertApiController api;
	private MessageUtils messages;
	private Path home;

	@BeforeEach
	void setUp() throws Exception {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		messages = TestMessages.load();
		ReflectUtil.setFieldValue(messages, "settingService", settings);

		home = Files.createDirectory(tmp.resolve("home"));
		HomeConfig config = new HomeConfig();
		config.home = home + "/";

		CertService certService = new CertService();
		ReflectUtil.setFieldValue(certService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(certService, "homeConfig", config);

		UploadTicketService tickets = new UploadTicketService();
		ReflectUtil.setFieldValue(tickets, "tmpRoot", Files.createDirectory(tmp.resolve("up")).toFile());

		controller = new CertController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "homeConfig", config);
		controller.settingService = settings;
		controller.certService = certService;
		controller.uploadTicketService = tickets;

		api = new CertApiController();
		ReflectUtil.setFieldValue(api, "sqlHelper", sql);
		ReflectUtil.setFieldValue(api, "m", messages);
		ReflectUtil.setFieldValue(api, "certController", controller);
	}

	/** 一筆 type=0、舊值 /h/old.cer、/h/old.key 的憑證。 */
	private Cert storedAcme(int n) {
		Cert cert = new Cert();
		cert.setDomain("b7-" + n + ".example.com");
		cert.setType(0);
		cert.setDnsType("ali");
		cert.setPem(OLD_PEM);
		cert.setKey(OLD_KEY);
		sql.insertOrUpdate(cert);
		return cert;
	}

	/** 一筆手動憑證（type=1），兩欄指向 <home>/cert/<網域>/ 底下有效的檔。 */
	private Cert storedManual(int n) throws IOException {
		String domain = "b7-" + n + ".example.com";
		Path dir = Files.createDirectories(home.resolve("cert").resolve(domain));
		Cert cert = new Cert();
		cert.setDomain(domain);
		cert.setType(1);
		cert.setPem(PemFixtures.writeCert(dir.resolve("b7.pem")).toString());
		cert.setKey(PemFixtures.writeKey(dir.resolve("b7.key")).toString());
		sql.insertOrUpdate(cert);
		return cert;
	}

	/** 帶同一個 id、domain 的編輯表單；type 為 null 表示不帶。 */
	private static Cert edit(Cert stored, Integer type, String pem, String key) {
		Cert cert = new Cert();
		cert.setId(stored.getId());
		cert.setDomain(stored.getDomain());
		cert.setType(type);
		cert.setPem(pem);
		cert.setKey(key);
		return cert;
	}

	private JsonResult save(Cert form) {
		return controller.addOver(form, null, null, null, null);
	}

	private CertView detail(String id) {
		JsonResult result = controller.detail(id);
		assertTrue(result.isSuccess());
		CertView view = (CertView) result.getObj();
		assertNotNull(view, "detail 應查得到 " + id);
		return view;
	}

	private void assertPaths(String id, Integer type, String pem, String key) {
		CertView view = detail(id);
		assertEquals(type, view.getType(), "type");
		assertEquals(pem, view.getPem(), "pem");
		assertEquals(key, view.getKey(), "key");
	}

	private void assertIncomplete(JsonResult result) {
		assertFalse(result.isSuccess());
		assertEquals(messages.get("commonStr.IncompleteEntry"), result.getMsg());
	}

	// 第 1 列（分辨）
	@Test
	void blankKeyKeepsStoredKeyWhilePemUpdates() {
		Cert stored = storedAcme(1);
		assertTrue(save(edit(stored, 0, NEW_PEM, "")).isSuccess());
		assertPaths(stored.getId(), 0, NEW_PEM, OLD_KEY);
	}

	// 第 2 列（分辨）
	@Test
	void blankPemKeepsStoredPemWhileKeyUpdates() {
		Cert stored = storedAcme(2);
		assertTrue(save(edit(stored, 0, "", NEW_KEY)).isSuccess());
		assertPaths(stored.getId(), 0, OLD_PEM, NEW_KEY);
	}

	// 第 3 列（分辨）
	@Test
	void blankPemAndKeyKeepStoredPaths() {
		Cert stored = storedAcme(3);
		assertTrue(save(edit(stored, 0, "", "")).isSuccess());
		assertPaths(stored.getId(), 0, OLD_PEM, OLD_KEY);
	}

	// 第 4 列（分辨）：兩欄各兩個半形空白
	@Test
	void whitespacePemAndKeyKeepStoredPaths() {
		Cert stored = storedAcme(4);
		assertTrue(save(edit(stored, 0, "  ", "  ")).isSuccess());
		assertPaths(stored.getId(), 0, OLD_PEM, OLD_KEY);
	}

	// 第 5 列（回歸）：不帶兩欄
	@Test
	void omittedPemAndKeyKeepStoredPaths() {
		Cert stored = storedAcme(5);
		assertTrue(save(edit(stored, 0, null, null)).isSuccess());
		assertPaths(stored.getId(), 0, OLD_PEM, OLD_KEY);
	}

	// 第 6 列（分辨）：不帶 type（舊類型 0）
	@Test
	void blankPathsKeptWhenTypeOmittedAndStoredTypeIsZero() {
		Cert stored = storedAcme(6);
		assertTrue(save(edit(stored, null, "", "")).isSuccess());
		assertPaths(stored.getId(), 0, OLD_PEM, OLD_KEY);
	}

	// 第 7 列（回歸）：手動；不帶 type、兩欄 ""
	@Test
	void storedManualTypeStillRejectsBlankPaths() throws IOException {
		Cert stored = storedManual(7);
		String pem = stored.getPem();
		String key = stored.getKey();
		assertIncomplete(save(edit(stored, null, "", "")));
		assertPaths(stored.getId(), 1, pem, key);
	}

	// 第 8 列（回歸）：手動；type=1、兩欄 ""
	@Test
	void explicitManualTypeStillRejectsBlankPaths() throws IOException {
		Cert stored = storedManual(8);
		String pem = stored.getPem();
		String key = stored.getKey();
		assertIncomplete(save(edit(stored, 1, "", "")));
		assertPaths(stored.getId(), 1, pem, key);
	}

	// 第 9 列（分辨）：手動；經 /api/cert/addOver 改成 type=0、dnsType=ali、兩欄 ""
	@Test
	void apiTypeChangeFromManualKeepsStoredPaths() throws IOException {
		Cert stored = storedManual(9);
		String pem = stored.getPem();
		String key = stored.getKey();
		Cert form = edit(stored, 0, "", "");
		form.setDnsType("ali");
		assertTrue(api.addOver(form).isSuccess());
		assertPaths(stored.getId(), 0, pem, key);
	}

	// 第 10 列（回歸）
	@Test
	void nonBlankPathsOverwrite() {
		Cert stored = storedAcme(10);
		assertTrue(save(edit(stored, 0, NEW_PEM, NEW_KEY)).isSuccess());
		assertPaths(stored.getId(), 0, NEW_PEM, NEW_KEY);
	}

	// 第 11 列（回歸，新增）：不帶 id，兩欄 ""；其他憑證不變
	@Test
	void insertStoresBlankPathsAsSent() {
		Cert other = storedAcme(11);
		Cert form = new Cert();
		form.setDomain("b7-new.example.com");
		form.setType(0);
		form.setPem("");
		form.setKey("");
		JsonResult result = save(form);
		assertTrue(result.isSuccess());
		String id = ((CertView) result.getObj()).getId();
		assertNotNull(id);
		assertPaths(id, 0, "", "");
		assertPaths(other.getId(), 0, OLD_PEM, OLD_KEY);
	}
}
