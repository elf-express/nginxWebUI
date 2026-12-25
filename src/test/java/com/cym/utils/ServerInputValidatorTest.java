package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.function.Consumer;

import org.junit.jupiter.api.Test;

import com.cym.model.Location;
import com.cym.model.Server;

/** E-628：server／location 文字欄位規則的每個正反例。控制字元一律用跳脫寫法。 */
class ServerInputValidatorTest {

	private static String rep(char c, int n) {
		return String.valueOf(c).repeat(n);
	}

	private static Server server(Consumer<Server> c) {
		Server s = new Server();
		c.accept(s);
		return s;
	}

	private static Location location(Consumer<Location> c) {
		Location l = new Location();
		l.setPath("/");
		c.accept(l);
		return l;
	}

	private static String srv(Consumer<Server> c) {
		return ServerInputValidator.firstInvalidServerField(server(c), false);
	}

	private static String loc(Consumer<Location> c) {
		return ServerInputValidator.firstInvalidLocationField(location(c), false);
	}

	@Test
	void safeWordRules() {
		for (String ok : new String[] { "a", "$host", "$host:$server_port", "http://10.0.0.1:8080/", "http://up/${uri}/",
				"~^waf\\d+\\.test$", "^/api/(v1|v2)/", "/a\"b", "${a}${b_1}x" }) {
			assertTrue(ServerInputValidator.isSafeWord(ok), ok);
		}
		for (String bad : new String[] { null, "", "a b", "a\tb", "a\u0000b", "a\u007fb", "a;b", "\"a", "'a", "#a",
				"a\\", "http://up/${uri}", "a{1,3}b", "a}b", "${}x", "${a-b}x", "${${a}}x" }) {
			assertFalse(ServerInputValidator.isSafeWord(bad), String.valueOf(bad));
		}
	}

	@Test
	void quotedWordRules() {
		for (String ok : new String[] { "\"~^www\\d{1,3}\\.example\\.com$\"", "\"^/[0-9]{3}/\"", "'a{1}'", "\"a'b\"" }) {
			assertTrue(ServerInputValidator.isQuotedWord(ok), ok);
		}
		for (String bad : new String[] { null, "\"\"", "\"a'", "'a\"", "\"a\"b\"", "\"a b\"", "\"a;b\"", "\"a\\\"",
				"\"a\u0001b\"", "a\"b\"" }) {
			assertFalse(ServerInputValidator.isQuotedWord(bad), String.valueOf(bad));
		}
	}

	@Test
	void serverIdRule() {
		for (String ok : new String[] { "1", "aZ_-9", rep('a', 64) }) {
			assertTrue(ServerInputValidator.isValidServerId(ok), ok);
		}
		for (String bad : new String[] { null, "x y", rep('a', 65), "a.b", "abc\n" }) {
			assertFalse(ServerInputValidator.isValidServerId(bad), String.valueOf(bad));
		}
		assertNull(srv(s -> s.setId(null)));
		assertNull(srv(s -> s.setId("")));
		assertEquals("id", srv(s -> s.setId("x y")));
	}

	@Test
	void listenHostRule() {
		for (String ok : new String[] { null, "80", "*:80", "[::1]:8443", "my-host.example:80", "0.0.0.0:80-90",
				"[fe80::1%eth0]:80", rep('a', 253) + ":80" }) {
			assertTrue(ServerInputValidator.isValidListenHost(ok), String.valueOf(ok));
		}
		for (String bad : new String[] { "a b:80", "1.2.3.4; error_log /tmp/x:80", "a.com { } server {:80", "a;b:80",
				"[zz]:80", ":80", rep('a', 254) + ":80" }) {
			assertFalse(ServerInputValidator.isValidListenHost(bad), bad);
		}
		assertEquals("listen", srv(s -> s.setListen("  ")));
		assertEquals("listen", srv(s -> s.setListen("80\n81")));
	}

	@Test
	void serverNameRule() {
		for (String ok : new String[] { null, "", "   ", " a.test \t b.test", "waf-skip.test ~^waf\\d+\\.test$",
				"\"~^www\\d{1,3}\\.example\\.com$\"", "*.test" }) {
			assertNull(srv(s -> s.setServerName(ok)), String.valueOf(ok));
		}
		for (String bad : new String[] { "a.test; error_log /tmp/x", "a; b", "\"><img src=x onerror=alert(1)>",
				"~^www\\d{1,3}\\.example\\.com$", "a\u0000b" }) {
			assertEquals("serverName", srv(s -> s.setServerName(bad)), bad);
		}
	}

