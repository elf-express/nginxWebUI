package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.ext.ConfPayload;
import com.cym.model.Admin;
import com.cym.service.SettingService;
import com.cym.service.ai.AiException;
import com.cym.service.ai.AiFixService;
import com.cym.service.ai.ConfSourceService;
import com.cym.service.ai.ConfSourceService.Candidate;
import com.cym.service.ai.FixOutcome;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;

class AiFixControllerTest {
	static class StubFix extends AiFixService {
		boolean configured = true;
		FixOutcome outcome;
		AiException error;
		boolean lastEditMode;

		@Override
		public boolean configured() {
			return configured;
		}

		@Override
		public FixOutcome fix(ConfPayload payload, boolean editMode) throws AiException {
			lastEditMode = editMode;
			if (error != null) {
				throw error;
			}
			return outcome;
		}
	}

	static class StubSource extends ConfSourceService {
		AiException error;
		String admin;

		@Override
		public synchronized void apply(String type, String id, String original, String replacement, String adminName) throws AiException {
			admin = adminName;
			if (error != null) {
				throw error;
			}
		}
	}

	AiFixController controller;
	MessageUtils m;
	StubFix fix;
	StubSource source;
	static final String JSON = "{\"nginxContent\":\"" + Base64.encode("x") + "\",\"subContent\":[],\"subName\":[]}";

	@BeforeEach
	void setUp() {
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		fix = new StubFix();
		source = new StubSource();
		controller = new AiFixController();
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "aiFixService", fix);
		ReflectUtil.setFieldValue(controller, "confSourceService", source);
		Admin admin = new Admin();
		admin.setName("root");
		ContextHolder.currentSet(new FakeContext("/adminPage/ai/applyFix").session("admin", admin));
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private static Map<?, ?> obj(JsonResult r) {
		return (Map<?, ?>) r.getObj();
	}

	@Test
	void statusReportsConfiguredOnly() {
		fix.configured = false;
		assertEquals(Map.of("configured", false), obj(controller.status()));
	}

	@Test
	void fixConfMapsTheOutcome() {
		Candidate c = new Candidate("http", "7", "a b", "http", "/adminPage/http", true);
		fix.outcome = new FixOutcome(false, "why", true, "nginx.conf", 3, "a b;", "a c;", c, List.of(c));
		JsonResult r = controller.fixConf(JSON, true);
		assertTrue(r.isSuccess());
		assertEquals("fix", obj(r).get("status"));
		assertEquals(3, obj(r).get("line"));
		assertEquals("7", ((Map<?, ?>) obj(r).get("source")).get("id"));
		assertEquals(1, ((List<?>) obj(r).get("candidates")).size());
		assertTrue(fix.lastEditMode);
	}

	@Test
	void fixConfReportsPassed() {
		fix.outcome = FixOutcome.passedOutcome();
		assertEquals(Map.of("status", "passed"), obj(controller.fixConf(JSON, false)));
	}

	@Test
	void fixConfReportsErrorsAsData() {
		fix.error = new AiException(AiException.Code.BAD_REPLY, 0, "model text");
		JsonResult r = controller.fixConf(JSON, false);
		assertTrue(r.isSuccess());
		assertEquals("error", obj(r).get("status"));
		assertEquals("BAD_REPLY", obj(r).get("code"));
		assertEquals(m.get("aiStr.errBadReply"), obj(r).get("message"));
		assertEquals("model text", obj(r).get("detail"));
	}

	@Test
	void applyFixPassesTheAdminAndTranslatesErrors() {
		assertTrue(controller.applyFix("http", "7", "a b;", "a c;").isSuccess());
		assertEquals("root", source.admin);
		source.error = new AiException(AiException.Code.SOURCE_CHANGED);
		JsonResult r = controller.applyFix("http", "7", "a b;", "a c;");
		assertFalse(r.isSuccess());
		assertEquals(m.get("aiStr.errSourceChanged"), r.getMsg());
		fix.configured = false;
		assertEquals(m.get("aiStr.errNotConfigured"), controller.applyFix("http", "7", "a b;", "a c;").getMsg());
	}

	@Test
	void fixConfRejectsUnparsableJson() {
		JsonResult r = controller.fixConf("not json", false);
		assertFalse(r.isSuccess());
		assertEquals(m.get("commonStr.errorInfo"), r.getMsg());
	}

	@Test
	void fixConfEditModeHasNoSource() {
		fix.outcome = new FixOutcome(false, "why", true, "nginx.conf", 3, "a b;", "a c;", null, List.of());
		JsonResult r = controller.fixConf(JSON, true);
		assertTrue(r.isSuccess());
		assertEquals("fix", obj(r).get("status"));
		assertNull(obj(r).get("source"));
		assertTrue(((List<?>) obj(r).get("candidates")).isEmpty());
	}
}
