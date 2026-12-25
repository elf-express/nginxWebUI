package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;

import com.cym.controller.adminPage.CertController;
import com.cym.model.Cert;
import com.cym.model.CertCode;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-726 B3：API 取得 DNS 記錄失敗時，外層回失敗並帶後台的訊息；成功時回應不變。不連外網。 */
class CertApiControllerTxtValueTest {
	private InMemorySqlHelper sql;
	private SettingService settings;
	private MessageUtils m;
	private CertApiController controller;

	@BeforeEach
	void setUp() throws IOException {
		sql = new PartialUpdateSqlHelper();
		settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);

		CertController certs = new CertController();
		ReflectUtil.setFieldValue(certs, "sqlHelper", sql);
		ReflectUtil.setFieldValue(certs, "m", m);
		ReflectUtil.setFieldValue(certs, "settingService", settings);
		// 註冊網址指到本機一個沒有服務在聽的埠：註冊一定連線失敗，不會連到真的 ACME-DNS。
		ReflectUtil.setFieldValue(certs, "acmeDnsAuth", "http://127.0.0.1:" + closedPort());

		controller = new CertApiController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "certController", certs);
	}

	private static int closedPort() throws IOException {
		try (ServerSocket socket = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
			return socket.getLocalPort();
		}
	}

	private String storedCert(String domain) {
		Cert cert = new Cert();
		cert.setType(0);
		cert.setDomain(domain);
		return sql.insertOrUpdate(cert);
	}

	@Test
	void missingCertReturnsFailure() {
		JsonResult result = controller.getTxtValue("no-such-cert");

		assertFalse(result.isSuccess());
		assertEquals(m.get("commonStr.errorInfo"), result.getMsg());
		assertNull(result.getObj());
		assertNull(settings.get("fulldomain"));
	}

	@Test
	void registrationFailureReturnsFailure() {
		String id = storedCert("b3-reg.example.com");
		assertNull(settings.get("fulldomain"));

		JsonResult result = controller.getTxtValue(id);

		assertFalse(result.isSuccess());
		assertEquals(m.get("certStr.error7"), result.getMsg());
		assertNull(settings.get("fulldomain"));
	}

	@Test
	@SuppressWarnings("unchecked")
	void successKeepsWrappedResult() {
		String id = storedCert("a.example.com");
		settings.set("fulldomain", "f.auth");

		JsonResult result = controller.getTxtValue(id);

		assertTrue(result.isSuccess());
		JsonResult inner = assertInstanceOf(JsonResult.class, result.getObj());
		assertTrue(inner.isSuccess());
		List<CertCode> codes = assertInstanceOf(List.class, inner.getObj());
		assertEquals(1, codes.size());
		CertCode code = codes.get(0);
		assertEquals("CNAME", code.getType());
		assertEquals("_acme-challenge.a.example.com", code.getDomain());
		assertEquals("f.auth", code.getValue());
	}

	@ParameterizedTest
	@NullAndEmptySource
	void blankCertIdReturnsFailure(String certId) {
		JsonResult result = controller.getTxtValue(certId);

		assertFalse(result.isSuccess());
		assertEquals(m.get("commonStr.errorInfo"), result.getMsg());
		assertNull(settings.get("fulldomain"));
	}
}