	@Test
	void rewriteListenRule() {
		for (String ok : new String[] { "abc", "[zz]:80", "" }) {
			assertNull(srv(s -> s.setRewriteListen(ok)), ok);
		}
		assertEquals("rewriteListen", srv(s -> s.setRewriteListen("80; x")));
		Server active = server(s -> {
			s.setProxyType(0);
			s.setSsl(1);
			s.setRewrite(1);
		});
		active.setRewriteListen("[zz]:80");
		assertEquals("rewriteListen", ServerInputValidator.firstInvalidServerField(active, true));
		for (String ok : new String[] { "80", "1.2.3.4:8080" }) {
			active.setRewriteListen(ok);
			assertNull(ServerInputValidator.firstInvalidServerField(active, true), ok);
		}

		assertTrue(ServerInputValidator.rewriteActive(server(s -> {
			s.setProxyType(0);
			s.setSsl(1);
			s.setRewrite(1);
		})));
		assertFalse(ServerInputValidator.rewriteActive(server(s -> {
			s.setProxyType(1);
			s.setSsl(1);
			s.setRewrite(1);
		})));
		assertFalse(ServerInputValidator.rewriteActive(server(s -> {
			s.setProxyType(0);
			s.setSsl(0);
			s.setRewrite(1);
		})));
		assertFalse(ServerInputValidator.rewriteActive(server(s -> {
			s.setProxyType(0);
			s.setSsl(1);
			s.setRewrite(0);
		})));
		assertFalse(ServerInputValidator.rewriteActive(server(s -> {
			s.setProxyType(null);
			s.setSsl(1);
			s.setRewrite(1);
		})));
		assertFalse(ServerInputValidator.rewriteActive(server(s -> {
			s.setProxyType(0);
			s.setSsl(null);
			s.setRewrite(1);
		})));
		assertFalse(ServerInputValidator.rewriteActive(server(s -> {
			s.setProxyType(0);
			s.setSsl(1);
			s.setRewrite(null);
		})));
		assertFalse(ServerInputValidator.rewriteActive(null));
	}

	@Test
	void protocolsRule() {
		for (String ok : new String[] { null, "", "TLSv1.2 TLSv1.3", "TLSv1.3 SSLv3" }) {
			assertNull(srv(s -> s.setProtocols(ok)), String.valueOf(ok));
		}
		for (String bad : new String[] { "TLSv1.2 TLSv9", "  ", "\n", "TLSv1.2  TLSv1.3", " TLSv1.2", "tlsv1.2" }) {
			assertEquals("protocols", srv(s -> s.setProtocols(bad)), bad);
		}
	}

	@Test
	void pemKeyRule() {
		for (String ok : new String[] { "/a/b.pem", "/a/x;y.pem" }) {
			assertNull(srv(s -> s.setPem(ok)), ok);
			assertNull(srv(s -> s.setKey(ok)), ok);
		}
		for (String bad : new String[] { "/a/{b}.pem", "  ", "a\u0001b" }) {
			assertEquals("pem", srv(s -> s.setPem(bad)), bad);
			assertEquals("key", srv(s -> s.setKey(bad)), bad);
		}
	}

	@Test
	void descrRule() {
		for (String ok : new String[] { null, "", rep('字', 1000), "第一行\r\n第二行", "a\tb", rep('字', 999) + "\r\n" }) {
			assertTrue(ServerInputValidator.isValidServerDescr(ok), String.valueOf(ok).length() + "");
		}
		for (String bad : new String[] { rep('字', 1001), "a\u0000b", "a\rb", "  " }) {
			assertFalse(ServerInputValidator.isValidServerDescr(bad), String.valueOf(bad).length() + "");
		}
	}

	@Test
	void serverFieldOrder() {
		Server s = new Server();
		s.setId("x y");
		s.setServerName("a;b");
		s.setListen("a b:80");
		s.setRewriteListen("a;b");
		s.setProtocols("bad");
		s.setPem("{");
		s.setKey("{");
		s.setDescr("  ");
		assertEquals("id", ServerInputValidator.firstInvalidServerField(s, false));
		s.setId("ok");
		assertEquals("serverName", ServerInputValidator.firstInvalidServerField(s, false));
		s.setServerName("a.test");
		assertEquals("listen", ServerInputValidator.firstInvalidServerField(s, false));
		s.setListen("80");
		assertEquals("rewriteListen", ServerInputValidator.firstInvalidServerField(s, false));
		s.setRewriteListen("80");
		assertEquals("protocols", ServerInputValidator.firstInvalidServerField(s, false));
		s.setProtocols("TLSv1.2");
		assertEquals("pem", ServerInputValidator.firstInvalidServerField(s, false));
		s.setPem("/a.pem");
		assertEquals("key", ServerInputValidator.firstInvalidServerField(s, false));
		s.setKey("/a.key");
		assertEquals("descr", ServerInputValidator.firstInvalidServerField(s, false));
		s.setDescr("ok");
		assertNull(ServerInputValidator.firstInvalidServerField(s, false));
	}

	@Test
	void locationPathRule() {
		for (String ok : new String[] { "/", "~ ^/api/(v1|v2)/", "~ \"^/[0-9]{3}/\"", "= /", "^~ /static/", "@fallback",
				" /a ", "~*   \\.(gif|jpg)$", "/a\"b", "/<x>" }) {
			assertNull(loc(l -> l.setPath(ok)), ok);
		}
		for (String bad : new String[] { null, "", "   ", "/ { } location /x", "~ ^/[0-9]{3}/", "/a\tb", "!~ /a", "= / x",
				"/a;b" }) {
			assertEquals("path", loc(l -> l.setPath(bad)), String.valueOf(bad));
		}
		assertEquals("path", ServerInputValidator.firstInvalidLocationField(null, false));
	}

