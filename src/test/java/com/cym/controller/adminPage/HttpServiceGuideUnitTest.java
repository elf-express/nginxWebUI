package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Http;
import com.cym.service.HttpService;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;

/** E-673：http 精靈的 json 沒帶 unit 或 unit 為 null 時，值不可多出 "null"。 */
class HttpServiceGuideUnitTest {
	private PartialUpdateSqlHelper sql;
	private HttpController controller;

	@BeforeEach
	void setUp() {
		sql = new PartialUpdateSqlHelper();
		HttpService https = new HttpService();
		ReflectUtil.setFieldValue(https, "sqlHelper", sql);
		controller = new HttpController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", TestMessages.load());
		ReflectUtil.setFieldValue(controller, "httpService", https);
	}

	@Test
	void missingUnitKeepsValue() {
		guide("[{\"name\":\"t1\",\"value\":\"1\"}]");

		Http saved = onlyRow();
		assertEquals("t1", saved.getName());
		assertEquals("1", saved.getValue());
		assertNull(saved.getUnit());
	}

	@Test
	void explicitNullUnitKeepsValue() {
		guide("[{\"name\":\"t2\",\"value\":\"1\",\"unit\":null}]");

		Http saved = onlyRow();
		assertEquals("t2", saved.getName());
		assertEquals("1", saved.getValue());
		assertNull(saved.getUnit());
	}

	@Test
	void emptyUnitStillStoresValueAsIs() {
		guide("[{\"name\":\"t3\",\"value\":\"1\",\"unit\":\"\"}]");

		Http saved = onlyRow();
		assertEquals("t3", saved.getName());
		assertEquals("1", saved.getValue());
		assertEquals("", saved.getUnit());
	}

	@Test
	void unitStillConcatenated() {
		guide("[{\"name\":\"t4\",\"value\":\"1\",\"unit\":\"k\"}]");

		Http saved = onlyRow();
		assertEquals("t4", saved.getName());
		assertEquals("1k", saved.getValue());
		assertEquals("k", saved.getUnit());
	}

	@Test
	void existingRowWithoutUnitKeepsCleanValueAndOldUnit() {
		Http existing = new Http("n", "oldk", 77L, "g");
		existing.setUnit("k");
		existing.setEnable(false);
		String id = sql.insertOrUpdate(existing);

		guide("[{\"name\":\"n\",\"value\":\"new\"}]");

		Http saved = onlyRow();
		assertEquals(id, saved.getId());
		assertEquals("new", saved.getValue());
		assertEquals("k", saved.getUnit());
		assertEquals("g", saved.getGroupName());
		assertEquals(Boolean.FALSE, saved.getEnable());
	}

	private void guide(String json) {
		JsonResult result = controller.addGiudeOver(json, Boolean.FALSE, Boolean.FALSE, Boolean.FALSE);
		assertTrue(result.isSuccess());
	}

	private Http onlyRow() {
		assertEquals(1, sql.findAll(Http.class).size());
		return sql.findAll(Http.class).get(0);
	}
}
