package com.cym.utils;

import static com.cym.utils.ServerPackValidator.*;
import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Properties;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.ext.AsycPack;
import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.utils.UpstreamPackValidator.Rejection;

import cn.hutool.json.JSONUtil;

/** E-644: whole-package check of serverList and locationList before anything is written. */
class ServerPackValidatorTest {
	private static final String SERVERS = "serverList";
	private static final String LOCATIONS = "locationList";
	private static final String SERVER = "{\"id\":\"1001\",\"serverName\":\"a.test\",\"listen\":\"80\"}";
	private static final String LOCATION = "{\"id\":\"2001\",\"serverId\":\"1001\",\"path\":\"/\",\"value\":\"http://10.0.0.1:80\"}";

	@TempDir
	Path temp;

	private String home() {
		return temp.toString().replace('\\', '/') + "/";
	}

	private static String pack(String servers, String locations) {
		return "{\"serverList\":[" + servers + "],\"locationList\":[" + locations + "]}";
	}

	/** A server row with the given extra JSON members (no serverName or listen of its own unless given). */
	private static String server(String members) {
		return "{\"id\":\"1001\"," + members + "}";
	}

	private static String location(String members) {
		return "{\"id\":\"2001\",\"path\":\"/\"," + members + "}";
	}

	private Rejection raw(String json) {
		var object = JSONUtil.parseObj(json);
		String before = object.toString();
		var result = checkRaw(object);
		assertEquals(before, object.toString(), "checkRaw must not change its input");
		return result;
	}

	/** checkRaw then toBean; the bound lists keep the length and order of the raw arrays. */
	private AsycPack bind(String json) {
		var object = JSONUtil.parseObj(json);
		assertNull(checkRaw(object), json);
		var pack = JSONUtil.toBean(object, AsycPack.class);
		if (pack.getServerList() != null) {
			var servers = object.getJSONArray(SERVERS);
			assertEquals(servers.size(), pack.getServerList().size());
			for (int i = 0; i < servers.size(); i++) {
				if (pack.getServerList().get(i) != null) {
					assertEquals(servers.getJSONObject(i).getStr("id"), pack.getServerList().get(i).getId());
				}
			}
			var locations = object.getJSONArray(LOCATIONS);
			assertEquals(locations.size(), pack.getLocationList().size());
			for (int i = 0; i < locations.size(); i++) {
				assertEquals(locations.getJSONObject(i).getStr("id"), pack.getLocationList().get(i).getId());
			}
		}
		return pack;
	}

	/** checkRaw, toBean, checkBeans; tidying twice must equal tidying once, whatever the verdict. */
	private Rejection check(AsycPack pack) {
		var result = checkBeans(home(), pack);
		String once = JSONUtil.toJsonStr(pack);
		assertEquals(result, checkBeans(home(), pack));
		assertEquals(once, JSONUtil.toJsonStr(pack), "tidying must be idempotent");
		if (pack.getServerList() != null) {
			for (Server server : pack.getServerList()) {
				if (server != null && server.getServerName() != null && result == null) {
					assertEquals(server.getServerName(), ConfValueUtils.normalizeServerName(server.getServerName()));
				}
			}
		}
		return result;
	}

	private AsycPack accepted(String servers, String locations) {
		var pack = bind(pack(servers, locations));
		assertNull(check(pack), servers + locations);
		return pack;
	}

	private Server acceptedServer(String members) {
		return accepted(server(members), "").getServerList().get(0);
	}

	private Location acceptedLocation(String members) {
		return accepted(SERVER, location(members)).getLocationList().get(0);
	}

	private void rejected(Rejection expected, String servers, String locations) {
		assertEquals(expected, check(bind(pack(servers, locations))), servers + locations);
	}

	private void rejectedServer(String field, String members) {
		rejected(new Rejection(SERVERS, 1, field), server(members), "");
	}

