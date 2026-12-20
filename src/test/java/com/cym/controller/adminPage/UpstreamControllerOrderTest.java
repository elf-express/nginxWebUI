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
import com.cym.service.UpstreamService;
import com.cym.service.WafDatabaseFixture;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-672：setOrder 缺 count 或帶不存在的 id 要回錯誤訊息，不丟 NullPointerException。用正式的 SqlHelper 接暫存 SQLite。 */
class UpstreamControllerOrderTest {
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

		UpstreamService upstreamService = new UpstreamService();
		ReflectUtil.setFieldValue(upstreamService, "sqlHelper", sql);

		controller = new UpstreamController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "upstreamService", upstreamService);
	}

	@AfterEach
	void tearDown() {
		db.close();
	}

	@Test
	void setOrderUnknownIdWithRowsFailsWithoutNpe() {
		String low = insertUpstream("e672-low", 10L);
		String high = insertUpstream("e672-high", 20L);

		for (int count : new int[] { -1, 1 }) {
			assertFails(m.get("commonStr.errorInfo"), "no-such-upstream", count);
			assertSeq(low, 10L);
			assertSeq(high, 20L);
		}
	}

	@Test
	void setOrderUnknownIdEmptyTableFails() {
		assertFails(m.get("commonStr.errorInfo"), "no-such-upstream", 1);
		assertEquals(0L, sql.findAllCount(Upstream.class));
	}

	@Test
	void setOrderBlankIdFails() {
		String low = insertUpstream("e672-low", 10L);
		String high = insertUpstream("e672-high", 20L);

		for (String id : new String[] { "", null }) {
			assertFails(m.get("commonStr.errorInfo"), id, 1);
			assertSeq(low, 10L);
			assertSeq(high, 20L);
		}
	}

	@Test
	void setOrderMissingCountFails() {
		String low = insertUpstream("e672-low", 10L);
		String high = insertUpstream("e672-high", 20L);

		for (String id : new String[] { low, "no-such-upstream" }) {
			assertFails("count" + m.get("apiStr.notFill"), id, null);
			assertSeq(low, 10L);
			assertSeq(high, 20L);
		}
	}

	@Test
	void setOrderExistingIdStillSwaps() {
		String low = insertUpstream("e672-low", 10L);
		String high = insertUpstream("e672-high", 20L);

		JsonResult<?> up = controller.setOrder(low, 1);

		assertTrue(up.isSuccess(), up.getMsg());
		assertSeq(low, 20L);
		assertSeq(high, 10L);

		JsonResult<?> down = controller.setOrder(low, -1);

		assertTrue(down.isSuccess(), down.getMsg());
		assertSeq(low, 10L);
		assertSeq(high, 20L);
	}

	private String insertUpstream(String name, long seq) {
		Upstream upstream = new Upstream();
		upstream.setName(name);
		upstream.setProxyType(0);
		upstream.setTactics("");
		upstream.setSeq(seq);
		return sql.insertOrUpdate(upstream);
	}

	private void assertFails(String expectedMsg, String id, Integer count) {
		JsonResult<?> result = assertDoesNotThrow(() -> controller.setOrder(id, count));

		assertFalse(result.isSuccess());
		assertEquals(expectedMsg, result.getMsg());
	}

	private void assertSeq(String id, long expected) {
		assertEquals(expected, sql.findById(id, Upstream.class).getSeq());
	}
}
