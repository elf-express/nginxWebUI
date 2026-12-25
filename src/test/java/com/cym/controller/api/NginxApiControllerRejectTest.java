package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.controller.adminPage.ConfController;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;

/** E-651：ConfController 回失敗時，NginxApiController 不得回成功。 */
class NginxApiControllerRejectTest {
	private NginxApiController controller;

	@BeforeEach
	void setUp() {
		controller = new NginxApiController();
		ReflectUtil.setFieldValue(controller, "confController", new FailingConfController());
	}

	@Test
	void failedReplaceIsReported() {
		assertRejected("替换失败", controller.replace());
	}

	@Test
	void failedCheckIsReported() {
		assertRejected("效验失败", controller.checkBase());
	}

	@Test
	void failedReloadIsReported() {
		assertRejected("重载失败", controller.reload());
	}

	private void assertRejected(String msg, JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(msg, result.getMsg());
	}

	/** 不碰檔案與 nginx，三個動作都回失敗 */
	private static class FailingConfController extends ConfController {
		@Override
		public String getReplaceJson() {
			return "{}";
		}

		@Override
		public JsonResult replace(String json, String adminName) {
			return renderError("conf");
		}

		@Override
		public JsonResult checkBase() {
			return renderError("conf");
		}

		@Override
		public synchronized JsonResult reload(String nginxPath, String nginxExe, String nginxDir) {
			return renderError("conf");
		}
	}
}
