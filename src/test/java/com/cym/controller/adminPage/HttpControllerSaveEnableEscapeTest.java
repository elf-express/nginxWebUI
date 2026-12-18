package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.model.Http;
import com.cym.service.ConfService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;

/** E-633：http 參數面板存檔的預檢失敗訊息先跳脫。 */
class HttpControllerSaveEnableEscapeTest {
	@Test
	void precheckFailureEscapesOutputAndRollsBack() {
		InMemorySqlHelper sql = new InMemorySqlHelper();
		HttpController controller = new HttpController();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		controller.m = TestMessages.load();
		ReflectUtil.setFieldValue(controller.m, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		Http http = new Http("e633_param", "1", 1L, "gzip");
		http.setEnable(true);
		sql.insert(http);
		List<Boolean> enableDuringPrecheck = new ArrayList<>();
		controller.confService = new ConfService() {
			@Override public String precheckConf() {
				enableDuringPrecheck.add(http.getEnable());
				return "nginx: [emerg] unknown directive \"foo\" <img src=x onerror=window.__x=1>\nline2";
			}
		};

		JsonResult result = controller.saveEnable("");

		assertFalse(result.isSuccess());
		assertTrue(result.getMsg().startsWith(controller.m.get("serverStr.httpParamPrecheckFail") + "<br>"));
		assertTrue(result.getMsg().contains("&lt;img"));
		assertTrue(result.getMsg().contains("&quot;foo&quot;"));
		assertTrue(result.getMsg().contains("<br>line2"));
		assertFalse(result.getMsg().contains("<img"));
		assertEquals(List.of(Boolean.FALSE), enableDuringPrecheck);
		assertEquals(Boolean.TRUE, sql.findAll(Http.class).get(0).getEnable());
	}
}
