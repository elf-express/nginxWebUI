package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.config.HomeConfig;
import com.cym.model.Cert;
import com.cym.model.CertCode;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-617：取得 DNS 記錄的 id 檢查與 ACME-DNS 網址（D-CE21）。註冊一律攔下，不連外。 */
class CertControllerTxtValueTest {
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final SettingService settings = new SettingService();
	private final MessageUtils messages = TestMessages.load();
	private final List<String> registered = new ArrayList<>();
	private final CertController controller = new CertController() {
		@Override
		String postAcmeDnsRegister(String url) {
			registered.add(url);
			return "{\"username\":\"u\",\"password\":\"p\",\"fulldomain\":\"f.auth\",\"subdomain\":\"s\"}";
		}
	};

	@BeforeEach
	void setUp() {
		HomeConfig config = new HomeConfig();
		config.home = "/home fixture/";
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(messages, "settingService", settings);
		controller.settingService = settings;
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "homeConfig", config);
		ReflectUtil.setFieldValue(controller, "m", messages);
	}

	private Cert stored(String domain) {
		Cert cert = new Cert();
		cert.setType(2);
		cert.setDomain(domain);
		sql.insert(cert);
		return cert;
	}

	@Test
	void missingIdDoesNotRegister() {
		JsonResult result = null;
		RuntimeException thrown = null;
		try {
			result = controller.getTxtValue("missing");
		} catch (RuntimeException e) {
			thrown = e;
		}
		assertEquals(List.of(), registered);
		assertNull(settings.get("fulldomain"));
		assertNull(thrown);
		assertFalse(result.isSuccess());
		assertEquals(messages.get("commonStr.errorInfo"), result.getMsg());
	}

	@Test
	void registersOverHttp() {
		Cert cert = stored("a.com");
		assertTrue(controller.getTxtValue(cert.getId()).isSuccess());
		assertEquals(List.of("http://auth.nginxwebui.cn/register"), registered);
		assertEquals("u", settings.get("username"));
		assertEquals("p", settings.get("password"));
		assertEquals("f.auth", settings.get("fulldomain"));
		assertEquals("s", settings.get("subdomain"));
		// 已註冊過就不再註冊
		assertTrue(controller.getTxtValue(cert.getId()).isSuccess());
		assertEquals(1, registered.size());
	}

	@Test
	@SuppressWarnings("unchecked")
	void returnsCnameRecord() {
		JsonResult result = controller.getTxtValue(stored("*.a.com").getId());
		assertTrue(result.isSuccess());
		List<CertCode> codes = (List<CertCode>) result.getObj();
		assertEquals(1, codes.size());
		assertEquals("_acme-challenge.a.com", codes.get(0).getDomain());
		assertEquals("CNAME", codes.get(0).getType());
		assertEquals("f.auth", codes.get(0).getValue());
	}

	@Test
	void acmeDnsBaseUrlIsHttp() {
		assertTrue(List.of(controller.getEnv(stored("a.com"))).contains("ACMEDNS_BASE_URL=http://auth.nginxwebui.cn"));
	}
}
