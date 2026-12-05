package com.cym.service.ai;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Basic;
import com.cym.model.Http;
import com.cym.model.Location;
import com.cym.model.OperateLog;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.model.Upstream;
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

	private Server server(boolean enable) {
		Server s = new Server();
		s.setEnable(enable);
		sql.insert(s);
		return s;
	}

	private Location location(String serverId, int enable) {
		Location l = new Location();
		l.setServerId(serverId);
		l.setEnable(enable);
		sql.insert(l);
		return l;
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
	void uniqueRowIsNotWritableUnlessTheLineOccursExactlyOnce() {
		Http h = http("ai_e2e_broken", "on", "", true);
		Located twice = service.locate("ai_e2e_broken on;", "ai_e2e_fixed on;", 2);
		assertNull(twice.source());
		assertEquals(1, twice.candidates().size());
		assertNull(service.locate("ai_e2e_broken on;", "ai_e2e_fixed on;", 0).source());
		assertEquals(h.getId(), service.locate("ai_e2e_broken on;", "ai_e2e_fixed on;", 1).source().id());
	}

	@Test
	void candidatesLoadOwnersOnceInsteadOfPerParam() {
		int[] byId = { 0 };
		InMemorySqlHelper counting = new InMemorySqlHelper() {
			@Override
			public <T> T findById(String id, Class<T> type) {
				byId[0]++;
				return super.findById(id, type);
			}
		};
		ReflectUtil.setFieldValue(service, "sqlHelper", counting);
		sql = counting;
		Server on = server(true);
		Location loc = location(on.getId(), 1);
		for (int i = 0; i < 5; i++) {
			param("p" + i, "on", on.getId(), null);
			Param lp = param("l" + i, "on", null, null);
			lp.setLocationId(loc.getId());
			sql.updateById(lp);
		}
		Upstream u = new Upstream();
		sql.insert(u);
		Param up = param("keepalive", "8", null, null);
		up.setUpstreamId(u.getId());
		sql.updateById(up);
		byId[0] = 0;
		assertEquals(11, service.candidates().size());
		assertEquals(0, byId[0]);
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
		Server srv = server(true);
		Param p = param("gzp", "on;", srv.getId(), null);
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

	@Test
	void paramsUnderNonEmittedOwnersAreNotCandidates() {
		Server off = server(false);
		param("gzip", "on", off.getId(), null);
		Server on = server(true);
		Location locOff = location(on.getId(), 0);
		Param lp = param("gzip", "on", null, null);
		lp.setLocationId(locOff.getId());
		sql.updateById(lp);
		Location locOfOff = location(off.getId(), 1);
		Param lp2 = param("gzip", "on", null, null);
		lp2.setLocationId(locOfOff.getId());
		sql.updateById(lp2);
		param("gzip", "on", "missing", null);
		Param up = param("gzip", "on", null, null);
		up.setUpstreamId("missingUpstream");
		sql.updateById(up);
		Param orphanLoc = param("gzip", "on", null, null);
		orphanLoc.setLocationId("missingLoc");
		sql.updateById(orphanLoc);
		assertTrue(service.locate("gzip on;", "gzip off;").candidates().isEmpty());
	}

	@Test
	void paramsUnderEmittedOwnersAreCandidates() {
		Server on = server(true);
		Location loc = location(on.getId(), 1);
		Param lp = param("gzip", "on", null, null);
		lp.setLocationId(loc.getId());
		sql.updateById(lp);
		Upstream u = new Upstream();
		sql.insert(u);
		Param up = param("keepalive", "8", null, null);
		up.setUpstreamId(u.getId());
		sql.updateById(up);
		assertEquals("location", service.locate("gzip on;", "gzip off;").source().scope());
		assertEquals("upstream", service.locate("keepalive 8;", "keepalive 9;").source().scope());
	}

	@Test
	void geoipAsnMapHttpRowIsNotACandidate() {
		http("map", "$geoip2_data_asn $x { default 1; }", "", true);
		assertTrue(service.locate("map $geoip2_data_asn $x { default 1; }", "map $a $b").candidates().isEmpty());
	}

	@Test
	void applyRefusesRowsThatAreNotEmitted() {
		Http disabled = http("x_dir", "on", "", false);
		assertEquals(AiException.Code.NOT_WRITABLE, assertThrows(AiException.class, () -> service.apply("http", disabled.getId(), "x_dir on;", "x_dir off;", "a")).code());
		Http geo = http("map", "$geoip2_data_asn $x", "", true);
		assertEquals(AiException.Code.NOT_WRITABLE, assertThrows(AiException.class, () -> service.apply("http", geo.getId(), "map $geoip2_data_asn $x;", "map $a $b;", "a")).code());
		Basic lm = new Basic("load_module", "modules/a.so", 1L);
		sql.insert(lm);
		assertEquals(AiException.Code.NOT_WRITABLE, assertThrows(AiException.class, () -> service.apply("basic", lm.getId(), "load_module modules/a.so;", "load_module modules/b.so;", "a")).code());
		Server off = server(false);
		Param p = param("gzip", "on", off.getId(), null);
		assertEquals(AiException.Code.NOT_WRITABLE, assertThrows(AiException.class, () -> service.apply("param", p.getId(), "gzip on;", "gzip off;", "a")).code());
		assertEquals("x_dir", sql.findById(disabled.getId(), Http.class).getName());
		assertEquals("gzip", sql.findById(p.getId(), Param.class).getName());
		assertTrue(sql.findAll(OperateLog.class).isEmpty());
	}

	@Test
	void applyWritesBasicAndServerParam() throws Exception {
		Basic b = new Basic("worker_processes", "auto", 1L);
		sql.insert(b);
		service.apply("basic", b.getId(), "worker_processes auto;", "worker_processes 2;", "admin");
		Basic bAfter = sql.findById(b.getId(), Basic.class);
		assertEquals("worker_processes", bAfter.getName());
		assertEquals("2", bAfter.getValue());
		assertEquals(Long.valueOf(1L), bAfter.getSeq());

		Server srv = server(true);
		Param p = param("gzp", "on;", srv.getId(), null);
		service.apply("param", p.getId(), "gzp on;", "gzip on;", "admin");
		Param pAfter = sql.findById(p.getId(), Param.class);
		assertEquals("gzip", pAfter.getName());
		assertEquals("on", pAfter.getValue());
		assertEquals(srv.getId(), pAfter.getServerId());
		assertNull(pAfter.getTemplateId());

		java.util.List<OperateLog> logs = sql.findAll(OperateLog.class);
		assertEquals(2, logs.size());
		assertEquals("[AI] basic " + b.getId() + ": worker_processes auto", logs.get(0).getBeforeConf());
		assertEquals("[AI] basic " + b.getId() + ": worker_processes 2", logs.get(0).getAfterConf());
		assertEquals("[AI] param " + p.getId() + ": gzp on", logs.get(1).getBeforeConf());
		assertEquals("[AI] param " + p.getId() + ": gzip on", logs.get(1).getAfterConf());
	}

	@Test
	void paramUnderBlockModeUpstreamIsNotEmitted() {
		Upstream u = new Upstream();
		u.setConfigMode("block");
		sql.insert(u);
		Param p = param("keepalive", "8", null, null);
		p.setUpstreamId(u.getId());
		sql.updateById(p);
		assertTrue(service.locate("keepalive 8;", "keepalive 9;").candidates().isEmpty());
		assertEquals(AiException.Code.NOT_WRITABLE, assertThrows(AiException.class, () -> service.apply("param", p.getId(), "keepalive 8;", "keepalive 9;", "a")).code());
		assertEquals("8", sql.findById(p.getId(), Param.class).getValue());
		assertTrue(sql.findAll(OperateLog.class).isEmpty());
	}
}
