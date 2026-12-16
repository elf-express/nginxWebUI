package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.text.MessageFormat;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.ConfService;
import com.cym.service.SettingService;
import com.cym.service.StreamService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-562：stream 區塊編輯器錯誤回應在 obj 帶 line／column，訊息文字不變。 */
class StreamControllerBlockErrorTest {
	/** 第 3 行多一個 }（UNBALANCED_BRACES） */
	private static final String BAD_CONTENT = "listen 1;\nproxy_pass 1.1.1.1:80;\n}";
	private StreamController controller;
	private MessageUtils m;

	@BeforeEach
	void setUp() {
		InMemorySqlHelper sql = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		StreamService streams = new StreamService();
		ReflectUtil.setFieldValue(streams, "sqlHelper", sql);
		ConfService conf = new ConfService();
		ReflectUtil.setFieldValue(conf, "sqlHelper", sql);
		controller = new StreamController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "streamService", streams);
		ReflectUtil.setFieldValue(controller, "confService", conf);
	}

	@SuppressWarnings("unchecked")
	private void assertPosition(JsonResult<?> r) {
		assertFalse(r.isSuccess());
		Map<String, Object> obj = (Map<String, Object>) r.getObj();
		int line = ((Number) obj.get("line")).intValue();
		int column = ((Number) obj.get("column")).intValue();
		assertEquals(3, line);
		assertEquals(2, column);
		assertEquals(MessageFormat.format(m.get("blockEditorStr.invalidBlock"), line, column), r.getMsg());
	}

	@Test
	void parseBlockErrorCarriesLineAndColumn() {
		assertPosition(controller.parseBlock("server {\n  listen 1;\n}}", "stream-child"));
	}

	@Test
	void saveBlockErrorCarriesLineAndColumn() {
		assertPosition(controller.saveBlock(null, "server", BAD_CONTENT));
	}

	@Test
	void previewBlockErrorCarriesLineAndColumn() {
		assertPosition(controller.previewBlock(null, "server", BAD_CONTENT));
	}

	/** E-582：body 第一行的錯誤，column 不含合成的「server {」 */
	@SuppressWarnings("unchecked")
	private void assertFirstLine(JsonResult<?> r) {
		assertFalse(r.isSuccess());
		Map<String, Object> obj = (Map<String, Object>) r.getObj();
		assertEquals(1, ((Number) obj.get("line")).intValue());
		assertEquals(10, ((Number) obj.get("column")).intValue());
		assertEquals(MessageFormat.format(m.get("blockEditorStr.invalidBlock"), 1, 10), r.getMsg());
	}

	@Test
	void saveBlockFirstLineErrorIsBodyRelative() {
		assertFirstLine(controller.saveBlock(null, "server", "listen 1 }"));
	}

	@Test
	void previewBlockFirstLineErrorIsBodyRelative() {
		assertFirstLine(controller.previewBlock(null, "server", "listen 1 }"));
	}
}