	private void rejectedLocation(String field, String members) {
		rejected(new Rejection(LOCATIONS, 1, field), SERVER, location(members));
	}

	// ---- structure ----

	@Test
	void topLevelAliasesAreRejectedFirst() {
		var servers = new Rejection(SERVERS, null, null);
		var locations = new Rejection(LOCATIONS, null, null);
		assertEquals(servers, raw("{\"server_list\":[{\"id\":\"9\",\"listen\":\"81\"}],\"locationList\":[]}"));
		assertEquals(servers, raw("{\"SERVER_LIST\":[]}"));
		assertEquals(locations, raw("{\"location_list\":[]}"));
		assertEquals(servers, raw("{\"serverList\":[],\"locationList\":[],\"server_list\":[]}"));
		assertEquals(locations, raw("{\"serverList\":[],\"locationList\":[],\"location_list\":[]}"));
		// before any other finding of the same package
		assertEquals(locations, raw("{\"serverList\":5,\"location_list\":[]}"));
		assertNull(raw("{\"basic_list\":[],\"upstream_list\":[],\"foo\":1}"));
	}

	@Test
	void serverListMustBeAnArray() {
		for (String value : new String[] {"\"\"", "\"[]\"", "{\"id\":\"1\"}", "5", "true"}) {
			assertEquals(new Rejection(SERVERS, null, null), raw("{\"serverList\":" + value + ",\"locationList\":[]}"), value);
		}
	}

	@Test
	void locationListMustComeWithServerList() {
		var bad = new Rejection(LOCATIONS, null, null);
		assertEquals(bad, raw("{\"serverList\":[]}"));
		assertEquals(bad, raw("{\"serverList\":[" + SERVER + "]}"));
		for (String value : new String[] {"null", "\"\"", "\"[]\"", "{}", "5"}) {
			assertEquals(bad, raw("{\"serverList\":[1],\"locationList\":" + value + "}"), value);
		}
	}

	@Test
	void nothingIsCheckedWithoutServerList() {
		for (String prefix : new String[] {"", "\"serverList\":null,"}) {
			var object = JSONUtil.parseObj("{" + prefix + "\"locationList\":[{\"path\":\"/ {\"},null,1]}");
			assertNull(checkRaw(object));
		}
		var pack = bind("{\"locationList\":[{\"path\":\"/ { \"}]}");
		assertNull(checkBeans(home(), pack));
		assertEquals("/ { ", pack.getLocationList().get(0).getPath());
	}

	@Test
	void serverRowsMustBeObjectsButNullIsLeftToTheFileGuard() {
		for (String value : new String[] {"\"\"", "1", "\"x\"", "[1]", "[]", "true"}) {
			assertEquals(new Rejection(SERVERS, 2, "id"), raw(pack(SERVER + "," + value, "")), value);
			assertEquals(new Rejection(SERVERS, 1, "id"), raw(pack(value, LOCATION)), value);
		}
		assertNull(raw(pack("null", "")));
		assertNull(raw(pack(SERVER + ",null", LOCATION)));
	}

	@Test
	void locationRowsMustBeObjects() {
		for (String value : new String[] {"null", "\"\"", "1", "[1]"}) {
			assertEquals(new Rejection(LOCATIONS, 2, "path"), raw(pack(SERVER, LOCATION + "," + value)), value);
		}
		// another structure finding comes before the null server row
		assertEquals(new Rejection(LOCATIONS, 1, "path"), raw(pack("null", "null")));
	}

