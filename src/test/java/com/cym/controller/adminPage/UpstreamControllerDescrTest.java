package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Upstream;
import com.cym.service.SettingService;
import com.cym.service.WafDatabaseFixture;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/**
 * E-657：editDescr、getDescr 帶不存在的 id 要回錯誤訊息。
 * 用正式的 SqlHelper 接暫存 SQLite，因為「查無 id 就新增一筆」是 SqlHelper.updateById 的行為。
 */
class UpstreamControllerDescrTest {
	private WafDatabaseFixture db;
	private SqlHelper sql;
	private MessageUtils m;
	private UpstreamController controller;

	@BeforeEach
	void setUp() throws Exception {
		db = WafDatabaseFixture.open();
		db.tableUtils.initTable(Upstream.class);
		sql = db.sqlHelper;
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", new SettingService() {
			@Override
			public String get(String key) {
				return null;
			}
		});
		controller = new UpstreamController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
	}

	@AfterEach
	void tearDown() {
		db.close();
	}

	@Test
	void editDescrUnknownIdReturnsErrorAndDoesNotInsert() {
		JsonResult<?> result = controller.editDescr("no-such-upstream", "ghost-description");

		assertEquals(0L, sql.findAllCount(Upstream.class));
		assertUnknownId(result);
	}

	@Test
	void editDescrExistingIdStillUpdatesDescr() {
		String id = upstream("old");

		JsonResult<?> result = controller.editDescr(id, "new-descr");

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(1L, sql.findAllCount(Upstream.class));
		Upstream saved = sql.findById(id, Upstream.class);
		assertEquals("new-descr", saved.getDescr());
		assertEquals("e-n-upstream", saved.getName());
	}

	@Test
	void getDescrUnknownIdReturnsErrorInsteadOfNpe() {
		JsonResult<?> result = assertDoesNotThrow(() -> controller.getDescr("no-such-upstream"));

		assertUnknownId(result);
	}

	@Test
	void getDescrExistingIdReturnsDescr() {
		JsonResult<?> result = controller.getDescr(upstream("old"));

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals("old", result.getObj());
	}

	private void assertUnknownId(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("commonStr.errorInfo"), result.getMsg());
	}

	private String upstream(String descr) {
		Upstream upstream = new Upstream();
		upstream.setName("e-n-upstream");
		upstream.setDescr(descr);
		return sql.insertOrUpdate(upstream);
	}
}
