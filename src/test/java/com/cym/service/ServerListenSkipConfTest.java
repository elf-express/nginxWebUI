package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;

import com.cym.ext.ConfExt;
import com.cym.ext.ConfFile;
import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

class ServerListenSkipConfTest {
	private InMemorySqlHelper sql;
	private ConfService conf;
	private final List<Server> servers = new ArrayList<>();

	@BeforeEach
	void setUp() {
		servers.clear();
		sql = new InMemorySqlHelper();
		conf = new ConfService();
		ReflectUtil.setFieldValue(conf, "sqlHelper", sql);
		UpstreamService upstreams = new UpstreamService();
		ReflectUtil.setFieldValue(upstreams, "sqlHelper", sql);
		ReflectUtil.setFieldValue(conf, "upstreamService", upstreams);
		ReflectUtil.setFieldValue(conf, "settingService", new SettingService() {
			@Override public String get(String key) { return null; }
		});
		ReflectUtil.setFieldValue(conf, "nginxService", new NginxService() {
			@Override public List<String> getEnabledModulePaths() { return List.of(); }
		});
		ReflectUtil.setFieldValue(conf, "serverService", new ServerService() {
			@Override public List<Server> getListByProxyType(String[] types) {
				return servers.stream().filter(s -> List.of(types).contains(String.valueOf(s.getProxyType()))).toList();
			}
			@Override public List<Location> getLocationByServerId(String serverId) { return List.of(); }
		});
		ReflectUtil.setFieldValue(conf, "paramService", new ParamService() {
			@Override public List<Param> getListByTypeId(String id, String type) { return List.of(); }
		});
		TemplateService templates = new TemplateService();
		ReflectUtil.setFieldValue(templates, "sqlHelper", sql);
		ReflectUtil.setFieldValue(conf, "templateService", templates);
		DenyAllowService denyAllow = new DenyAllowService();
		ReflectUtil.setFieldValue(denyAllow, "sqlHelper", sql);
		ReflectUtil.setFieldValue(conf, "denyAllowService", denyAllow);
	}

	private Server server(int type, String listen) {
		Server s = new Server();
		s.setId("s" + servers.size());
		s.setProxyType(type);
		s.setListen(listen);
		s.setProxyUpstreamId(type == 0 ? null : "u1");
		s.setEnable(true);
		s.setIpv6(0);
		s.setSsl(0);
		s.setHttp2(0);
		s.setDef(0);
		s.setProxyProtocol(0);
		sql.insertOrUpdate(s);
		servers.add(s);
		return s;
	}

	private void addUpstream() {
		Upstream u = new Upstream();
		u.setId("u1");
		u.setName("ssh");
		u.setProxyType(1);
		u.setTactics("");
		sql.insertOrUpdate(u);
	}

	private void lenientServers() {
		server(0, "80,");
		server(0, "0-10");
		server(0, "+80");
	}

	@Test
	void lenientListensUnchanged() {
		lenientServers();
		String output = conf.buildConf(false, false).getConf();
		assertEquals("""
			http {
			    include conf.d/allowlist_http.conf;
			    server {
			        listen 80;
			    }
			    server {
			        listen 0;
			        listen 1;
			        listen 2;
			        listen 3;
			        listen 4;
			        listen 5;
			        listen 6;
			        listen 7;
			        listen 8;
			        listen 9;
			        listen 10;
			    }
			    server {
			        listen 80;
			    }
			}""", output);
		assertTrue(servers.stream().allMatch(conf::listenValid));
	}

	private Server brokenRewrite(int type, String listen) {
		Server s = server(type, listen);
		s.setSsl(1);
		s.setRewrite(1);
		s.setIpv6(1);
		s.setRewriteListen("80:");
		return s;
	}

	private List<Server> mixedServers() {
		addUpstream();
		List<Server> invalid = List.of(server(0, "abc"), server(1, "abc"), server(2, "abc"),
				server(0, ""), brokenRewrite(0, "443"));
		server(0, "8080");
		server(1, "2222");
		return invalid;
	}