	@Test
	void locationWordFields() {
		assertNull(loc(l -> l.setValue("http://up/${uri}/")));
		for (String bad : new String[] { "http://a; x", "http://up/${uri}", "  " }) {
			assertEquals("value", loc(l -> l.setValue(bad)), bad);
		}
		assertNull(loc(l -> l.setReturnUrl("https://a.test/")));
		assertEquals("returnUrl", loc(l -> l.setReturnUrl("https://a.test/}")));
		assertEquals("upstreamPath", loc(l -> l.setUpstreamPath("/app x")));
		assertNull(loc(l -> l.setHeaderHost("$host:$server_port")));
		assertEquals("headerHost", loc(l -> l.setHeaderHost("$host; x")));
		assertEquals("value", loc(l -> {
			l.setType(1);
			l.setValue("a;b");
		}));
	}

	@Test
	void locationEnumFields() {
		for (String ok : new String[] { null, "", "http", "https" }) {
			assertNull(loc(l -> l.setUpstreamType(ok)), String.valueOf(ok));
		}
		for (String bad : new String[] { "http://evil;#", "HTTP" }) {
			assertEquals("upstreamType", loc(l -> l.setUpstreamType(bad)), bad);
		}
		for (String ok : new String[] { "root", "alias" }) {
			assertNull(loc(l -> l.setRootType(ok)), ok);
		}
		assertEquals("rootType", loc(l -> l.setRootType("Root")));
	}

	@Test
	void locationRootRules() {
		assertNull(loc(l -> l.setRootPath("/www/a;b")));
		assertEquals("rootPath", loc(l -> l.setRootPath("/www/{a}")));
		assertEquals("rootPath", loc(l -> l.setRootPath("  ")));
		assertNull(loc(l -> l.setRootPage("index.html  index.htm")));
		for (String bad : new String[] { "index.html; x", "   ", "a{b" }) {
			assertEquals("rootPage", loc(l -> l.setRootPage(bad)), bad);
		}
	}

	@Test
	void locationFieldOrderAndDescr() {
		Location l = new Location();
		l.setPath("");
		l.setValue("a;b");
		l.setUpstreamType("x");
		l.setUpstreamPath("a b");
		l.setHeaderHost("a;b");
		l.setReturnUrl("a;b");
		l.setRootType("x");
		l.setRootPath("{");
		l.setRootPage("a;b");
		String[] expected = { "path", "value", "upstreamType", "upstreamPath", "headerHost", "returnUrl", "rootType",
				"rootPath", "rootPage" };
		for (String name : expected) {
			assertEquals(name, ServerInputValidator.firstInvalidLocationField(l, false));
			switch (name) {
			case "path": l.setPath("/"); break;
			case "value": l.setValue("ok"); break;
			case "upstreamType": l.setUpstreamType("http"); break;
			case "upstreamPath": l.setUpstreamPath("/ok"); break;
			case "headerHost": l.setHeaderHost("$host"); break;
			case "returnUrl": l.setReturnUrl("http://ok"); break;
			case "rootType": l.setRootType("root"); break;
			case "rootPath": l.setRootPath("/www"); break;
			default: l.setRootPage("index.html"); break;
			}
		}
		assertNull(ServerInputValidator.firstInvalidLocationField(l, false));
		l.setDescr(rep('字', 1001));
		assertNull(ServerInputValidator.firstInvalidLocationField(l, false));
		assertEquals("descr", ServerInputValidator.firstInvalidLocationField(l, true));
	}

	@Test
	void lengthLimit() {
		assertNull(loc(l -> l.setValue(rep('a', 4096))));
		assertEquals("value", loc(l -> l.setValue(rep('a', 4097))));
		assertNull(loc(l -> l.setRootPath(rep('a', 4096))));
		assertEquals("rootPath", loc(l -> l.setRootPath(rep('a', 4097))));
		assertNull(srv(s -> s.setPem(rep('a', 4096))));
		assertEquals("pem", srv(s -> s.setPem(rep('a', 4097))));
		assertNull(loc(l -> l.setPath(rep('a', 4096))));
		assertEquals("path", loc(l -> l.setPath(rep('a', 4097))));
		// serverName 以正規化後的長度計
		String padded = rep('a', 4096) + rep(' ', 10);
		assertNull(srv(s -> s.setServerName(padded)));
		assertEquals("serverName", srv(s -> s.setServerName(rep('a', 4097))));
	}

	@Test
	void inputIsNotMutated() {
		Server s = new Server();
		s.setServerName("  a.test   b.test ");
		s.setDescr("x\r\ny");
		Location l = new Location();
		l.setPath("  /a  ");
		l.setDescr("x\r\ny");
		ServerInputValidator.firstInvalidServerField(s, false);
		ServerInputValidator.firstInvalidLocationField(l, true);
		assertEquals("  a.test   b.test ", s.getServerName());
		assertEquals("x\r\ny", s.getDescr());
		assertEquals("  /a  ", l.getPath());
		assertEquals("x\r\ny", l.getDescr());
	}
}
