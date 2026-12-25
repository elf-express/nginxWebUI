package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.*;
import org.noear.solon.core.handle.ContextHolder;
import com.cym.model.*;
import com.cym.service.ConfService;
import com.cym.service.ServerService;
import com.cym.service.UpstreamService;
import com.cym.sqlhelper.bean.Page;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

@SuppressWarnings("unchecked")
class ServerControllerPageDataTest {
	/** 帳密清單那一筆的名稱，可用環境變數 NWU_TEST_AUTH_NAME 覆寫；只是假資料，不是密碼 */
	private static final String AUTH_NAME = System.getenv().getOrDefault("NWU_TEST_AUTH_NAME", "e746-user");
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final ServerController controller = new ServerController();
	private final Admin admin = new Admin();

	@BeforeEach
	void setUp() {
		admin.setType(0);
		ContextHolder.currentSet(new FakeContext("/adminPage/server/pageData").session("limit", "10").session("admin", admin));
		controller.serverService = new ServerService();
		controller.upstreamService = new UpstreamService();
		controller.confService = new ConfService() {
			@Override public boolean listenValid(Server server) {
				return !"abc".equals(server.getListen());
			}
		};
		for (Object target : List.of(controller, controller.serverService, controller.upstreamService))
			ReflectUtil.setFieldValue(target, "sqlHelper", sql);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private Map<String, Object> data(int curr) {
		Page<Server> page = new Page<>();
		page.setCurr(curr);
		var result = controller.pageData(page, "");
		assertTrue(result.isSuccess());
		return (Map<String, Object>) result.getObj();
	}

	private List<Map<String, Object>> list(String key) {
		return (List<Map<String, Object>>) data(1).get(key);
	}

	private Server server() {
		Server server = new Server();
		server.setProxyType(0);
		server.setEnable(true);
		server.setListen("80");
		sql.insert(server);
		return server;
	}

	private void location(Server server, int type, int enable, String upstreamId) {
		Location location = new Location();
		location.setType(type);
		location.setEnable(enable);
		location.setServerId(server.getId());
		location.setUpstreamId(upstreamId);
		location.setUpstreamType("https");
		sql.insert(location);
	}

	private String upstream() {
		Upstream up = new Upstream();
		up.setProxyType(1);
		up.setName("pool");
		return sql.insert(up);
	}

	/** 前 8 鍵的內容與 E-746 之前相同，兩種角色也相同；superAdmin 只加在最後 */
	@Test void topLevelHasExactlyNineKeys() {
		seedEveryKey();
		String eightKeys = """
				{"records":[{"id":"s1","proxyType":0,"listen":"80","def":1,"serverName":"e746.test","ssl":0,"rewrite":0,\
				"http2":0,"enable":true,"descr":"server 1","listenValid":true,"locationCount":1,\
				"locations":[{"id":"l1","path":"/a","type":0,"descr":"location 1","value":"http://127.0.0.1:1",\
				"rootPath":"/web","returnUrl":"https://e746.test","upstreamType":"http","upstreamPath":"/up"}]}],\
				"count":1,"curr":1,"limit":10,"upstreamList":[{"id":"u0","name":"http-pool"}],\
				"upstreamTcpList":[{"id":"u1","name":"tcp-pool"}],"certList":[{"id":"c1","domain":"e746.test(RSA)"}],\
				"passwordList":[{"id":"p1","name":"%s"}]}""".formatted(AUTH_NAME);
		for (int type : List.of(0, 1)) {
			admin.setType(type);
			Map<String, Object> rest = new LinkedHashMap<>(data(1));
			rest.remove("superAdmin");
			assertEquals(eightKeys, JSONUtil.toJsonStr(rest), "type " + type);
		}
		assertEquals(List.of("records","count","curr","limit","upstreamList","upstreamTcpList","certList","passwordList","superAdmin"),
				List.copyOf(data(1).keySet()));
	}

	/** 每個鍵都有一筆固定內容的資料 */
	private void seedEveryKey() {
		Server server = new Server();
		server.setId("s1");
		server.setProxyType(0);
		server.setListen("80");
		server.setDef(1);
		server.setServerName("e746.test");
		server.setSsl(0);
		server.setRewrite(0);
		server.setHttp2(0);
		server.setEnable(true);
		server.setDescr("server 1");
		sql.insert(server);
		Location location = new Location();
		location.setId("l1");
		location.setServerId("s1");
		location.setEnable(1);
		location.setPath("/a");
		location.setType(0);
		location.setDescr("location 1");
		location.setValue("http://127.0.0.1:1");
		location.setRootPath("/web");
		location.setReturnUrl("https://e746.test");
		location.setUpstreamType("http");
		location.setUpstreamPath("/up");
		sql.insert(location);
		for (int type : List.of(0, 1)) {
			Upstream upstream = new Upstream();
			upstream.setId("u" + type);
			upstream.setProxyType(type);
			upstream.setName(type == 0 ? "http-pool" : "tcp-pool");
			sql.insert(upstream);
		}
		Cert cert = new Cert();
		cert.setId("c1");
		cert.setDomain("e746.test");
		cert.setEncryption("RSA");
		cert.setType(0);
		sql.insert(cert);
		Password auth = new Password();
		auth.setId("p1");
		auth.setName(AUTH_NAME);
		sql.insert(auth);
	}

	/** E-746：旗標是回應這個請求的那一端的帳號角色；type 為 null 不算超管 */
	@Test void superAdminFlagFollowsSessionAdmin() {
		assertEquals(true, data(1).get("superAdmin"));
		admin.setType(1);
		assertEquals(false, data(1).get("superAdmin"));
		admin.setType(null);
		assertEquals(false, data(1).get("superAdmin"));
	}

	@Test void httpRowFields() {
		Server s = server();
		s.setDescr("a\n  b");
		location(s, 0, 1, null);
		location(s, 1, 1, null);
		location(s, 3, 0, null);
		location(s, 2, 1, "missing");
		var row = list("records").get(0);
		assertEquals(2, ((List<?>) row.get("locations")).size());
		assertEquals(3L, row.get("locationCount"));
		assertEquals("a\n  b", row.get("descr"));
		assertEquals(true, row.get("enable"));
		assertEquals(true, row.get("listenValid"));
	}

	@Test void locationFieldsAndOrder() {
		Server s = server();
		String id = upstream();
		for (int i = 0; i < 5; i++) location(s, i, 1, id);
		var rows = (List<Map<String, Object>>) list("records").get(0).get("locations");
		assertEquals(5, rows.size());
		for (int i = 0; i < 5; i++) {
			var keys = new java.util.ArrayList<>(List.of("id","path","type","descr","value","rootPath","returnUrl","upstreamType"));
			if (i == 2) keys.add("upstreamName");
			keys.add("upstreamPath");
			assertEquals(keys, List.copyOf(rows.get(i).keySet()));
			assertEquals(i, rows.get(i).get("type"));
		}
		assertEquals("pool", rows.get(2).get("upstreamName"));
		assertEquals("https", rows.get(2).get("upstreamType"));
	}

	@Test void tcpRowHasUpstreamName() {
		Server s = server();
		s.setProxyType(1);
		s.setProxyUpstreamId(upstream());
		var row = list("records").get(0);
		assertEquals("pool", row.get("upstreamName"));
		assertEquals(List.of(), row.get("locations"));
		s.setProxyUpstreamId("deleted");
		assertEquals("", list("records").get(0).get("upstreamName"));
	}

	@Test void enableNullIsFalse() {
		server().setEnable(null);
		assertEquals(false, list("records").get(0).get("enable"));
	}

	@Test void listenValidFlag() {
		server().setListen("abc");
		assertEquals(false, list("records").get(0).get("listenValid"));
	}

	@Test void overCapListenIsInvalidWithoutExpanding() {
		controller.confService = new ConfService() {
			@Override public List<Integer> processPort(String listenString) {
				return fail("列表讀取不應呼叫會展開所有埠的 processPort");
			}
		};
		Server s = server();
		s.setListen("1-4097");
		assertEquals(false, list("records").get(0).get("listenValid"));
		s.setListen("1-4096");
		assertEquals(true, list("records").get(0).get("listenValid"));
	}

	@Test void certDomainEncryptionSuffix() {
		for (int type : List.of(0, 1, 2)) {
			Cert cert = new Cert();
			cert.setDomain("domain");
			cert.setEncryption("RSA");
			cert.setType(type);
			sql.insert(cert);
		}
		assertEquals(List.of("domain(RSA)", "domain", "domain(RSA)"),
				list("certList").stream().map(c -> c.get("domain")).toList());
	}

	@Test void passwordListOnlyIdAndName() {
		sql.insert(new Password());
		assertEquals(List.of("id","name"), List.copyOf(list("passwordList").get(0).keySet()));
	}

	@Test void noSecretsInResponse() {
		Password p = new Password();
		p.setPath("/private/pass");
		p.setPass("secret-value");
		sql.insert(p);
		Cert c = new Cert();
		c.setPem("/private/pem");
		c.setKey("/private/key");
		sql.insert(c);
		String json = JSONUtil.toJsonStr(data(1));
		assertFalse(json.contains("/private/"));
		assertFalse(json.contains("secret-value"));
	}

	@Test void searchAndPagingDelegated() {
		for (int i = 0; i < 12; i++) server();
		var result = data(2);
		assertEquals(12L, result.get("count"));
		assertEquals(2, ((List<?>) result.get("records")).size());
	}
}