	@Test
	void rowAliasesAreRejectedWithTheOfficialName() {
		assertEquals(new Rejection(SERVERS, 1, "serverName"), raw(pack("{\"id\":\"1\",\"server_name\":\"a.test\"}", "")));
		assertEquals(new Rejection(SERVERS, 1, "serverName"),
				raw(pack("{\"serverName\":\"a.test\",\"server_name\":\"b.test\"}", "")));
		assertEquals(new Rejection(SERVERS, 2, "createTime"), raw(pack(SERVER + ",{\"create_time\":1}", "")));
		assertEquals(new Rejection(LOCATIONS, 1, "returnUrl"), raw(pack(SERVER, "{\"path\":\"/\",\"return_url\":\"https://b.test/\"}")));
		assertEquals(new Rejection(SERVERS, 1, "pemStr"), raw(pack("{\"pem_str\":\"x\"}", "{\"return_url\":\"x\"}")));
		assertNull(raw(pack("{\"id\":\"1\",\"foo\":1,\"foo_bar\":2,\"NAME\":3}", "{\"path\":\"/\",\"bar\":1}")));
	}

	// ---- tidying ----

	@Test
	void generalTidyCutsLeadingBlanksAndTrailingBlanksAndSemicolons() {
		assertEquals("a", tidy(" \t\r\na ;\t;\r\n; "));
		assertEquals("a;b", tidy("a;b;;"));
		assertEquals("a b", tidy(" a b "));
		assertEquals(";a", tidy(" ;a;"));
		assertEquals("", tidy(" ; ; "));
		assertEquals("", tidy(""));
		assertNull(tidy(null));
		// other control characters and full-width blanks are not nginx blanks
		for (String value : new String[] {"\u0000a", "a\u0000", "a\u001F", "\u000Ba", "a\u000C", "\u3000a\u3000", "a\u00A0", "\"a;\""}) {
			assertEquals(value, tidy(value));
		}
	}

	@Test
	void serverNameTidyNormalizesThenCutsTheTail() {
		assertEquals("a.test b.test", tidyServerName(" a.test\nb.test ; "));
		assertEquals("a.test", tidyServerName("a.test\u0000;"));
		assertEquals("a.test", tidyServerName("a.test;\u0000;"));
		assertEquals("a.test", tidyServerName("a.test \u0000 ; \u0001;"));
		assertEquals("a.test; b.test", tidyServerName("a.test; b.test;"));
		assertEquals("\"a.test\"", tidyServerName("\"a.test\";"));
		assertEquals("", tidyServerName(" ; "));
		assertNull(tidyServerName(null));
		for (String value : new String[] {" a.test\nb.test ; ", "a.test\u0000;", " ; ", "a\t\t b;", "\u0000 a ;\u0000 b;"}) {
			String once = tidyServerName(value);
			assertEquals(once, tidyServerName(once));
			assertEquals(once, ConfValueUtils.normalizeServerName(once));
		}
	}

	@Test
	void descrTidyUnifiesNewlinesAndClearsSpaceOnlyText() {
		assertEquals("a\nb", tidyDescr("a\r\nb"));
		assertEquals("a\nb", tidyDescr("a\r\r\nb"));
		assertEquals("\n\n", tidyDescr("\r\r\n\r\n"));
		assertEquals("a\rb", tidyDescr("a\rb"));
		assertEquals("", tidyDescr("   "));
		assertEquals(" a; ", tidyDescr(" a; "));
		assertEquals("\u3000", tidyDescr("\u3000"));
		assertEquals("", tidyDescr(""));
		assertNull(tidyDescr(null));
	}

	@Test
	void tidyIsLinearOnLongRuns() {
		int count = 200_000;
		assertTimeoutPreemptively(Duration.ofSeconds(2), () -> {
			assertEquals("a", tidy("a" + ";".repeat(count)));
			assertEquals("a" + " ;".repeat(count) + "b", tidy("a" + " ;".repeat(count) + "b"));
			assertEquals("a", tidyServerName("a" + ";".repeat(count)));
			assertEquals("a\nb", tidyDescr("a" + "\r".repeat(count) + "\nb"));
			assertEquals("a" + "\r".repeat(count), tidyDescr("a" + "\r".repeat(count)));
			assertEquals("a" + "\n".repeat(count), tidyDescr("a" + "\r\n".repeat(count)));
		});
	}

