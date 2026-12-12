package com.cym.service.ai;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.model.Http;
import com.cym.service.NginxDocService;
import com.cym.service.NginxTestService;
import com.cym.service.OperateLogService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

class AiFixServiceTest {
	static List<String> pages = new ArrayList<>();

	static class FakeNginx extends NginxTestService {
		NginxTestResult next;
		int calls;

		@Override
		public NginxTestResult test(String exe, String dir, ConfPayload p) {
			calls++;
			return next;
		}
	}

	static class FakeClient extends OpenAiCompatClient {
		String reply;
		final List<List<ChatMessage>> calls = new ArrayList<>();

		@Override
		public String chat(AiSettings s, List<ChatMessage> messages, Integer maxTokens) {
			calls.add(messages);
			return reply;
		}
	}

	static class CountingDocs extends NginxDocService {
		int ensureCalls;

		@Override
		public synchronized void ensureLoaded() {
			ensureCalls++;
			super.ensureLoaded();
		}
	}

	InMemorySqlHelper sql;
	SettingService settings;
	AiSettingService aiSettings;
	FakeNginx nginx;
	FakeClient client;
	CountingDocs docs;
	AiFixService service;

	@BeforeAll
	static void loadPages() throws Exception {
		try (var paths = Files.list(Path.of("docs/nginxdocumentation"))) {
			for (Path p : paths.filter(x -> x.getFileName().toString().endsWith("page.md")).toList()) {
				pages.add(Files.readString(p));
			}
		}
	}

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		aiSettings = new AiSettingService();
		ReflectUtil.setFieldValue(aiSettings, "settingService", settings);
		OperateLogService logs = new OperateLogService();
		ReflectUtil.setFieldValue(logs, "sqlHelper", sql);
		ConfSourceService sources = new ConfSourceService();
		ReflectUtil.setFieldValue(sources, "sqlHelper", sql);
		ReflectUtil.setFieldValue(sources, "operateLogService", logs);
		nginx = new FakeNginx();
		client = new FakeClient();
		docs = new CountingDocs();
		docs.load(pages);
		service = new AiFixService();
		ReflectUtil.setFieldValue(service, "aiSettingService", aiSettings);
		ReflectUtil.setFieldValue(service, "settingService", settings);
		ReflectUtil.setFieldValue(service, "nginxTestService", nginx);
		ReflectUtil.setFieldValue(service, "nginxDocService", docs);
		ReflectUtil.setFieldValue(service, "confSourceService", sources);
		ReflectUtil.setFieldValue(service, "aiClient", client);
		aiSettings.save("http://ai.local/v1", "m", "sk-x", "", false);
		settings.set("nginxExe", "nginx");
		client.reply = "{\"explanation\":\"unknown\",\"original\":\"ai_e2e_broken on;\",\"replacement\":\"ai_e2e_fixed on;\"}";
	}

	private static ConfPayload main(String content) {
		return new ConfPayload(content, List.of(), List.of());
	}

	private void failsAt(String path, int line) {
		nginx.next = new NginxTestResult(false, "nginx -t", "nginx: [emerg] unknown directive \"ai_e2e_broken\" in " + path + ":" + line);
	}

	@Test
	void notConfiguredDoesNothing() {
		aiSettings.save("", "", "", "", true);
		AiException e = assertThrows(AiException.class, () -> service.fix(main("x"), false));
		assertEquals(AiException.Code.NOT_CONFIGURED, e.code());
		assertEquals(0, nginx.calls);
		assertEquals(0, docs.ensureCalls);
		assertTrue(client.calls.isEmpty());
	}

	@Test
	void missingNginxExecutable() {
		settings.set("nginxExe", "");
		assertEquals(AiException.Code.NGINX_NOT_SET, assertThrows(AiException.class, () -> service.fix(main("x"), false)).code());
		assertEquals(0, nginx.calls);
		assertEquals(0, docs.ensureCalls);
		assertTrue(client.calls.isEmpty());
	}

	@Test
	void nginxTimeoutIsReportedWithoutCallingAi() {
		nginx.next = new NginxTestResult(false, "nginx -t", "", true);
		assertEquals(AiException.Code.NGINX_TIMEOUT, assertThrows(AiException.class, () -> service.fix(main("x"), false)).code());
		assertTrue(client.calls.isEmpty());
	}

	@Test
	void passedCheckDoesNotCallAi() throws Exception {
		nginx.next = new NginxTestResult(true, "nginx -t", "test is successful");
		assertTrue(service.fix(main("x"), false).passed());
		assertTrue(client.calls.isEmpty());
	}

	@Test
	void mainFileErrorFindsTheUniqueSource() throws Exception {
		Http h = new Http("ai_e2e_broken", "on", 1L);
		h.setEnable(true);
		h.setUnit("");
		sql.insert(h);
		failsAt("/h/temp/nginx.conf", 2);
		FixOutcome o = service.fix(main("http {\n    ai_e2e_broken on;\n}\n"), false);
		assertFalse(o.passed());
		assertTrue(o.main());
		assertEquals("nginx.conf", o.file());
		assertEquals(2, o.line());
		assertEquals("ai_e2e_fixed on;", o.replacement());
		assertEquals(h.getId(), o.source().id());
		assertEquals(1, o.candidates().size());
		assertEquals(1, docs.ensureCalls);
		assertTrue(client.calls.get(0).get(1).content().contains("ai_e2e_broken on;"));
	}

	@Test
	void lineThatAlsoOccursInASubFileIsNotWrittenBack() throws Exception {
		Http h = new Http("ai_e2e_broken", "on", 1L);
		h.setEnable(true);
		h.setUnit("");
		sql.insert(h);
		failsAt("/h/temp/nginx.conf", 2);
		// 同一行在子檔又出現一次（例如程式產生的那一行），無法確定錯誤那一行就是這筆資料
		FixOutcome o = service.fix(new ConfPayload("http {\n    ai_e2e_broken on;\n    include conf.d/a.conf;\n}\n",
				List.of("server {\n  ai_e2e_broken   on;\n}\n"), List.of("a.conf")), false);
		assertNull(o.source());
		assertEquals(1, o.candidates().size());
		assertEquals(h.getId(), o.candidates().get(0).id());
	}

	@Test
	void lineRepeatedInTheMainFileIsNotWrittenBack() throws Exception {
		Http h = new Http("ai_e2e_broken", "on", 1L);
		h.setEnable(true);
		h.setUnit("");
		sql.insert(h);
		failsAt("/h/temp/nginx.conf", 2);
		FixOutcome o = service.fix(main("http {\n    ai_e2e_broken on;\n    server {\n        ai_e2e_broken on;\n    }\n}\n"), false);
		assertNull(o.source());
		assertEquals(1, o.candidates().size());
	}

	@Test
	void countsOccurrencesAcrossMainAndSubFiles() {
		ConfPayload p = new ConfPayload("a on;\n  b  x;\nb x;;\n", List.of("b x;\nb xy;\n", "c;\n"), List.of("1.conf", "2.conf"));
		assertEquals(3, AiFixService.occurrences(p, "b x;"));
		assertEquals(1, AiFixService.occurrences(p, "  a on;"));
		assertEquals(0, AiFixService.occurrences(p, "b"));
		assertEquals(0, AiFixService.occurrences(p, ""));
	}

	@Test
	void subFileErrorUsesTheSubFile() throws Exception {
		failsAt("/h/temp/conf.d/a.conf", 1);
		FixOutcome o = service.fix(new ConfPayload("include conf.d/a.conf;", List.of("ai_e2e_broken on;"), List.of("a.conf")), false);
		assertFalse(o.main());
		assertEquals("a.conf", o.file());
		assertEquals(1, o.line());
	}

	@Test
	void unlocatedErrorPlacesInTheMainFileOnly() throws Exception {
		nginx.next = new NginxTestResult(false, "nginx -t", "nginx: [emerg] something odd");
		FixOutcome o = service.fix(main("events {}\nai_e2e_broken on;\n"), false);
		assertTrue(o.main());
		assertEquals("nginx.conf", o.file());
		assertEquals(2, o.line());
		// 子檔不在提示詞範圍內，原文只出現在子檔時不採用
		AiException e = assertThrows(AiException.class,
				() -> service.fix(new ConfPayload("events {}", List.of("ai_e2e_broken on;"), List.of("a.conf")), false));
		assertEquals(AiException.Code.BAD_REPLY, e.code());
	}

	@Test
	void editModeSkipsSourceLookup() throws Exception {
		Http h = new Http("ai_e2e_broken", "on", 1L);
		h.setEnable(true);
		sql.insert(h);
		failsAt("/h/temp/nginx.conf", 1);
		FixOutcome o = service.fix(main("ai_e2e_broken on;"), true);
		assertNull(o.source());
		assertTrue(o.candidates().isEmpty());
	}

	@Test
	void unusableReplyIsBadReply() {
		failsAt("/h/temp/nginx.conf", 1);
		client.reply = "sorry";
		assertEquals(AiException.Code.BAD_REPLY, assertThrows(AiException.class, () -> service.fix(main("ai_e2e_broken on;"), false)).code());
	}
}
