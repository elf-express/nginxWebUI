package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.controller.adminPage.CertController;
import com.cym.model.Cert;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-651：CertApiController 的拒絕分支。 */
class CertApiControllerRejectTest {
	private InMemorySqlHelper sql;
	private MessageUtils m;
	private CertApiController controller;
	private String certId;

	@BeforeEach
	void setUp() {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		CertController certs = new CertController();
		ReflectUtil.setFieldValue(certs, "sqlHelper", sql);
		ReflectUtil.setFieldValue(certs, "m", m);
		controller = new CertApiController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "certController", certs);

		Cert cert = new Cert();
		cert.setDomain("example.com");
		cert.setType(0);
		cert.setAutoRenew(0);
		certId = sql.insertOrUpdate(cert);
	}

	@Test
	void autoRenewWithoutIdIsRejected() {
		assertAutoRenewRejected(controller.setAutoRenew(null, 1));
	}

	@Test
	void autoRenewWithoutValueIsRejected() {
		assertAutoRenewRejected(controller.setAutoRenew(certId, null));
	}

	@Test
	void applyWithUnknownTypeIsRejected() {
		JsonResult<?> result = controller.apply(certId, "bogus");

		// 非 Linux 主機會先回另一個錯誤，所以只確認失敗，而且不是成功用的提示
		assertFalse(result.isSuccess());
		assertNotEquals(m.get("certStr.dnsDescr"), result.getMsg());
		assertNull(sql.findById(certId, Cert.class).getMakeTime());
	}

	private void assertAutoRenewRejected(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("commonStr.error"), result.getMsg());
		assertEquals(1L, sql.findAllCount(Cert.class));
		assertEquals(0, sql.findById(certId, Cert.class).getAutoRenew());
	}
}
