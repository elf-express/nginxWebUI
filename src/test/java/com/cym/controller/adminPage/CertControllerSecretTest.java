package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;
import com.cym.config.HomeConfig;
import com.cym.ext.CertView;
import com.cym.model.Cert;
import com.cym.service.CertService;
import com.cym.service.SettingService;
import com.cym.service.UploadTicketService;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

class CertControllerSecretTest {
	private static final List<String> SECRETS = List.of(
			"aliKey", "aliSecret", "dpId", "dpKey", "tencentSecretId", "tencentSecretKey",
			"cfEmail", "cfKey", "cfToken", "gdKey", "gdSecret", "hwUsername", "hwPassword",
			"hwDomainName", "awsAccessKeyId", "awsSecretAccessKey", "ipv64Token");

	@TempDir
	Path tmp;

	private PartialUpdateSqlHelper sql;
	private CertController controller;
	private MessageUtils messages;
	private UploadTicketService tickets;
	private String home;

	@BeforeEach
	void setUp() throws Exception {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		messages = TestMessages.load();
		ReflectUtil.setFieldValue(messages, "settingService", settings);

		HomeConfig config = new HomeConfig();
		config.home = tmp.resolve("home").toString() + "/";
		home = config.home;

		CertService certService = new CertService();
		ReflectUtil.setFieldValue(certService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(certService, "homeConfig", config);

		Path up = Files.createDirectory(tmp.resolve("up"));
		tickets = new UploadTicketService();
		ReflectUtil.setFieldValue(tickets, "tmpRoot", up.toFile());

		controller = new CertController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "homeConfig", config);
		controller.settingService = settings;
		controller.certService = certService;
		controller.uploadTicketService = tickets;
	}

	@Test
	void detailReturnsViewOnly() {
		Cert cert = new Cert();
		cert.setDomain("e576-detail.example.com");
		cert.setCfAccountId("acc");
		for (String secret : SECRETS) {
			ReflectUtil.setFieldValue(cert, secret, "e576-secret-" + secret);
		}
		sql.insert(cert);

		JsonResult result = controller.detail(cert.getId());
		assertTrue(result.isSuccess());
		assertInstanceOf(CertView.class, result.getObj());
		assertFalse(JSONUtil.toJsonStr(result.getObj()).contains("e576-secret"));
		CertView view = (CertView) result.getObj();
		assertTrue(view.getAliSecretSet());
		assertEquals("acc", view.getCfAccountId());
	}

	@Test
	void addOverReturnsReloadedView() {
		Cert cert = new Cert();
		cert.setDomain("e576-gd.example.com");
		cert.setType(0);
		cert.setDnsType("gd");
		cert.setGdKey("e576-secret-gdKey");
		cert.setGdSecret("e576-secret-gdSecret");

		JsonResult result = controller.addOver(cert, null, null, null, null);
		assertTrue(result.isSuccess());
		assertInstanceOf(CertView.class, result.getObj());
		assertFalse(JSONUtil.toJsonStr(result.getObj()).contains("e576-secret"));
		CertView view = (CertView) result.getObj();
		assertTrue(view.getGdKeySet());
		assertTrue(view.getGdSecretSet());
		assertNotNull(view.getId());
	}

	@Test
	void addOverFallsBackToCallerObject() {
		controller.certService = new CertService() {
			@Override
			public boolean hasName(Cert cert) {
				return false;
			}

			@Override
			public void insertOrUpdate(Cert cert, String[] domain, String[] type, String[] value) {
				// 不寫入，讓 saveCert 走 call 端物件 fallback
			}
		};
		Cert cert = new Cert();
		cert.setDomain("e576-fallback.example.com");
		cert.setType(0);
		cert.setDnsType("gd");
		cert.setGdKey("e576-secret-gdKey");
		cert.setGdSecret("e576-secret-gdSecret");

		JsonResult result = controller.addOver(cert, null, null, null, null);
		assertTrue(result.isSuccess());
		assertInstanceOf(CertView.class, result.getObj());
		assertFalse(JSONUtil.toJsonStr(result.getObj()).contains("e576-secret"));
		CertView view = (CertView) result.getObj();
		assertTrue(view.getGdKeySet());
		assertTrue(view.getGdSecretSet());
	}

	private Cert insert(String domain, String dnsType, String... fieldValues) {
		Cert cert = new Cert();
		cert.setDomain(domain);
		cert.setType(0);
		cert.setDnsType(dnsType);
		for (int i = 0; i < fieldValues.length; i += 2) {
			ReflectUtil.setFieldValue(cert, fieldValues[i], fieldValues[i + 1]);
		}
		sql.insert(cert);
		return cert;
	}

	private Cert blankPatch(String id) {
		Cert patch = new Cert();
		if (id != null) patch.setId(id);
		for (String secret : SECRETS) ReflectUtil.setFieldValue(patch, secret, "");
		return patch;
	}

	private String ticket(String name) throws IOException {
		File file = tickets.allocate(name);
		Files.writeString(file.toPath(), name);
		String path = file.toString().replace('\\', '/');
		tickets.issue(path);
		return path;
	}

	@Test
	void blankSecretsKeepOldValues() {
		Cert stored = insert("e576-old.example.com", "ali", "aliKey", "k1", "aliSecret", "s1");
		JsonResult result = controller.addOver(blankPatch(stored.getId()), null, null, null, null);
		assertTrue(result.isSuccess());
		Cert reread = sql.findById(stored.getId(), Cert.class);
		assertEquals("k1", reread.getAliKey());
		assertEquals("s1", reread.getAliSecret());
	}

