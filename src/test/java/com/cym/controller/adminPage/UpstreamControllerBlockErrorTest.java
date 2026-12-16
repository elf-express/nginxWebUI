package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.text.MessageFormat;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-561：區塊編輯器錯誤回應在 obj 帶 line／column，訊息文字不變。 */
class UpstreamControllerBlockErrorTest {
	/** 第 3 行多一個 }（UNBALANCED_BRACES） */
	private static final String BAD_BLOCK = "upstream a {\n  server 1.1.1.1:80;\n}}";
	private static final String BAD_CONTENT = "server 1.1.1.1:80;\nserver 2.2.2.2:80;\n}";
	private UpstreamController controller;
	private MessageUtils m;

	@BeforeEach
	void setUp() {
		InMemorySqlHelper sql = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		UpstreamService upstreams = new UpstreamService();
		ReflectUtil.setFieldValue(upstreams, "sqlHelper", sql);
		controller = new UpstreamController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "upstreamService", upstreams);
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
		assertPosition(controller.parseBlock(BAD_BLOCK, "http-upstream"));
	}

	@Test
	void saveBlockErrorCarriesLineAndColumn() {
		assertPosition(controller.saveBlock(null, "a", 0, BAD_CONTENT, false));
	}

	/** E-582：body 第一行的錯誤，column 不含合成的「upstream a {」 */
	@Test
	@SuppressWarnings("unchecked")
	void saveBlockFirstLineErrorIsBodyRelative() {
		JsonResult<?> r = controller.saveBlock(null, "a", 0, "server 1.1.1.1:80 }", false);
		assertFalse(r.isSuccess());
		Map<String, Object> obj = (Map<String, Object>) r.getObj();
		assertEquals(1, ((Number) obj.get("line")).intValue());
		assertEquals(19, ((Number) obj.get("column")).intValue());
		assertEquals(MessageFormat.format(m.get("blockEditorStr.invalidBlock"), 1, 19), r.getMsg());
	}
}
