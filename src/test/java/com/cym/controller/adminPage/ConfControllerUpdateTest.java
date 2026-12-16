package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import com.cym.config.VersionConfig;
import com.cym.service.SettingService;
import com.cym.testsupport.TestMessages;

import cn.hutool.core.util.ReflectUtil;

class ConfControllerUpdateTest {
	@Test
	void updateIsDisabled() {
		var controller = new ConfController();
		var messages = TestMessages.load();
		messages.setSettingService(new SettingService() {
			@Override
			public String get(String key) {
				return "en_US";
			}
		});
		ReflectUtil.setFieldValue(controller, "m", messages);
		var result = controller.update();
		assertFalse(result.isSuccess());
		assertNotNull(result.getMsg());
		assertNotEquals("confStr.updateDisabled", result.getMsg());
		assertEquals(messages.get("confStr.updateDisabled"), result.getMsg());
	}

	@Test
	void noVersionCheckDependency() {
		for (var field : ConfController.class.getDeclaredFields()) {
			assertNotEquals("mainController", field.getName());
			assertNotEquals("versionConfig", field.getName());
			assertNotEquals(MainController.class, field.getType());
			assertNotEquals(VersionConfig.class, field.getType());
		}
	}
}
