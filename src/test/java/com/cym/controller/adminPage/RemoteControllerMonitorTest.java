package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.model.AdminGroup;
import com.cym.model.Remote;
import com.cym.service.AdminService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

class RemoteControllerMonitorTest {
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final RemoteController controller = new RemoteController();
	private final SettingService settings = new SettingService();
	private final MessageUtils messages = TestMessages.load();
	private final Admin admin = new Admin();

	@BeforeEach
	void setUp() {
		AdminService admins = new AdminService();
		ReflectUtil.setFieldValue(admins, "sqlHelper", sql);
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(messages, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "adminService", admins);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", messages);
		controller.settingService = settings;
		controller.remoteService = new RemoteService();
		ReflectUtil.setFieldValue(controller.remoteService, "adminService", admins);
		ReflectUtil.setFieldValue(controller.remoteService, "sqlHelper", sql);
		settings.set("monitorLocal", "0");
		settings.set("mail", "a@b.c");
		settings.set("nginxMonitor", "false");
		admin.setId("admin");
		admin.setType(0);
		ContextHolder.currentSet(new FakeContext("/adminPage/remote").session("admin", admin));
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private void assertRejected(JsonResult<?> result, String key) {
		assertFalse(result.isSuccess());
		assertEquals(messages.get(key), result.getMsg());
		assertEquals("a@b.c", settings.get("mail"));
		assertEquals("false", settings.get("nginxMonitor"));
		assertEquals("0", settings.get("monitorLocal"));
	}

	@Test
	void limitedNginxStatusIsRejected() {
		admin.setType(1);
		JsonResult<?> result = controller.nginxStatus();
		assertRejected(result, "remoteStr.noPermission");
		assertFalse(JSONUtil.toJsonStr(result).contains("a@b.c"));
	}

	@Test
	void limitedNginxOverChangesNothing() {
		admin.setType(1);
		assertRejected(controller.nginxOver("d@e.f", "true"), "remoteStr.noPermission");
		assertRejected(controller.nginxOver("abc", "yes"), "remoteStr.noPermission");
	}

	@Test
	void superAdminReadsMail() {
		JsonResult<?> result = controller.nginxStatus();
		assertTrue(result.isSuccess());
		assertEquals("a@b.c", ((Map<?, ?>) result.getObj()).get("mail"));
	}

	@Test
	void invalidInputWritesNothing() {
		assertRejected(controller.nginxOver("abc", "true"), "remoteStr.emailTips");
		assertRejected(controller.nginxOver("a@b.c", "yes"), "remoteStr.notFill");
	}

	@Test
	void validListIsSaved() {
		assertTrue(controller.nginxOver(" a@b.c, d@e.f ", "true").isSuccess());
		assertEquals("a@b.c, d@e.f", settings.get("mail"));
		assertEquals("true", settings.get("nginxMonitor"));
	}

	@Test
	void limitedLocalSwitchIsRejected() {
		admin.setType(1);
		assertRejected(controller.setMonitor("local", 1), "remoteStr.noPermission");
	}

	@Test
	void limitedOwnNodeSwitchStillWorks() {
		admin.setType(1);
		AdminGroup group = new AdminGroup();
		group.setAdminId(admin.getId());
		group.setGroupId("g");
		sql.insertOrUpdate(group);
		Remote node = new Remote();
		node.setParentId("g");
		node.setMonitor(0);
		sql.insertOrUpdate(node);

		assertTrue(controller.setMonitor(node.getId(), 1).isSuccess());
		assertEquals(1, sql.findById(node.getId(), Remote.class).getMonitor());
	}

	@Test
	void superAdminLocalSwitchWorks() {
		assertTrue(controller.setMonitor("local", 1).isSuccess());
		assertEquals("1", settings.get("monitorLocal"));
	}
}
