package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Basic;
import com.cym.model.Http;
import com.cym.model.Stream;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-651：BasicApiController 的拒絕分支，被拒絕時不得寫入。 */
class BasicApiControllerRejectTest {
	/** name、value 有一個是 null 或空字串 */
	private static final String[][] MISSING = { { null, "v" }, { "", "v" }, { "n", null }, { "n", "" } };

	private InMemorySqlHelper sql;
	private MessageUtils m;
	private BasicApiController controller;

	@BeforeEach
	void setUp() {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		controller = new BasicApiController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
	}

	@Test
	void httpWithoutNameOrValueIsRejected() {
		for (String[] input : MISSING) {
			Http http = new Http();
			http.setName(input[0]);
			http.setValue(input[1]);
			assertRejected("apiStr.noContent", controller.insertOrUpdateHttp(http));
			assertEquals(0L, sql.findAllCount(Http.class));
		}
	}

	@Test
	void basicWithoutNameOrValueIsRejected() {
		for (String[] input : MISSING) {
			Basic basic = new Basic();
			basic.setName(input[0]);
			basic.setValue(input[1]);
			assertRejected("apiStr.noContent", controller.insertOrUpdateBasic(basic));
			assertEquals(0L, sql.findAllCount(Basic.class));
		}
	}

	@Test
	void streamWithoutNameOrValueIsRejected() {
		for (String[] input : MISSING) {
			Stream stream = new Stream();
			stream.setName(input[0]);
			stream.setValue(input[1]);
			assertRejected("apiStr.noContent", controller.insertOrUpdateStream(stream));
			assertEquals(0L, sql.findAllCount(Stream.class));
		}
	}

	@Test
	void httpBlockRecordIsNotOverwritten() {
		Http block = new Http();
		block.setName("map");
		block.setValue("old");
		block.setConfigMode("block");
		block.setRawContent("default 0;");
		String id = sql.insertOrUpdate(block);
		Http update = new Http();
		update.setId(id);
		update.setName("gzip");
		update.setValue("on");

		assertRejected("blockEditorStr.legacyOverwriteBlocked", controller.insertOrUpdateHttp(update));

		assertEquals(1L, sql.findAllCount(Http.class));
		Http saved = sql.findById(id, Http.class);
		assertEquals("map", saved.getName());
		assertEquals("old", saved.getValue());
		assertEquals("block", saved.getConfigMode());
		assertEquals("default 0;", saved.getRawContent());
	}

	@Test
	void streamBlockRecordIsNotOverwritten() {
		Stream block = new Stream();
		block.setName("map");
		block.setValue("old");
		block.setConfigMode("block");
		block.setRawContent("default 0;");
		String id = sql.insertOrUpdate(block);
		Stream update = new Stream();
		update.setId(id);
		update.setName("tcp_nodelay");
		update.setValue("on");

		assertRejected("blockEditorStr.legacyOverwriteBlocked", controller.insertOrUpdateStream(update));

		assertEquals(1L, sql.findAllCount(Stream.class));
		Stream saved = sql.findById(id, Stream.class);
		assertEquals("map", saved.getName());
		assertEquals("old", saved.getValue());
		assertEquals("block", saved.getConfigMode());
		assertEquals("default 0;", saved.getRawContent());
	}

	private void assertRejected(String key, JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get(key), result.getMsg());
	}
}