	@Test
	void serverTextFieldsAreTidiedInPlace() {
		var row = acceptedServer("""
			"listen":" 80 ; ","rewriteListen":" 80;","protocols":" TLSv1.2 TLSv1.3 ;","serverName":" a.test\\nb.test ; ","descr":"a\\r\\nb"
			""");
		assertEquals("80", row.getListen());
		assertEquals("80", row.getRewriteListen());
		assertEquals("TLSv1.2 TLSv1.3", row.getProtocols());
		assertEquals("a.test b.test", row.getServerName());
		assertEquals("a\nb", row.getDescr());
		assertEquals("0.0.0.0:80", acceptedServer("\"listen\":\" 0.0.0.0:80\"").getListen());
		assertEquals("a.test", acceptedServer("\"serverName\":\"a.test\\u0000;\"").getServerName());
		assertEquals("\"a.test\"", acceptedServer("\"serverName\":\"\\\"a.test\\\";\"").getServerName());
	}

	@Test
	void locationTextFieldsAreTidiedInPlace() {
		var row = acceptedLocation("""
			"path":"/api ","value":"http://10.0.0.1:80;","upstreamType":" http;","upstreamPath":"/x ;","headerHost":"$host ",
			"returnUrl":"https://b.test/ ","rootType":"alias;","rootPage":" index.html index.htm ","descr":"   "
			""".replace("\"path\":\"/api \",", ""));
		assertEquals("http://10.0.0.1:80", row.getValue());
		assertEquals("http", row.getUpstreamType());
		assertEquals("/x", row.getUpstreamPath());
		assertEquals("$host", row.getHeaderHost());
		assertEquals("https://b.test/", row.getReturnUrl());
		assertEquals("alias", row.getRootType());
		assertEquals("index.html index.htm", row.getRootPage());
		assertEquals("", row.getDescr());
		assertEquals("/api", accepted(SERVER, "{\"path\":\"/api \"}").getLocationList().get(0).getPath());
	}

	@Test
	void legalSpellingsStayAsTheyAre() {
		for (String path : new String[] {"= /api", "~ \"^/a{2}$\"", "\"/a\"", "/"}) {
			var pack = accepted(SERVER, JSONUtil.createObj().set("path", path).toString());
			assertEquals(path, pack.getLocationList().get(0).getPath());
		}
		assertEquals("\"a.test\"", acceptedServer("\"serverName\":\"\\\"a.test\\\"\"").getServerName());
		assertEquals("b;c", tidy("b;c"));
	}

	@Test
	void missingTextFieldsStayNull() {
		var row = acceptedServer("\"listen\":\"80\"");
		assertNull(row.getServerName());
		assertNull(row.getDescr());
		assertNull(row.getRewriteListen());
		assertNull(row.getProtocols());
		var place = acceptedLocation("\"type\":0");
		assertNull(place.getValue());
		assertNull(place.getDescr());
		assertNull(place.getRootPage());
	}

	@Test
	void checkDoesNotChangeFieldsOutsideTidyList() {
		String outside = "/tmp/a{.pem ";
		var pack = bind(pack(JSONUtil.createObj().set("id", "1001").set("listen", "443").set("ssl", 1).set("rewrite", 1)
				.set("rewriteListen", "80").set("pem", outside).set("pemStr", "x").set("key", outside).set("keyStr", "y")
				.set("passwordId", " 7;").set("denyId", " 8;").set("proxyUpstreamId", " 9;").toString(),
				JSONUtil.createObj().set("id", " 2001;").set("serverId", " 1001;").set("path", "/").set("rootPath", " /data/www; ")
						.set("upstreamId", " 3;").set("locationParamJson", " [];").toString()));
		assertNull(check(pack));
		var row = pack.getServerList().get(0);
		assertNull(row.getProxyType());
		assertEquals(1, row.getSsl());
		assertEquals(1, row.getRewrite());
		assertNull(row.getIpv6());
		assertEquals(outside, row.getPem());
		assertEquals(outside, row.getKey());
		assertEquals("x", row.getPemStr());
		assertEquals("y", row.getKeyStr());
		assertEquals(" 7;", row.getPasswordId());
		assertEquals(" 8;", row.getDenyId());
		assertEquals(" 9;", row.getProxyUpstreamId());
		var place = pack.getLocationList().get(0);
		assertEquals(" 2001;", place.getId());
		assertEquals(" 1001;", place.getServerId());
		assertEquals(" /data/www; ", place.getRootPath());
		assertEquals(" 3;", place.getUpstreamId());
		assertEquals(" [];", place.getLocationParamJson());
	}

