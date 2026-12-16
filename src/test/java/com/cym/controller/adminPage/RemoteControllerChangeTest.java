package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.VersionConfig;
import com.cym.model.Admin;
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

class RemoteControllerChangeTest {
	private static class ProbeController extends RemoteController {
		int calls;
		String version;

		@Override
		String probeVersion(Remote remote) {
			calls++;
			return version;
		}
	}

	private final ProbeController controller = new ProbeController();
	private final FakeContext ctx = new FakeContext("/adminPage/remote/change");
	private final InMemorySqlHelper db = new InMemorySqlHelper();
	private final MessageUtils messages = TestMessages.load();
	private final Remote node = new Remote();

	@BeforeEach
	void setUp() {
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", db);
		ReflectUtil.setFieldValue(messages, "settingService", settings);
		configure(controller);
		node.setProtocol("http");
		node.setIp("127.0.0.1");
		node.setPort(8081);
		node.setCreditKey("node-key");
		node.setParentId("other");
		db.insertOrUpdate(node);
		Admin admin = new Admin();
		admin.setType(0);
		ctx.session("admin", admin);
		ctx.session("localType", "local");
		ContextHolder.currentSet(ctx);
	}

	private void configure(RemoteController target) {
		AdminService admins = new AdminService();
		ReflectUtil.setFieldValue(admins, "sqlHelper", db);
		RemoteService remotes = new RemoteService();
		ReflectUtil.setFieldValue(remotes, "adminService", admins);
		VersionConfig config = new VersionConfig();
		config.currentVersion = "5.8.9";
		ReflectUtil.setFieldValue(target, "versionConfig", config);
		ReflectUtil.setFieldValue(target, "sqlHelper", db);
		ReflectUtil.setFieldValue(target, "m", messages);
		ReflectUtil.setFieldValue(target, "remoteService", remotes);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private String rejected(RemoteController target) {
		JsonResult<?> result = target.change(node.getId(), ctx);
		assertFalse(result.isSuccess());
		assertEquals("local", ctx.session("localType"));
		assertNull(ctx.session("remote"));
		return result.getMsg();
	}

	@Test
	void offlineNodeIsRejected() {
		assertEquals(messages.get("remoteStr.changeOffline"), rejected(controller));
		assertEquals(1, controller.calls);
	}

	@Test
	void differentVersionIsRejected() {
		controller.version = "0.0.1";
		String msg = rejected(controller);
		assertTrue(msg.contains("0.0.1"));
		assertTrue(msg.contains("5.8.9"));
	}

	@Test
	void snapshotSuffixIsDifferent() {
		controller.version = "5.8.9-SNAPSHOT";
		assertTrue(rejected(controller).contains(controller.version));
	}

	@Test
	void sameVersionSwitches() {
		controller.version = "5.8.9";
		assertTrue(controller.change(node.getId(), ctx).isSuccess());
		assertEquals(1, controller.calls);
		assertEquals("remote", ctx.session("localType"));
		assertEquals(node.getId(), ((Remote) ctx.session("remote")).getId());
	}

	@Test
	void backToLocalNeverProbes() {
		ctx.session("localType", "remote");
		ctx.session("remote", node);
		assertTrue(controller.change("local", ctx).isSuccess());
		assertEquals(0, controller.calls);
		assertEquals("local", ctx.session("localType"));
		assertNull(ctx.session("remote"));
	}

	@Test
	void permissionCheckedBeforeProbe() {
		Admin limited = new Admin();
		limited.setType(1);
		db.insertOrUpdate(limited);
		ctx.session("admin", limited);
		assertEquals(messages.get("remoteStr.noPermission"), rejected(controller));
		assertEquals(0, controller.calls);
	}

	@Test
	void probeUsesPostWithoutQuery() {
		RemoteController target = new RemoteController() {
			@Override
			String postToRemote(String url, Map<String, Object> form, int timeoutMs) {
				assertEquals("http://127.0.0.1:8081/adminPage/remote/version", url);
				assertEquals(Map.of("creditKey", node.getCreditKey()), form);
				assertEquals(1000, timeoutMs);
				return "{\"version\":\"5.8.9\"}";
			}
		};
		assertEquals("5.8.9", target.probeVersion(node));
	}

	@Test
	void nonVersionResponseIsOffline() {
		for (String response : new String[] { "<html>", "{'version':'5.8.9'}", "{\"version\":\"5.8.9\"} {}",
				"{\"success\":false}", "", "{\"version\":5}",
				"{\"version\":\"\"}", "{\"version\":null}", "[]", null }) {
			RemoteController target = new RemoteController() {
				@Override
				String postToRemote(String url, Map<String, Object> form, int timeoutMs) {
					if (response == null) throw new IllegalStateException("offline");
					return response;
				}
			};
			configure(target);
			assertEquals(messages.get("remoteStr.changeOffline"), rejected(target), response);
		}
	}
}
