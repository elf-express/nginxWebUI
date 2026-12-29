package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.bean.BeanUtil;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** E-527：TCP/UDP 反向代理存檔時必須指向存在且類型為 TCP/UDP 的負載均衡。 */
class ServerControllerAddOverTest {
	private InMemorySqlHelper sql;
	private ServerController controller;
	private MessageUtils m;
	private int httpSaves;
	private int tcpSaves;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		httpSaves = 0;
		tcpSaves = 0;
		controller = new ServerController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ServerService servers = new ServerService() {
			@Override public void addOver(Server server, String serverParamJson, List<Location> locations) { httpSaves++; }
			@Override public void addOverTcp(Server server, String serverParamJson) { tcpSaves++; }
		};
		ReflectUtil.setFieldValue(servers, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "serverService", servers);
	}

	@Test
	void tcpWithoutUpstreamIsRejectedAndNothingIsSaved() {
		JsonResult result = controller.addOver(serverJson(1, ""), "[]", "[]");

		assertRejected(result);
	}

	@Test
	void udpWithoutUpstreamIsRejectedToo() {
		assertRejected(controller.addOver(serverJson(2, null), "[]", "[]"));
	}

	@Test
	void tcpPointingAtMissingUpstreamIsRejected() {
		assertRejected(controller.addOver(serverJson(1, "no-such-id"), "[]", "[]"));
	}

	@Test
	void tcpPointingAtHttpUpstreamIsRejected() {
		String httpUpstream = upstream("web", 0);

		assertRejected(controller.addOver(serverJson(1, httpUpstream), "[]", "[]"));
	}

	@Test
	void tcpPointingAtStreamUpstreamIsSaved() {
		String streamUpstream = upstream("ssh", 1);

		JsonResult result = controller.addOver(serverJson(1, streamUpstream), "[]", "[]");

		assertTrue(result.isSuccess());
		assertEquals(1, tcpSaves);
	}

	@Test
	void httpServerIsNotAffectedByTheUpstreamCheck() {
		JsonResult result = controller.addOver(serverJson(0, ""), "[]", "[]");

		assertTrue(result.isSuccess());
		assertEquals(1, httpSaves);
	}

	@Test
	void invalidOrMissingProxyTypeIsRejectedEvenWithAStreamUpstream() {
		// E-529：只接受 0、1、2
		String streamUpstream = upstream("ssh", 1);

		for (Integer proxyType : new Integer[] { 3, -1, null }) {
			Server server = new Server();
			server.setProxyType(proxyType);
			server.setProxyUpstreamId(streamUpstream);
			server.setListen("2222");

			JsonResult result = controller.addOver(JSONUtil.toJsonStr(server), "[]", "[]");

			assertFalse(result.isSuccess());
			assertEquals(m.get("serverStr.invalidProxyType"), result.getMsg());
		}
		assertEquals(0, tcpSaves);
		assertEquals(0, httpSaves);
	}

	@Test
	void setEnableOnlyUpdatesTheEnableFlag() {
		// E-530：請求夾帶的 proxyType／proxyUpstreamId／listen 一律忽略
		sql = new com.cym.testsupport.PartialUpdateSqlHelper();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		Server stored = new Server();
		stored.setProxyType(1);
		stored.setProxyUpstreamId(upstream("ssh", 1));
		stored.setListen("2222");
		stored.setEnable(true);
		String id = sql.insertOrUpdate(stored);
		Server request = new Server();
		request.setId(id);
		request.setEnable(false);
		request.setProxyType(3);
		request.setProxyUpstreamId("no-such-id");
		request.setListen("9999");

		JsonResult result = controller.setEnable(request);

		assertTrue(result.isSuccess());
		Server saved = sql.findById(id, Server.class);
		assertEquals(false, saved.getEnable());
		assertEquals(1, saved.getProxyType());
		assertEquals(stored.getProxyUpstreamId(), saved.getProxyUpstreamId());
		assertEquals("2222", saved.getListen());
	}

	// ---- E-628：欄位檢查 ----

	private static Server http(String listen) {
		Server server = new Server();
		server.setProxyType(0);
		server.setListen(listen);
		return server;
	}

	private static Location loc(String path) {
		Location location = new Location();
		location.setPath(path);
		location.setType(0);
		return location;
	}

	private JsonResult save(Server server, Location... locations) {
		return controller.addOver(JSONUtil.toJsonStr(server), "[]", JSONUtil.toJsonStr(List.of(locations)));
	}

	private void assertInvalid(String field, JsonResult result) {
		assertFalse(result.isSuccess(), field);
		assertEquals(m.get("serverStr.invalidField") + " " + field, result.getMsg());
		assertEquals(0, httpSaves);
		assertEquals(0, tcpSaves);
		assertEquals(0L, sql.findAllCount(Server.class));
		assertEquals(0L, sql.findAllCount(Location.class));
	}

	private void useRealService() {
		ServerService real = new ServerService();
		ReflectUtil.setFieldValue(real, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "serverService", real);
	}

	/** E-906（E-828 條件 42）：listen 是 null 也算不合規，擋下且不存檔 */
	@Test
	void nullListenIsRejected() {
		JsonResult result = save(http(null));

		assertFalse(result.isSuccess());
		assertEquals(m.get("serverStr.listenInvalid"), result.getMsg());
		assertEquals(0, httpSaves);
		assertEquals(0L, sql.findAllCount(Server.class));
	}

	@Test
	void rejectsInvalidServerFields() {
		for (String name : new String[] { "a.test; error_log /tmp/x", "\"><img src=x onerror=alert(1)>" }) {
			Server s = http("80");
			s.setServerName(name);
			assertInvalid("serverName", save(s));
		}
		for (String listen : new String[] { "1.2.3.4; error_log /tmp/x:80", "a.com { } server {:80", "a b:80" }) {
			assertInvalid("listen", save(http(listen)));
		}
		Server rl = http("80");
		rl.setSsl(0);
		rl.setRewriteListen("80; x");
		assertInvalid("rewriteListen", save(rl));
		for (String protocols : new String[] { "TLSv1.2 TLSv9", "TLSv1.2  TLSv1.3", "TLSv1.2\nTLSv1.3", "  ", "\n" }) {
			Server s = http("80");
			s.setProtocols(protocols);
			assertInvalid("protocols", save(s));
		}
		Server pem = http("80");
		pem.setPem("/a/{b}.pem");
		assertInvalid("pem", save(pem));
		Server id = http("80");
		id.setId("x y");
		assertInvalid("id", save(id));
	}

	@Test
	void existingChecksStillComeFirst() {
		Server s = http("abc");
		s.setServerName("a.test; x");
		JsonResult r = save(s);
		assertEquals(m.get("serverStr.listenInvalid"), r.getMsg());

		Server rw = http("80");
		rw.setServerName("a.test; x");
		rw.setSsl(1);
		rw.setRewrite(1);
		rw.setRewriteListen("abc");
		assertEquals(m.get("serverStr.listenInvalid"), save(rw).getMsg());

		Server pt = http("80");
		pt.setServerName("a.test; x");
		pt.setProxyType(3);
		assertEquals(m.get("serverStr.invalidProxyType"), save(pt).getMsg());

		Server tcp = http("2222");
		tcp.setServerName("a.test; x");
		tcp.setProxyType(1);
		assertEquals(m.get("serverStr.noTcpUpstream"), save(tcp).getMsg());
		assertEquals(0, httpSaves);
		assertEquals(0, tcpSaves);
	}

	@Test
	void rewriteListenHostCheckedOnlyWhenActive() {
		Server active = http("80");
		active.setSsl(1);
		active.setRewrite(1);
		active.setRewriteListen("[zz]:80");
		assertInvalid("rewriteListen", save(active));

		for (String value : new String[] { "abc", "[zz]:80" }) {
			Server inactive = http("80");
			inactive.setSsl(0);
			inactive.setRewriteListen(value);
			assertTrue(save(inactive).isSuccess(), value);
		}
	}

	@Test
	void acceptsValidListenHosts() {
		for (String listen : new String[] { "[::1]:8443", "*:80", "my-host.example:80" }) {
			assertTrue(save(http(listen)).isSuccess(), listen);
		}
	}

	@Test
	void acceptsLegalValues() {
		for (String name : new String[] { "waf-skip.test ~^waf\\d+\\.test$", "\"~^www\\d{1,3}\\.example\\.com$\"" }) {
			Server s = http("80");
			s.setServerName(name);
			assertTrue(save(s).isSuccess(), name);
		}
		for (String path : new String[] { "~ ^/api/(v1|v2)/", "~ \"^/[0-9]{3}/\"", "= /", "^~ /static/", "@fallback" }) {
			assertTrue(save(http("80"), loc(path)).isSuccess(), path);
		}
		Location host = loc("/");
		host.setHeaderHost("$host:$server_port");
		assertTrue(save(http("80"), host).isSuccess());
		Location page = loc("/");
		page.setRootPage("index.html  index.htm");
		assertTrue(save(http("80"), page).isSuccess());
		Location root = loc("/");
		root.setRootPath("/www/a;b");
		assertTrue(save(http("80"), root).isSuccess());
		Location value = loc("/");
		value.setValue("http://up/${uri}/");
		assertTrue(save(http("80"), value).isSuccess());
		assertEquals(0, tcpSaves);
	}

	@Test
	void rejectsInvalidLocationFields() {
		for (String path : new String[] { "/ { } location /x", "~ ^/[0-9]{3}/", "", null }) {
			assertInvalid("location[1].path", save(http("80"), loc(path)));
		}
		Location ok = loc("/");
		Location bad = loc("/b");
		bad.setValue("http://a; x");
		assertInvalid("location[2].value", save(http("80"), ok, bad));

		Location v = loc("/");
		v.setValue("http://up/${uri}");
		assertInvalid("location[1].value", save(http("80"), v));
		Location ut = loc("/");
		ut.setUpstreamType("http://evil;#");
		assertInvalid("location[1].upstreamType", save(http("80"), ut));
		Location rp = loc("/");
		rp.setRootPage("index.html; x");
		assertInvalid("location[1].rootPage", save(http("80"), rp));
		Location ru = loc("/");
		ru.setReturnUrl("https://a.test/}");
		assertInvalid("location[1].returnUrl", save(http("80"), ru));
	}

	@Test
	void locationNumberFollowsSentOrder() {
		Location bad = loc("/c");
		bad.setValue("http://a; x");
		assertInvalid("location[3].value", save(http("80"), loc("/a"), loc("/b"), bad));

		Location bad1 = loc("/a");
		bad1.setHeaderHost("a;b");
		assertInvalid("location[1].headerHost", save(http("80"), bad1, loc("/b"), bad));

		Server s = http("80");
		s.setServerName("a.test; x");
		assertInvalid("serverName", save(s, bad));
	}

	@Test
	void tcpAlsoChecksLocationJson() {
		String pool = upstream("ssh", 1);
		Server tcp = http("2222");
		tcp.setProxyType(1);
		tcp.setProxyUpstreamId(pool);
		assertInvalid("location[1].path", save(tcp, loc("")));
	}

	@Test
	void serverJsonDescrIsValidatedAndNormalized() {
		Server longDescr = http("80");
		longDescr.setDescr("字".repeat(1001));
		assertInvalid("descr", save(longDescr));
		Server nul = http("80");
		nul.setDescr("a\u0000b");
		assertInvalid("descr", save(nul));

		useRealService();
		Server s = http("80");
		s.setDescr("第一行\r\n第二行");
		assertTrue(save(s).isSuccess());
		assertEquals("第一行\n第二行", sql.findAll(Server.class).get(0).getDescr());
	}

	@Test
	void locationJsonDescrIsNotValidated() {
		Location l = loc("/");
		l.setDescr("字".repeat(1001));
		assertTrue(save(http("80"), l).isSuccess());
		assertEquals(1, httpSaves);
	}

	@Test
	void rejectedEditLeavesStoredRowsUnchanged() {
		useRealService();
		Server stored = http("80");
		stored.setServerName("keep.test");
		String id = sql.insertOrUpdate(stored);
		Location location = loc("/keep");
		location.setServerId(id);
		sql.insertOrUpdate(location);
		Map<String, Object> serverBefore = BeanUtil.beanToMap(sql.findById(id, Server.class));
		Map<String, Object> locationBefore = BeanUtil.beanToMap(sql.findAll(Location.class).get(0));

		Server edit = http("80");
		edit.setId(id);
		edit.setServerName("a.test; error_log /tmp/x");
		JsonResult r = save(edit, loc("/new"));

		assertFalse(r.isSuccess());
		assertEquals(m.get("serverStr.invalidField") + " serverName", r.getMsg());
		assertEquals(1L, sql.findAllCount(Server.class));
		assertEquals(1L, sql.findAllCount(Location.class));
		assertEquals(serverBefore, BeanUtil.beanToMap(sql.findById(id, Server.class)));
		assertEquals(locationBefore, BeanUtil.beanToMap(sql.findAll(Location.class).get(0)));
	}

	@Test
	void tcpServerNameIsStoredNormalized() {
		useRealService();
		String pool = upstream("ssh", 1);
		Server tcp = http("2222");
		tcp.setProxyType(1);
		tcp.setProxyUpstreamId(pool);
		tcp.setServerName(" a.test \t b.test");
		JsonResult r = save(tcp);
		assertTrue(r.isSuccess(), r.getMsg());
		assertEquals("a.test b.test", sql.findAll(Server.class).get(0).getServerName());
	}

	@Test
	void oversizedStoredLocationDescrSurvivesEdit() {
		useRealService();
		String id = sql.insertOrUpdate(http("80"));
		String longDescr = "字".repeat(1500);
		Location old = loc("/a");
		old.setId("L1");
		old.setServerId(id);
		old.setDescr(longDescr);
		sql.insertOrUpdate(old);

		Server edit = http("80");
		edit.setId(id);
		Location moved = loc("/b");
		moved.setId("L1");
		JsonResult r = save(edit, moved);

		assertTrue(r.isSuccess(), r.getMsg());
		assertEquals(1L, sql.findAllCount(Location.class));
		Location now = sql.findAll(Location.class).get(0);
		assertEquals("/b", now.getPath());
		assertEquals(longDescr, now.getDescr());
	}

	private void assertRejected(JsonResult result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("serverStr.noTcpUpstream"), result.getMsg());
		assertTrue(result.getMsg().contains("TCP/UDP"), result.getMsg());
		assertEquals(0, tcpSaves);
		assertEquals(0, httpSaves);
		assertEquals(0L, sql.findAllCount(Server.class));
	}

	private String upstream(String name, int proxyType) {
		Upstream upstream = new Upstream();
		upstream.setName(name);
		upstream.setProxyType(proxyType);
		return sql.insertOrUpdate(upstream);
	}

	private static String serverJson(int proxyType, String proxyUpstreamId) {
		Server server = new Server();
		server.setProxyType(proxyType);
		server.setProxyUpstreamId(proxyUpstreamId);
		server.setListen("2222");
		return JSONUtil.toJsonStr(server);
	}
}
