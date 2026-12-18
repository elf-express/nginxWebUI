package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.text.MessageFormat;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.SettingService;
import com.cym.service.HttpService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

class HttpControllerBlockErrorTest {
	private final HttpController controller = new HttpController();
	private final MessageUtils m = TestMessages.load();

	@BeforeEach
	void setUp() {
		InMemorySqlHelper sql = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(m, "settingService", settings);
		controller.m = m;
		controller.httpService = new HttpService();
		ReflectUtil.setFieldValue(controller.httpService, "sqlHelper", sql);
	}

	private void assertPosition(JsonResult<?> result, int column) {
		assertFalse(result.isSuccess());
		assertEquals(MessageFormat.format(m.get("blockEditorStr.invalidBlock"), 2, column), result.getMsg());
		assertEquals(Map.of("line", 2, "column", column), result.getObj());
	}

	@Test
	void saveBlockErrorCarriesLineAndColumn() {
		assertPosition(controller.saveBlock(null, "map $http_x $e551_e", "default 0;\nx {"), 1);
	}

	@Test
	void parseBlockErrorCarriesLineAndColumn() {
		assertPosition(controller.parseBlock("map $a $e551_p {\n}}"), 2);
	}

	@Test
	void reservedVariableHasNoPosition() {
		var result = controller.saveBlock(null, "map $remote_addr $nwu_allowlist", "default 0;");
		assertFalse(result.isSuccess());
		assertEquals(MessageFormat.format(m.get("httpMapStr.reservedVariable"), "$nwu_allowlist"), result.getMsg());
		assertNull(result.getObj());
	}

	@Test
	void duplicateVariableHasNoPosition() {
		String header = "map $a $e551_d";
		assertTrue(controller.saveBlock(null, header, "default 0;").isSuccess());
		var result = controller.saveBlock(null, header, "default 1;");
		assertFalse(result.isSuccess());
		assertEquals(MessageFormat.format(m.get("httpMapStr.duplicateVariable"), "$e551_d"), result.getMsg());
		assertNull(result.getObj());
	}
}