	@Test
	void nonBlankSecretOverwrites() {
		Cert stored = insert("e576-ow.example.com", "ali", "aliKey", "k1", "aliSecret", "s1");
		Cert patch = blankPatch(stored.getId());
		patch.setAliSecret("s2");
		assertTrue(controller.addOver(patch, null, null, null, null).isSuccess());
		Cert reread = sql.findById(stored.getId(), Cert.class);
		assertEquals("s2", reread.getAliSecret());
		assertEquals("k1", reread.getAliKey());
	}

	@Test
	void whitespaceSecretKeepsOldValue() {
		Cert stored = insert("e576-ws.example.com", "ali", "aliSecret", "s1");
		Cert patch = blankPatch(stored.getId());
		patch.setAliSecret("   ");
		assertTrue(controller.addOver(patch, null, null, null, null).isSuccess());
		assertEquals("s1", sql.findById(stored.getId(), Cert.class).getAliSecret());
	}

	@Test
	void nullSecretKeepsOldValue() {
		Cert stored = insert("e576-null.example.com", "ali", "aliKey", "k1", "aliSecret", "s1");
		Cert patch = new Cert();
		patch.setId(stored.getId());
		assertTrue(controller.addOver(patch, null, null, null, null).isSuccess());
		Cert reread = sql.findById(stored.getId(), Cert.class);
		assertEquals("k1", reread.getAliKey());
		assertEquals("s1", reread.getAliSecret());
	}

	@Test
	void apiAddOverKeepsOldValue() {
		Cert stored = insert("e576-api-old.example.com", "ali", "aliSecret", "s1");
		JsonResult result = controller.saveApiCert(blankPatch(stored.getId()));
		assertTrue(result.isSuccess());
		assertEquals("s1", sql.findById(stored.getId(), Cert.class).getAliSecret());
	}

	@Test
	void insertStoresCallerValues() {
		Cert fresh = new Cert();
		fresh.setDomain("e576-new.example.com");
		fresh.setType(0);
		fresh.setDnsType("ali");
		fresh.setAliKey("k2");
		fresh.setAliSecret("s2");
		JsonResult result = controller.addOver(fresh, null, null, null, null);
		assertTrue(result.isSuccess());
		String id = ((CertView) result.getObj()).getId();
		Cert reread = sql.findById(id, Cert.class);
		assertEquals("k2", reread.getAliKey());
		assertEquals("s2", reread.getAliSecret());
	}

	@Test
	void cloneCopiesBlankSecretsFromSource() {
		Cert source = insert("e576-src.example.com", "cf",
				"cfEmail", "e576-secret-cfEmail", "cfKey", "e576-secret-cfKey");
		Cert patch = blankPatch(null);
		patch.setDomain("b.example.com");
		patch.setType(0);
		patch.setDnsType("cf");
		JsonResult result = controller.addOver(patch, null, null, null, source.getId());
		assertTrue(result.isSuccess());
		assertFalse(JSONUtil.toJsonStr(result.getObj()).contains("e576-secret"));
		CertView view = (CertView) result.getObj();
		assertTrue(view.getCfEmailSet());
		assertTrue(view.getCfKeySet());
		Cert reread = sql.findById(view.getId(), Cert.class);
		assertEquals("e576-secret-cfEmail", reread.getCfEmail());
		assertEquals("e576-secret-cfKey", reread.getCfKey());
	}

	@Test
	void cloneUnknownSourceRejected() {
		long before = sql.findAllCount(Cert.class);
		Cert patch = new Cert();
		patch.setDomain("e576-clone.example.com");
		patch.setType(0);
		patch.setDnsType("ali");
		JsonResult result = controller.addOver(patch, null, null, null, "e576-nope");
		assertFalse(result.isSuccess());
		assertEquals(messages.get("certStr.cloneSourceInvalid"), result.getMsg());
		assertEquals(before, sql.findAllCount(Cert.class));
	}

	@Test
	void cloneIgnoresSourceOnEdit() {
		Cert a = insert("e576-a-edit.example.com", "cf", "cfKey", "oldKey");
		Cert b = insert("e576-b-edit.example.com", "cf", "cfKey", "otherKey");
		JsonResult result = controller.addOver(blankPatch(a.getId()), null, null, null, b.getId());
		assertTrue(result.isSuccess());
		assertEquals("oldKey", sql.findById(a.getId(), Cert.class).getCfKey());
	}

	@Test
	void blankCloneFromTreatedAsAbsent() {
		Cert patch = new Cert();
		patch.setDomain("c.example.com");
		patch.setType(0);
		patch.setDnsType("ali");
		patch.setAliKey("k3");
		patch.setAliSecret("s3");
		JsonResult result = controller.addOver(patch, null, null, null, "");
		assertTrue(result.isSuccess());
		String id = ((CertView) result.getObj()).getId();
		assertEquals("k3", sql.findById(id, Cert.class).getAliKey());
		assertEquals("s3", sql.findById(id, Cert.class).getAliSecret());
	}

	@Test
	void cloneUnknownSourceMovesNoUpload() throws IOException {
		String pem = ticket("clone.pem");
		Cert patch = new Cert();
		patch.setType(1);
		patch.setDomain("e576-clone-upload.example.com");
		patch.setPem(pem);
		JsonResult result = controller.addOver(patch, null, null, null, "e576-nope");
		assertFalse(result.isSuccess());
		assertEquals(messages.get("certStr.cloneSourceInvalid"), result.getMsg());
		assertTrue(Files.exists(Path.of(pem)));
		assertTrue(tickets.isValid(pem));
		assertFalse(Files.exists(Path.of(home + "cert/e576-clone-upload.example.com")));
	}
}
