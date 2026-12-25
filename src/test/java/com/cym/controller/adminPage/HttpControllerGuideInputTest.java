package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Http;
import com.cym.service.HttpService;
import com.cym.service.SettingService;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-676：http 精靈的每一列都要有 name 與 value，缺一就整包拒絕、不寫入。 */
class HttpControllerGuideInputTest {
	private PartialUpdateSqlHelper sql;
	private MessageUtils m;
	private HttpController controller;

	@BeforeEach
	void setUp() {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		HttpService https = new HttpService();
		ReflectUtil.setFieldValue(https, "sqlHelper", sql);
		controller = new HttpController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "httpService", https);
	}

	@Test
	void missingValueRejected() {
		assertRejected("[{\"name\":\"v1\"}]");
	}

	@Test
	void explicitNullValueRejected() {
		assertRejected("[{\"name\":\"v2\",\"value\":null}]");
	}

	@Test
	void missingNameRejected() {
		assertRejected("[{\"value\":\"1\"}]");
	}

	@Test
	void explicitNullNameRejected() {
		assertRejected("[{\"name\":null,\"value\":\"1\"}]");
	}

	@Test
	void blankNameRejected() {
		assertRejected("[{\"name\":\"  \",\"value\":\"1\"}]");
	}

	@Test
	void mixedListWithInvalidRowWritesNothing() {
		assertRejected("[{\"name\":\"ok\",\"value\":\"1\"},{\"value\":\"1\"}]");
	}

	@Test
	void emptyStringValueStillAllowed() {
		assertTrue(guide("[{\"name\":\"empty\",\"value\":\"\",\"unit\":\"\"}]", false).isSuccess());

		assertEquals(Map.of("empty", ""), savedValues());
	}

	@Test
	void validRowsStillSaved() {
		assertTrue(guide("[{\"name\":\"ok1\",\"value\":\"1\",\"unit\":\"\"},"
				+ "{\"name\":\"ok2\",\"value\":\"1\",\"unit\":\"k\"}]", false).isSuccess());

		assertEquals(Map.of("ok1", "1", "ok2", "1k"), savedValues());
	}

	@Test
	void flagsStillWorkWithEmptyList() {
		assertTrue(guide("[]", true).isSuccess());

		assertEquals(Map.of("include", "mime.types", "default_type", "application/octet-stream"), savedValues());
	}

	private void assertRejected(String json) {
		JsonResult result = guide(json, false);

		assertFalse(result.isSuccess());
		assertEquals("500", result.getStatus());
		assertEquals(m.get("commonStr.IncompleteEntry"), result.getMsg());
		assertEquals(List.of(), sql.findAll(Http.class));
	}

	private JsonResult guide(String json, boolean mimeTypes) {
		return controller.addGiudeOver(json, false, false, mimeTypes);
	}

	private Map<String, String> savedValues() {
		return sql.findAll(Http.class).stream().collect(Collectors.toMap(Http::getName, Http::getValue));
	}
}