	// ---- fields ----

	@Test
	void everyServerFieldIsChecked() {
		rejectedServer("serverName", "\"serverName\":\"a.test; error_log /tmp/x\"");
		rejectedServer("serverName", "\"serverName\":\"a\\u0000b.test;\"");
		rejectedServer("serverName", "\"serverName\":\"a.test; b.test;\"");
		rejectedServer("listen", "\"listen\":\"80\\nserver_tokens off\"");
		rejectedServer("listen", "\"listen\":\"a{b:80\"");
		rejectedServer("rewriteListen", "\"rewriteListen\":\"80 default_server\"");
		rejectedServer("protocols", "\"protocols\":\"TLSv9\"");
		rejectedServer("pem", "\"pem\":\"/data/a{.pem\"");
		rejectedServer("key", "\"key\":\"/data/a}.key\"");
		rejectedServer("descr", "\"descr\":\"a\\u0000b\"");
		for (String id : new String[] {"../1", "1001 ", "a;b"}) {
			rejected(new Rejection(SERVERS, 1, "id"), JSONUtil.createObj().set("id", id).set("listen", "80").toString(), "");
		}
		accepted("{\"listen\":\"80\"}", "");
		accepted("{\"id\":\"\",\"listen\":\"80\"}", "");
	}

	@Test
	void everyLocationFieldIsChecked() {
		for (String path : new String[] {"/ { return 200 x; } location /b", "", " ; ", "/a b"}) {
			rejected(new Rejection(LOCATIONS, 1, "path"), SERVER, JSONUtil.createObj().set("path", path).toString());
		}
		rejected(new Rejection(LOCATIONS, 1, "path"), SERVER, "{\"value\":\"http://10.0.0.1:80\"}");
		for (String value : new String[] {"\\\"http://10.0.0.1:80\\\"", "\\u0000http://a", "http://a\\u001F", "http://a\\u3000", "http://a b"}) {
			rejectedLocation("value", "\"value\":\"" + value + "\"");
		}
		rejectedLocation("value", "\"type\":1,\"rootPath\":\"/data/www\",\"value\":\"http://a b\"");
		assertEquals("http://old.test/",
				acceptedLocation("\"type\":1,\"rootPath\":\"/data/www\",\"value\":\"http://old.test/;\"").getValue());
		rejectedLocation("upstreamType", "\"upstreamType\":\"ftp\"");
		rejectedLocation("upstreamPath", "\"upstreamPath\":\"/a;b\"");
		rejectedLocation("headerHost", "\"headerHost\":\"\\\"$host\\\"\"");
		rejectedLocation("returnUrl", "\"returnUrl\":\"https://b.test/ x\"");
		rejectedLocation("rootType", "\"rootType\":\"other\"");
		rejectedLocation("rootPath", "\"rootPath\":\"/data/{www\"");
		rejectedLocation("rootPage", "\"rootPage\":\"\\\"index.html\\\"\"");
		rejectedLocation("descr", "\"descr\":\"a\\u0000b\"");
	}

