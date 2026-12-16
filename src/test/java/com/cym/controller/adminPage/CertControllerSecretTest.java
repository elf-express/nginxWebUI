package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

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

	@BeforeEach
	void setUp() throws Exception {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		MessageUtils messages = TestMessages.load();
		ReflectUtil.setFieldValue(messages, "settingService", settings);

		HomeConfig config = new HomeConfig();
		config.home = tmp.resolve("home").toString() + "/";

		CertService certService = new CertService();
		ReflectUtil.setFieldValue(certService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(certService, "homeConfig", config);

		Path up = Files.createDirectory(tmp.resolve("up"));
		UploadTicketService tickets = new UploadTicketService();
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

		JsonResult result = controller.addOver(cert, null, null, null);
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

		JsonResult result = controller.addOver(cert, null, null, null);
		assertTrue(result.isSuccess());
		assertInstanceOf(CertView.class, result.getObj());
		assertFalse(JSONUtil.toJsonStr(result.getObj()).contains("e576-secret"));
		CertView view = (CertView) result.getObj();
		assertTrue(view.getGdKeySet());
		assertTrue(view.getGdSecretSet());
	}
}
