package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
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
		s.setRewrite(0);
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
		assertEquals(comment(servers.get(1)) + ";\n" + """
			http {
			    include conf.d/allowlist_http.conf;
			    server {
			        listen 80;
			    }
			    server {
			        listen 80;
			    }
			}""", output);
		assertEquals(List.of(true, false, true), servers.stream().map(conf::listenValid).toList());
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

	// ---- E-644: redirect port rule and port 0 ----

	/** Both columns of the rule table generate the site. */
	private static final String[] ALWAYS = { "80", "00080", "80-90", "127.0.0.1:80", "[::1]:80", "*:80", "localhost:80",
			"80 default_server" };
	/** Generated only without IPv6: there is no port to listen on for [::]. */
	private static final String[] IPV4_ONLY = { "127.0.0.1", "*", "localhost", "[::1]", "unix:/tmp/x.sock" };
	private static final String[] NEVER = { "65536", "0", "0-10", "+80", "\uFF18\uFF10", "80,", "80,81", "90-80", "80-", "80:",
			"127.0.0.1:65536", "[::1]:0", "abc", "::1", ":80", "a:b:80", "[zz]:80", "[]:80", "[::1]:80:80", "999.1.1.1",
			"unix:", "   ", "127.1", "\"80\"", "000080" };

	private Server redirect(String rewriteListen, int ipv6) {
		Server s = server(0, "443");
		s.setSsl(1);
		s.setRewrite(1);
		s.setRewriteListen(rewriteListen);
		s.setIpv6(ipv6);
		return s;
	}

	private String build() {
		ConfExt result = conf.buildConf(false, false);
		assertNotNull(result);
		return result.getConf();
	}

	private static long lines(String output, String text) {
		return output.lines().filter(line -> line.trim().equals(text)).count();
	}

	private void assertRedirect(String rewriteListen, int ipv6, boolean generated) {
		setUp();
		Server a = redirect(rewriteListen, ipv6);
		Server b = server(0, "8081");
		String output = build();
		String at = "[" + rewriteListen + "] ipv6=" + ipv6 + "\n" + output;
		assertEquals(generated, conf.listenValid(a), at);
		assertTrue(conf.listenValid(b), at);
		assertEquals(1, lines(output, "listen 8081;"), at);
		assertEquals(generated ? 0 : 1, output.lines().filter(line -> line.startsWith(comment(a))).count(), at);
		assertEquals(generated ? 1 : 0, lines(output, "listen 443 ssl;"), at);
		assertEquals(generated ? 1 : 0, lines(output, "listen " + rewriteListen + ";"), at);
		assertEquals(generated ? 2 : 1, lines(output, "server {"), at);
		// one [::] line for 443 and one for the redirect port
		assertEquals(generated && ipv6 == 1 ? 2 : 0, output.lines().filter(line -> line.trim().startsWith("listen [::]:")).count(), at);
	}

	@Test
	void badRewritePortSkipsOnlyItself() {
		Server a = redirect("65536", 0);
		Server b = server(0, "8081");
		String output = build();
		assertEquals(1, lines(output, "listen 8081;"), output);
		assertTrue(output.contains(comment(a)), output);
		assertFalse(output.contains("listen 443"), output);
		assertFalse(output.contains("65536"), output);
		assertEquals(1, lines(output, "server {"), output);
		assertFalse(conf.listenValid(a));
		assertTrue(conf.listenValid(b));

		a.setRewriteListen("80");
		output = build();
		assertEquals(1, lines(output, "listen 443 ssl;"), output);
		assertEquals(1, lines(output, "listen 8081;"), output);
		assertFalse(output.contains("# nginxWebUI: skipped"), output);
	}

	@Test
	void invalidRewriteListenFollowsTheTable() {
		for (String value : NEVER) {
			assertRedirect(value, 0, false);
			assertRedirect(value, 1, false);
		}
		for (String value : IPV4_ONLY) {
			assertRedirect(value, 1, false);
		}
	}

	@Test
	void goodRewriteListenKeepsExactLine() {
		for (String value : ALWAYS) {
			assertRedirect(value, 0, true);
			assertRedirect(value, 1, true);
		}
		for (String value : IPV4_ONLY) {
			assertRedirect(value, 0, true);
		}
		for (int ipv6 = 0; ipv6 < 2; ipv6++) {
			setUp();
			Server a = redirect("", ipv6);
			String output = build();
			assertTrue(conf.listenValid(a), output);
			assertEquals(1 + ipv6, listenLines(output), output);
		}
	}

	/** E-846：存檔會放行的轉址埠寫法。 */
	static Stream<Arguments> savedRewriteListenValues() {
		return Stream.concat(Stream.of("80", "80-90", "80-80", "127.0.0.1:80", "[::1]:80-90")
				.flatMap(value -> Stream.of(Arguments.of(value, 0), Arguments.of(value, 1))), Stream.of(Arguments.of("unix:80", 0)));
	}

	@ParameterizedTest
	@MethodSource("savedRewriteListenValues")
	void savedRewriteListenValuesAreGenerated(String rewriteListen, int ipv6) {
		assertRedirect(rewriteListen, ipv6, true);
	}

	@Test
	void rewriteListenIgnoredWhenNotActive() {
		Server off = redirect("65536", 0);
		off.setRewrite(0);
		Server plain = redirect("65536", 0);
		plain.setSsl(0);
		addUpstream();
		Server tcp = server(1, "2222");
		tcp.setSsl(1);
		tcp.setRewrite(1);
		tcp.setRewriteListen("65536");
		String output = build();
		assertEquals(1, lines(output, "listen 443 ssl;"), output);
		assertEquals(1, lines(output, "listen 443;"), output);
		assertEquals(1, lines(output, "listen 2222 ssl;"), output);
		assertFalse(output.contains("65536"), output);
		assertFalse(output.contains("# nginxWebUI: skipped"), output);
		assertTrue(servers.stream().allMatch(conf::listenValid));
	}

	@Test
	void listenValidIgnoresRewriteWhenFlagsNull() {
		Server s = redirect("65536", 0);
		s.setProxyType(null);
		assertTrue(conf.listenValid(s));
		s.setProxyType(0);
		s.setSsl(null);
		assertTrue(conf.listenValid(s));
		s.setSsl(1);
		s.setRewrite(null);
		assertTrue(conf.listenValid(s));
		s.setRewrite(1);
		s.setRewriteListen(null);
		assertTrue(conf.listenValid(s));
	}

	@Test
	void onlyBrokenRedirectServerStillComments() {
		Server a = redirect("65536", 0);
		String output = build();
		assertTrue(output.contains(comment(a)), output);
		assertFalse(output.contains("http {"), output);
	}

	@Test
	void brokenRedirectServerHasNoFile() {
		redirect("65536", 0).setServerName("bad.test");
		server(0, "8081").setServerName("good.test");
		server(0, "0-10").setServerName("zero.test");
		ConfExt result = conf.buildConf(true, false);
		assertNotNull(result);
		List<String> names = result.getFileList().stream().map(ConfFile::getName).toList();
		assertTrue(names.stream().anyMatch(name -> name.contains("good.test")), names.toString());
		assertFalse(names.stream().anyMatch(name -> name.contains("bad.test") || name.contains("zero.test")), names.toString());
		assertFalse(result.getFileList().stream().anyMatch(file -> file.getConf().contains("65536") || file.getConf().contains("listen 443")
				|| file.getConf().contains("listen 0;")));
	}

	@Test
	void missingPortWithAndWithoutIpv6SkipsBoth() {
		Server without = redirect("80:", 0);
		Server with = redirect("80:", 1);
		server(0, "8081");
		String output = build();
		assertTrue(output.contains(comment(without)), output);
		assertTrue(output.contains(comment(with)), output);
		assertEquals(1, lines(output, "listen 8081;"), output);
		assertFalse(conf.listenValid(without));
		assertFalse(conf.listenValid(with));
	}

	@Test
	void portZeroSkipsOnlyItself() {
		addUpstream();
		Server zero = server(0, "0");
		Server mixed = server(0, "80,0");
		Server tcp = server(1, "0");
		Server range = server(0, "1-10");
		String output = build();
		for (Server s : List.of(zero, mixed, tcp)) {
			assertTrue(output.contains(comment(s)), output);
			assertFalse(conf.listenValid(s), s.getListen());
		}
		assertTrue(conf.listenValid(range));
		assertEquals(10, listenLines(output), output);
		assertFalse(output.contains("listen 0;"), output);
	}
}