	@Test
	void serversComeBeforeLocationsAndRowsAreCountedFromOne() {
		String badServer = "{\"id\":\"1\",\"serverName\":\"a;b\"}";
		String badLocation = "{\"id\":\"2\",\"path\":\"/ {\"}";
		rejected(new Rejection(SERVERS, 2, "serverName"), SERVER + "," + badServer, badLocation);
		rejected(new Rejection(LOCATIONS, 2, "path"), SERVER, LOCATION + "," + badLocation);
		// same row: the validator's field order
		rejectedServer("serverName", "\"serverName\":\"a;b\",\"listen\":\"a{b:80\"");
	}

	@Test
	void nullServerIsReportedWithoutAnException() {
		var pack = bind(pack(SERVER + ",null", ""));
		assertEquals(new Rejection(SERVERS, 2, "id"), checkBeans(home(), pack));
	}

	@Test
	void rewriteListenHostIsCheckedOnlyWhenRewriteIsActive() {
		String base = "\"listen\":\"443\",\"rewriteListen\":\"a$b:80\"";
		rejectedServer("rewriteListen", base + ",\"ssl\":1,\"rewrite\":1");
		rejectedServer("rewriteListen", base + ",\"ssl\":1,\"rewrite\":1,\"proxyType\":0");
		assertNull(acceptedServer(base + ",\"ssl\":1,\"rewrite\":0").getProxyType());
		acceptedServer(base + ",\"ssl\":0,\"rewrite\":1");
		acceptedServer(base + ",\"ssl\":1,\"rewrite\":1,\"proxyType\":1");
	}

	@Test
	void portsAreNotChecked() {
		for (String listen : new String[] {"abc", "80,", "0-10", "1-5000", "0", "65536", "\uFF18\uFF10"}) {
			assertEquals(listen, acceptedServer("\"listen\":\"" + listen + "\"").getListen());
		}
		for (String port : new String[] {"65536", "80,81", "90-80", "abc", "80:"}) {
			String members = "\"listen\":\"443\",\"proxyType\":0,\"ssl\":1,\"rewrite\":1,\"rewriteListen\":\"" + port + "\"";
			if ("80:".equals(port)) {
				assertEquals("80:", acceptedServer(members).getRewriteListen()); // host part "80" is a legal name
			} else {
				assertEquals(port, acceptedServer(members).getRewriteListen());
			}
		}
	}

	@Test
	void relocatedCertificatePathsAreNotChecked() {
		assertEquals("/tmp/a{.pem", acceptedServer("\"pem\":\"/tmp/a{.pem\",\"pemStr\":\"x\"").getPem());
		assertEquals("/tmp/a{.key", acceptedServer("\"key\":\"/tmp/a{.key\",\"keyStr\":\"x\"").getKey());
		// only the relocated one is skipped
		rejectedServer("key", "\"pem\":\"/tmp/a{.pem\",\"pemStr\":\"x\",\"key\":\"/tmp/a{.key\"");
		rejectedServer("pem", "\"pem\":\"/tmp/a{.pem\",\"pemStr\":\"\"");
		assertEquals("/data/a.pem ", acceptedServer("\"pem\":\"/data/a.pem \"").getPem());
	}

	// ---- message ----

	private static MessageUtils messages(String file) throws IOException {
		var texts = new Properties(); // MessageUtils has its own "properties" field
		try (InputStream in = ServerPackValidatorTest.class.getClassLoader().getResourceAsStream(file)) {
			texts.load(in);
		}
		return new MessageUtils() {
			@Override
			public String get(String key) {
				return texts.getProperty(key);
			}
		};
	}

	@Test
	void messagesNameTheListRowAndField() throws IOException {
		var m = messages("messages_en_US.properties");
		assertEquals("Invalid reverse proxy data. The whole package was rejected and nothing was written: serverList item 2, field listen",
				message(m, new Rejection(SERVERS, 2, "listen")));
		assertEquals("Invalid reverse proxy data. The whole package was rejected and nothing was written: "
				+ "locationList is missing, is not an array, or uses a non-standard key name",
				message(m, new Rejection(LOCATIONS, null, null)));
	}
}
