package com.cym.service.ai;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Basic;
import com.cym.model.Http;
import com.cym.model.OperateLog;
import com.cym.model.Param;
import com.cym.service.OperateLogService;
import com.cym.service.ai.ConfSourceService.Located;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

class ConfSourceServiceTest {
	InMemorySqlHelper sql;
	ConfSourceService service;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		OperateLogService logs = new OperateLogService();
		ReflectUtil.setFieldValue(logs, "sqlHelper", sql);
		service = new ConfSourceService();
		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
		ReflectUtil.setFieldValue(service, "operateLogService", logs);
	}

	private Http http(String name, String value, String unit, boolean enable) {
		Http h = new Http(name, value, 1L);
		h.setUnit(unit);
		h.setEnable(enable);
		sql.insert(h);
		return h;
	}

	private Param param(String name, String value, String serverId, String templateId) {
		Param p = new Param();
		p.setName(name);
		p.setValue(value);
		p.setServerId(serverId);
		p.setTemplateId(templateId);
		sql.insert(p);
		return p;
	}

	@Test
	void normalizeAndSplit() {
		assertEquals("gzip on", ConfSourceService.normalize("  gzip   on;; "));
		assertArrayEquals(new String[] { "gzip", "on" }, ConfSourceService.splitDirective("gzip on;"));
		assertArrayEquals(new String[] { "add_header", "X-A \"1 2\"" }, ConfSourceService.splitDirective("add_header X-A \"1 2\";"));
		assertNull(ConfSourceService.splitDirective("location / {"));
		assertNull(ConfSourceService.splitDirective("a b;\nc d;"));
		assertNull(ConfSourceService.splitDirective("a b; c d;"));
		assertNull(ConfSourceService.splitDirective("on;"));
		assertNull(ConfSourceService.splitDirective(""));
	}

	@Test
	void uniqueHttpRowIsWritable() {
		Http h = http("ai_e2e_broken", "on", "", true);
		Located l = service.locate("    ai_e2e_broken  on;", "ai_e2e_fixed on;");
		assertEquals(h.getId(), l.source().id());
		assertEquals("http", l.source().scope());
		assertEquals("/adminPage/http", l.source().page());
		assertEquals(1, l.candidates().size());
	}

	@Test
	void duplicatesAreCandidatesOnly() {
		sql.insert(new Basic("worker_processes", "auto", 1L));
		http("worker_processes", "auto", "", true);
		Located l = service.locate("worker_processes auto;", "worker_processes 2;");
		assertNull(l.source());
		assertEquals(2, l.candidates().size());
	}

	@Test
	void httpWithUnitIsNotWritable() {
		http("client_max_body_size", "10m", "m", true);
		Located l = service.locate("client_max_body_size 10m;", "client_max_body_size 20m;");
		assertNull(l.source());
		assertFalse(l.candidates().get(0).writable());
	}

	@Test
	void templateParamIsListedButNotWritable() {
		param("gzip", "on", null, "tpl1");
		Located l = service.locate("gzip on;", "gzip off;");
		assertNull(l.source());
		assertEquals("template", l.candidates().get(0).scope());
		assertEquals("/adminPage/template", l.candidates().get(0).page());
	}

	@Test
	void serverParamIsWritable() {
		Param p = param("gzp", "on;", "srv1", null);
		Located l = service.locate("gzp on;", "gzip on;");
		assertEquals(p.getId(), l.source().id());
		assertEquals("server", l.source().scope());
		assertEquals("/adminPage/server", l.source().page());
	}

	@Test
	void multiLineReplacementIsNotWritable() {
		http("x_dir", "on", "", true);
		Located l = service.locate("x_dir on;", "x_dir on;\ny_dir off;");
		assertNull(l.source());
		assertEquals(1, l.candidates().size());
	}

	@Test
	void disabledHttpAndLoadModuleAreIgnored() {
		http("gzip", "on", "", false);
		sql.insert(new Basic("load_module", "modules/a.so", 1L));
		assertTrue(service.locate("gzip on;", "gzip off;").candidates().isEmpty());
		assertTrue(service.locate("load_module modules/a.so;", "load_module modules/b.so;").candidates().isEmpty());
	}

	@Test
	void applyWritesNameAndValueAndLogs() throws Exception {
		Http h = http("ai_e2e_broken", "on", "", true);
		service.apply("http", h.getId(), "ai_e2e_broken on;", "ai_e2e_fixed on;", "admin");
		Http after = sql.findById(h.getId(), Http.class);
		assertEquals("ai_e2e_fixed", after.getName());
		assertEquals("on", after.getValue());
		OperateLog log = sql.findAll(OperateLog.class).get(0);
		assertEquals("admin", log.getAdminName());
		assertTrue(log.getBeforeConf().contains("ai_e2e_broken on"));
		assertTrue(log.getAfterConf().contains("ai_e2e_fixed on"));
	}

	@Test
	void applyRefusesWhenTheRowChanged() {
		Http h = http("ai_e2e_broken", "off", "", true);
		AiException e = assertThrows(AiException.class, () -> service.apply("http", h.getId(), "ai_e2e_broken on;", "ai_e2e_fixed on;", "admin"));
		assertEquals(AiException.Code.SOURCE_CHANGED, e.code());
		assertEquals("ai_e2e_broken", sql.findById(h.getId(), Http.class).getName());
		assertTrue(sql.findAll(OperateLog.class).isEmpty());
		assertEquals(AiException.Code.SOURCE_CHANGED,
				assertThrows(AiException.class, () -> service.apply("http", "missing", "a b;", "a c;", "admin")).code());
	}

	@Test
	void applyRefusesWhatCannotBeWrittenBack() {
		Param p = param("gzip", "on", null, "tpl1");
		assertEquals(AiException.Code.NOT_WRITABLE, assertThrows(AiException.class, () -> service.apply("param", p.getId(), "gzip on;", "gzip off;", "a")).code());
		assertEquals(AiException.Code.NOT_WRITABLE, assertThrows(AiException.class, () -> service.apply("stream", "1", "a b;", "a c;", "a")).code());
		Http h = http("x_dir", "on", "", true);
		assertEquals(AiException.Code.NOT_WRITABLE, assertThrows(AiException.class, () -> service.apply("http", h.getId(), "x_dir on;", "", "a")).code());
	}
}
