package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.model.Upstream;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.sqlhelper.bean.Page;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

class UpstreamControllerMonitorTest {
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final UpstreamController controller = new UpstreamController();
	private final SettingService settings = new SettingService();
	private final MessageUtils messages = TestMessages.load();
	private final Admin admin = new Admin();
	private int resets;

	@BeforeEach
	void setUp() {
		AdminService admins = new AdminService();
		ReflectUtil.setFieldValue(admins, "sqlHelper", sql);
		CreditService credits = new CreditService();
		ReflectUtil.setFieldValue(credits, "sqlHelper", sql);
		ReflectUtil.setFieldValue(admins, "creditService", credits);
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(messages, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "adminService", admins);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", messages);
		controller.settingService = settings;
		controller.upstreamService = new UpstreamService() {
			@Override
			public void resetMonitorStatus() {
				resets++;
			}

			@Override
			@SuppressWarnings({ "rawtypes", "unchecked" })
			public Page search(Page page, String keywords) {
				page.setRecords(List.of());
				return page;
			}
		};
		settings.set("mail", "a@b.c");
		settings.set("upstreamMonitor", "false");
		admin.setId("admin");
		admin.setType(0);
		ContextHolder.currentSet(new FakeContext("/adminPage/upstream").session("admin", admin));
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private void assertRejected(JsonResult<?> result, String key) {
		assertFalse(result.isSuccess());
		assertEquals(messages.get(key), result.getMsg());
		assertEquals("a@b.c", settings.get("mail"));
		assertEquals("false", settings.get("upstreamMonitor"));
		assertEquals(0, resets);
	}

	@Test
	void limitedStatusIsRejected() {
		admin.setType(1);
		JsonResult<?> result = controller.upstreamStatus();
		assertRejected(result, "loginStr.notPermission");
		assertFalse(JSONUtil.toJsonStr(result).contains("a@b.c"));
	}

	@Test
	void limitedOverChangesNothing() {
		admin.setType(1);
		assertRejected(controller.upstreamOver("d@e.f", "true"), "loginStr.notPermission");
		assertRejected(controller.upstreamOver("abc", "yes"), "loginStr.notPermission");
	}

	@Test
	void superAdminReadsMail() {
		JsonResult<?> result = controller.upstreamStatus();
		assertTrue(result.isSuccess());
		assertEquals("a@b.c", ((Map<?, ?>) result.getObj()).get("mail"));
	}

	@Test
	void invalidMailWritesNothingAndDoesNotReset() {
		assertRejected(controller.upstreamOver("abc", "true"), "remoteStr.emailTips");
	}

	@Test
	void validSaveResetsWhenOn() {
		assertTrue(controller.upstreamOver("a@b.c;d@e.f", "true").isSuccess());
		assertEquals("a@b.c;d@e.f", settings.get("mail"));
		assertEquals("true", settings.get("upstreamMonitor"));
		assertEquals(1, resets);
	}

	@Test
	void offWithEmptyMailSaves() {
		settings.set("upstreamMonitor", "true");
		assertTrue(controller.upstreamOver("", "false").isSuccess());
		assertEquals("", settings.get("mail"));
		assertEquals("false", settings.get("upstreamMonitor"));
		assertEquals(0, resets);
	}

	@Test
	void savedMailIsTrimmed() {
		assertTrue(controller.upstreamOver(" a@b.c ", "false").isSuccess());
		assertEquals("a@b.c", settings.get("mail"));
		assertEquals(0, resets);
	}

	@Test
	void missingSwitchIsNotFill() {
		assertRejected(controller.upstreamOver("d@e.f", null), "remoteStr.notFill");
		assertRejected(controller.upstreamOver("d@e.f", "on"), "remoteStr.notFill");
	}

	// ---- E-612：setMonitor 只接受 0 或 1 ----

	private String upstream(String configMode) {
		Upstream upstream = new Upstream();
		upstream.setName("web");
		upstream.setConfigMode(configMode);
		upstream.setMonitor(0);
		return sql.insertOrUpdate(upstream);
	}

	private int storedMonitor(String id) {
		return sql.findById(id, Upstream.class).getMonitor();
	}

	private void assertMonitorValueRejected(Integer monitor) {
		String id = upstream("legacy");

		JsonResult<?> result = controller.setMonitor(id, monitor);

		assertFalse(result.isSuccess(), "expected failure for monitor=" + monitor);
		assertEquals(messages.get("upstreamStr.invalidServerField") + " monitor", result.getMsg());
		assertEquals(0, storedMonitor(id));
	}

	@Test
	void setMonitorRejectsAValueAboveOne() {
		assertMonitorValueRejected(2);
	}

	@Test
	void setMonitorRejectsANegativeValue() {
		assertMonitorValueRejected(-1);
	}

	@Test
	void setMonitorRejectsAMissingValue() {
		assertMonitorValueRejected(null);
	}

	@Test
	void setMonitorTurnsOnAndOff() {
		String id = upstream("legacy");

		assertTrue(controller.setMonitor(id, 1).isSuccess());
		assertEquals(1, storedMonitor(id));
		assertTrue(controller.setMonitor(id, 0).isSuccess());
		assertEquals(0, storedMonitor(id));
	}

	@Test
	void setMonitorStillRefusesToTurnOnABlockModeUpstream() {
		String id = upstream("block");

		JsonResult<?> result = controller.setMonitor(id, 1);

		assertFalse(result.isSuccess());
		assertEquals(messages.get("blockEditorStr.monitorUnsupported"), result.getMsg());
		assertEquals(0, storedMonitor(id));
	}

	private Object pageRole() {
		return ((Map<?, ?>) controller.pageData(new Page<>(), "").getObj()).get("superAdmin");
	}

	@Test
	void pageDataCarriesSuperAdmin() {
		assertEquals(true, pageRole());
		admin.setType(1);
		assertEquals(false, pageRole());
		ContextHolder.currentSet(new FakeContext("/adminPage/upstream"));
		assertEquals(false, pageRole());
	}
}
