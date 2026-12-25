package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Path;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.service.NginxTestService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;

class ConfControllerCheckTest {
	@org.junit.jupiter.api.io.TempDir Path tmp;
	static class StubNginxTest extends NginxTestService {
		NginxTestResult next;
		String exe;
		String dir;
		ConfPayload payload;

		@Override
		public NginxTestResult test(String nginxExe, String nginxDir, ConfPayload p) {
			exe = nginxExe;
			dir = nginxDir;
			payload = p;
			return next;
		}
	}

	ConfController controller;
	MessageUtils m;
	StubNginxTest stub;

	@BeforeEach
	void setUp() {
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		stub = new StubNginxTest();
		controller = new ConfController();
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "nginxTestService", stub);
	}

	private static String json(String main) {
		return "{\"nginxContent\":\"" + Base64.encode(main) + "\",\"subContent\":[],\"subName\":[]}";
	}

	@Test
	void malformedJsonIsRejectedBeforeCallingTheTestService() {
		for (JsonResult reply : java.util.List.of(controller.check(null, "nginx", "", "{"),
				controller.checkDetail(null, "nginx", "", "{"))) {
			assertFalse(reply.isSuccess());
			assertEquals(m.get("confStr.subNameInvalid"), reply.getMsg());
			assertNull(reply.getObj());
		}
		assertNull(stub.payload);
	}

	@Test
	void checkDetailReportsFailureWithTheSameHtmlAsCheck() {
		stub.next = new NginxTestResult(false, "nginx -t -c /h/temp/nginx.conf", "nginx: [emerg] unknown directive \"gzp\" in /h/temp/nginx.conf:3\n");
		String dir = tmp.toString().replace('\\', '/');
		JsonResult detail = controller.checkDetail(null, "nginx", dir, json("gzp on;"));
		JsonResult legacy = controller.check(null, "nginx", dir, json("gzp on;"));
		Map<?, ?> obj = (Map<?, ?>) detail.getObj();
		assertTrue(detail.isSuccess());
		assertEquals(Boolean.FALSE, obj.get("passed"));
		assertEquals(legacy.getObj(), obj.get("html"));
		assertTrue(((String) obj.get("html")).contains(m.get("confStr.verifyFail")));
		assertTrue(((String) obj.get("html")).contains("unknown directive &quot;gzp&quot; in /h/temp/nginx.conf:3<br>"));
		assertEquals("gzp on;", stub.payload.nginxContent());
		assertEquals("nginx", stub.exe);
		assertEquals(dir, stub.dir);
	}

	@Test
	void checkDetailReportsTimeoutInsteadOfSyntaxFailure() {
		stub.next = new NginxTestResult(false, "nginx -t -c /h/temp/nginx.conf", "", true);
		Map<?, ?> obj = (Map<?, ?>) controller.checkDetail(null, "nginx", "", json("http {}")).getObj();
		assertEquals(Boolean.FALSE, obj.get("passed"));
		assertEquals(Boolean.TRUE, obj.get("timedOut"));
		assertTrue(((String) obj.get("html")).contains(m.get("confStr.verifyTimeout")));
		assertFalse(((String) obj.get("html")).contains(m.get("confStr.verifyFail")));
	}

	@Test
	void checkDetailReportsSuccess() {
		stub.next = new NginxTestResult(true, "nginx -t", "nginx: configuration file x test is successful");
		Map<?, ?> obj = (Map<?, ?>) controller.checkDetail(null, "nginx", "", json("http {}")).getObj();
		assertEquals(Boolean.TRUE, obj.get("passed"));
		assertTrue(((String) obj.get("html")).contains(m.get("confStr.verifySuccess")));
	}

	@Test
	void legacyCheckHtmlFormatIsPinned() {
		stub.next = new NginxTestResult(false, "nginx -t -c /h/temp/nginx.conf", "line1\nline2\n");
		assertEquals("<span class='blue'>nginx -t -c /h/temp/nginx.conf</span><br>" + m.get("confStr.verifyFail") + "<br>line1<br>line2<br>",
				controller.check(null, "nginx", "", json("x")).getObj());
		stub.next = new NginxTestResult(true, "nginx -t", "ok\n");
		assertEquals("<span class='blue'>nginx -t</span><br>" + m.get("confStr.verifySuccess") + "<br>ok<br>",
				controller.check(null, "nginx", "", json("x")).getObj());
	}

	@Test
	void legacyCheckStillAnswersSuccessTrueOnFailure() {
		stub.next = new NginxTestResult(false, "nginx -t", "boom");
		assertTrue(controller.check(null, "nginx", "", json("x")).isSuccess());
	}
}