	private String comment(Server s) {
		return "# nginxWebUI: skipped reverse proxy id " + s.getId()
				+ " - its listen port cannot be generated, edit and save it again";
	}

	@Test
	void brokenServersSkippedOthersKept() {
		List<Server> invalid = mixedServers();
		ConfExt result = conf.buildConf(false, false);
		assertNotNull(result);
		String output = result.getConf();
		assertTrue(output.contains("listen 8080;"), output);
		assertTrue(output.contains("listen 2222;"), output);
		assertFalse(output.contains("listen 443"), output);
		assertFalse(output.contains("abc"), output);
		assertFalse(output.contains("80:"), output);
		List<String> skipped = output.lines().filter(line -> line.startsWith("# nginxWebUI: skipped")).toList();
		assertEquals(5, skipped.size(), output);
		for (Server s : invalid) {
			assertTrue(skipped.stream().anyMatch(line -> line.startsWith(comment(s))), output);
			assertTrue(output.indexOf(comment(s)) < output.indexOf("http {"), output);
		}
	}

	@Test
	void decomposedSkipsFiles() {
		mixedServers();
		ConfExt result = conf.buildConf(true, false);
		assertNotNull(result);
		// 白名單和 upstream 有各自的設定檔，只有兩個有效 server 會新增檔案。
		assertEquals(List.of("all.conf", "allowlist_http.conf", "tcp.2222.conf", "upstreams.ssh.conf"),
				result.getFileList().stream().map(ConfFile::getName).toList());
		assertFalse(result.getFileList().stream().anyMatch(file -> file.getConf().contains("abc")
				|| file.getConf().contains("listen 443")));
	}

	@Test
	void onlyBrokenHttpServerStillComments() {
		Server s = server(0, "abc");
		ConfExt result = conf.buildConf(false, false);
		assertNotNull(result);
		assertTrue(result.getConf().contains(comment(s)));
		assertFalse(result.getConf().contains("http {"));
	}

	@Test
	void tcpWithRewriteFlagsNotSkipped() {
		addUpstream();
		Server s = brokenRewrite(1, "2223");
		String output = conf.buildConf(false, false).getConf();
		assertTrue(output.contains("listen 2223 ssl;"), output);
		assertTrue(conf.listenValid(s));
	}

	@Test
	void existingUnicodePortsStillGenerate() {
		// Integer.parseInt 可讀取這些十進位數字，即使新資料的存檔規則只接受 ASCII。
		server(0, "８０");
		server(0, "٨٠");
		server(0, "1.2.3.4:８０");
		String output = conf.buildConf(false, false).getConf();
		assertEquals(2, output.lines().filter(line -> line.trim().equals("listen 80;")).count());
		assertTrue(output.contains("listen 1.2.3.4:80;"));
		assertTrue(servers.stream().allMatch(conf::listenValid));
	}

	@Test
	void listValidationDoesNotExpandLegacyRanges() {
		ConfService list = new ConfService() {
			@Override public List<Integer> processPort(String value) {
				return fail("列表讀取不應呼叫會展開所有埠的 processPort");
			}
		};
		assertFalse(list.listenValid(server(0, "1-2000000000")));
		assertFalse(list.listenValid(server(1, "2000000000-1")));
		assertTrue(list.listenValid(server(0, "1-4096")));
		assertFalse(list.listenValid(server(0, "1-2000000000,abc")));
		assertFalse(list.listenValid(server(1, "1-2147483648")));
	}

	private long listenLines(String output) {
		return output.lines().filter(line -> line.trim().startsWith("listen ")).count();
	}

