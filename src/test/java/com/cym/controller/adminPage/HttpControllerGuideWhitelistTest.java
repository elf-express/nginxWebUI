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
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** E-663：http 精靈只接受 name、value、unit，其他欄位不可由請求指定。 */
class HttpControllerGuideWhitelistTest {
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
	void newRowIgnoresGroupNameEnableIdSeqAndKeepsUnit() {
		guide(new JSONObject().set("id", "forged").set("name", "t1").set("value", "1").set("unit", "k")
				.set("groupName", "base").set("enable", false).set("seq", 1)
				.set("configMode", "block").set("rawContent", "x"));

		Http saved = onlyRow();
		assertEquals("t1", saved.getName());
		assertEquals("1k", saved.getValue());
		assertEquals("k", saved.getUnit());
		assertNull(saved.getGroupName());
		assertEquals(Boolean.TRUE, saved.getEnable());
		assertNotNull(saved.getSeq());
		assertNotEquals(1L, saved.getSeq());
		assertNotEquals("forged", saved.getId());
		assertFalse(saved.isBlockMode());
		assertNull(saved.getRawContent());
	}

	@Test
	void existingRowKeepsGroupNameAndEnable() {
		Http existing = new Http("n", "old", 77L, "g");
		existing.setUnit("k");
		existing.setEnable(false);
		String id = sql.insertOrUpdate(existing);

		guide(new JSONObject().set("name", "n").set("value", "new").set("unit", "k")
				.set("groupName", "base").set("enable", true).set("seq", 1));

		Http saved = onlyRow();
		assertEquals(id, saved.getId());
		assertEquals("newk", saved.getValue());
		assertEquals("k", saved.getUnit());
		assertEquals("g", saved.getGroupName());
		assertEquals(Boolean.FALSE, saved.getEnable());
		assertNotEquals(1L, saved.getSeq());
	}

	private void guide(JSONObject row) {
		JsonResult result = controller.addGiudeOver(JSONUtil.createArray().put(row).toString(),
				Boolean.FALSE, Boolean.FALSE, Boolean.FALSE);
		assertTrue(result.isSuccess());
	}

	private Http onlyRow() {
		assertEquals(1, sql.findAll(Http.class).size());
		return sql.findAll(Http.class).get(0);
	}
}