	@Test
	void capBoundaryGeneratesOrSkips() {
		Server atCap = server(0, "1-4096");
		String output = conf.buildConf(false, false).getConf();
		assertEquals(4096, listenLines(output));
		assertTrue(conf.listenValid(atCap));

		setUp();
		Server reversed = server(0, "4096-1");
		output = conf.buildConf(false, false).getConf();
		assertEquals(4096, listenLines(output));
		assertEquals("listen 4096;", output.lines().filter(line -> line.trim().startsWith("listen ")).findFirst().get().trim());
		assertTrue(conf.listenValid(reversed));

		for (String over : new String[] { "1-4097", "4097-1" }) {
			setUp();
			Server s = server(0, over);
			output = conf.buildConf(false, false).getConf();
			assertTrue(output.contains(comment(s)), over);
			assertEquals(0, listenLines(output), over);
			assertFalse(conf.listenValid(s), over);
		}
	}

	@Test
	void ipv6DoublesLinesAtCap() {
		Server s = server(0, "1-4096");
		s.setIpv6(1);
		String output = conf.buildConf(false, false).getConf();
		assertEquals(8192, listenLines(output));
		assertFalse(output.contains("# nginxWebUI: skipped"));
	}

	@Test
	void outOfRangeAndEmptyListenSkipped() {
		for (String listen : new String[] { "70000", "," }) {
			setUp();
			Server s = server(0, listen);
			String output = conf.buildConf(false, false).getConf();
			assertTrue(output.contains(comment(s)), listen);
			assertEquals(0, listenLines(output), listen);
			assertFalse(conf.listenValid(s), listen);
		}
	}

	@Test
	void commaOnlyListenWithRedirectIsInvalid() {
		Server s = server(0, ",");
		s.setSsl(1);
		s.setRewrite(1);
		s.setRewriteListen("80");
		s.setIpv6(0);
		String output = conf.buildConf(false, false).getConf();
		assertTrue(output.contains(comment(s)), output);
		assertFalse(conf.listenValid(s));
	}

	@Test
	void hugeRangeSkippedOthersKept() {
		Server huge = server(0, "1-2000000000");
		server(0, "8080");
		String output = conf.buildConf(false, false).getConf();
		assertTrue(output.contains("listen 8080;"), output);
		assertTrue(output.contains(comment(huge)), output);
		assertEquals(1, output.lines().filter(line -> line.trim().equals("server {")).count(), output);
	}

	@Test
	void tcpOverCapSkipped() {
		addUpstream();
		Server s = server(1, "1-5000");
		String output = conf.buildConf(false, false).getConf();
		assertTrue(output.contains(comment(s)), output);
		assertFalse(output.contains("upstream not found"), output);
		assertFalse(output.contains("listen 5000"), output);
		assertFalse(conf.listenValid(s));
	}

	@Test
	void listenValidMatchesSkip() {
		mixedServers();
		brokenRewrite(1, "2223");
		lenientServers();
		server(0, null);
		server(0, "[::1]:8000");
		server(0, "127.0.0.1:abc");
		String output = conf.buildConf(false, false).getConf();
		for (Server s : servers) {
			assertEquals(!output.contains(comment(s)), conf.listenValid(s), s.getId());
		}
	}

	@Test
	void logAndCommentContainIdOnly() {
		Logger logger = (Logger) LoggerFactory.getLogger(ConfService.class);
		ListAppender<ILoggingEvent> capture = new ListAppender<>();
		capture.start();
		logger.addAppender(capture);
		try {
			Server s = server(0, "abc");
			String output = conf.buildConf(false, false).getConf();
			assertTrue(output.contains(comment(s)));
			assertFalse(output.contains("abc"));
			assertTrue(capture.list.stream().anyMatch(event -> event.getLevel() == Level.WARN
					&& event.getFormattedMessage().contains("id " + s.getId())));
			assertTrue(capture.list.stream().noneMatch(event -> event.getFormattedMessage().contains("abc")
					|| event.getThrowableProxy() != null));
		} finally {
			logger.detachAppender(capture);
			capture.stop();
		}
	}

	@Test
	void missingUpstreamWinsOverInvalidListen() {
		Server s = server(1, "abc");
		String output = conf.buildConf(false, false).getConf();
		assertEquals(1, output.lines().filter(line -> line.startsWith("# nginxWebUI: skipped TCP server")).count());
		assertFalse(output.contains(comment(s)));
	}
}
