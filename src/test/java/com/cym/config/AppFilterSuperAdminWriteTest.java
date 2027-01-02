package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.ext.GeoipDbInfo;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.GeoipService;
import com.cym.service.HaPeerService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/**
 * E-554：geo／geoip 寫入端點只給超管；判斷帳號依序是 session → creditKey → /api token；
 * 遠端模式在轉發前檢查；protectionCert/role 只看本機，不轉發。
 */
class AppFilterSuperAdminWriteTest {
	private static final List<String> WRITE_PATHS = List.of("/adminPage/geoip/download",
			"/adminPage/geoip/downloadCloudflare", "/adminPage/geo/addOver", "/adminPage/geo/del");
	private static final long FUTURE = System.currentTimeMillis() + 3600_000L;

	private InMemorySqlHelper sqlHelper;
	private MessageUtils m;
	private CreditService creditService;
	private AppFilter filter;

	@BeforeEach
	void setUp() {
		sqlHelper = new InMemorySqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);

		AdminService adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sqlHelper);
		creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sqlHelper);
		ReflectUtil.setFieldValue(adminService, "creditService", creditService);

		VersionConfig versionConfig = new VersionConfig();
		versionConfig.currentVersion = "0.0.0";

		filter = new AppFilter();
		filter.haPeerService = new HaPeerService();
		filter.adminService = adminService;
		filter.m = m;
		filter.creditService = creditService;
		filter.projectName = "nginxWebUI";
		filter.versionConfig = versionConfig;
		filter.settingService = settingService;
		filter.sqlHelper = sqlHelper;
		filter.geoipService = new GeoipService() {
			@Override
			public List<GeoipDbInfo> getDbInfos() {
				return List.of();
			}
		};
	}

	@AfterEach
	void restore() {
		ContextHolder.currentRemove();
	}

	// ───────────── helpers（照 AppFilterTest） ─────────────

	/** 跑一次過濾器，回傳後面的 handler 被呼叫幾次；轉發時 BaseController 要讀 Context.current() */
	private int run(FakeContext ctx) throws Throwable {
		AtomicInteger calls = new AtomicInteger();
		ContextHolder.currentSet(ctx);
		try {
			filter.doFilter(ctx, c -> calls.incrementAndGet());
		} finally {
			ContextHolder.currentRemove();
		}
		return calls.get();
	}

	private Admin storedAdmin(String name, int type) {
		Admin admin = new Admin();
		admin.setName(name);
		admin.setType(type);
		admin.setPass("original-hash");
		admin.setAuth(false);
		admin.setApi(false);
		sqlHelper.insertOrUpdate(admin);
		return admin;
	}

	private Admin apiAdmin(String token, int type) {
		Admin admin = new Admin();
		admin.setName("api-" + token);
		admin.setType(type);
		admin.setApi(true);
		admin.setToken(token);
		admin.setTokenTimeout(FUTURE);
		sqlHelper.insertOrUpdate(admin);
		return admin;
	}

	/** 已登入、POST 帶正確 CSRF token；session 裡的 admin 是另一個物件 */
	private FakeContext loggedIn(String path, Admin admin) {
		Admin sessionAdmin = new Admin();
		sessionAdmin.setId(admin.getId());
		sessionAdmin.setName(admin.getName());
		sessionAdmin.setType(admin.getType());
		return new FakeContext(path).method("POST").session("isLogin", true).session("admin", sessionAdmin)
				.session("csrfToken", "tok-admin").header("X-CSRF-Token", "tok-admin");
	}

	/** 以 creditKey 通過登入與 CSRF；admin 不為 null 時 session 保留該角色（但沒有 isLogin） */
	private FakeContext creditPost(String path, String key, Admin admin) {
		FakeContext ctx = new FakeContext(path).method("POST").param("creditKey", key);
		if (admin != null) {
			Admin sessionAdmin = new Admin();
			sessionAdmin.setId(admin.getId());
			sessionAdmin.setName(admin.getName());
			sessionAdmin.setType(admin.getType());
			ctx.session("admin", sessionAdmin);
		}
		return ctx;
	}

	private FakeContext viewingRemoteNode(FakeContext ctx, Remote remote) {
		sqlHelper.insertOrUpdate(remote);
		return ctx.session("localType", "remote").session("remote", remote);
	}

	/**
	 * 假的遠端節點：用 ServerSocket 收到連線就算一次，並記下每個請求的方法與路徑（不含查詢字串）。
	 * 前提：目前每次轉發只開一條連線、不重試也不 keep-alive；轉發改成重用連線或重試時，這裡的計數要改成數請求行。
	 */
	private static class TestNode implements AutoCloseable {
		final Remote remote = new Remote();
		final AtomicInteger calls = new AtomicInteger();
		/** 依收到的順序，例如 {@code POST /adminPage/geo/addOver} */
		final List<String> requests = new CopyOnWriteArrayList<>();
		final ServerSocket server;
		final Thread acceptor;

		TestNode() throws IOException {
			server = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
			acceptor = new Thread(() -> {
				while (!server.isClosed()) {
					try (Socket socket = server.accept()) {
						calls.incrementAndGet();
						BufferedReader in = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.ISO_8859_1));
						String requestLine = in.readLine();
						if (requestLine != null) {
							requests.add(StrUtil.subBefore(StrUtil.subBefore(requestLine, " HTTP/", true), "?", false));
						}
						int length = 0;
						for (String line = in.readLine(); line != null && !line.isEmpty(); line = in.readLine()) {
							if (line.toLowerCase().startsWith("content-length:")) {
								length = Integer.parseInt(line.substring(15).trim());
							}
						}
						for (int i = 0; i < length && in.read() >= 0; i++) {
							// 讀掉 body
						}
						byte[] body = "{\"success\":true}".getBytes(StandardCharsets.UTF_8);
						OutputStream out = socket.getOutputStream();
						out.write(("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + body.length
								+ "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
						out.write(body);
						out.flush();
					} catch (IOException e) {
						// 關閉時 accept 會丟例外，結束迴圈
					}
				}
			});
			acceptor.setDaemon(true);
			acceptor.start();
			remote.setProtocol("http");
			remote.setIp("127.0.0.1");
			remote.setPort(server.getLocalPort());
			remote.setCreditKey("k");
		}

		public void close() throws IOException {
			server.close();
		}
	}

	private void assertNotPermission(FakeContext ctx) {
		assertTrue(ctx.getHandled(), ctx.path());
		JSONObject body = JSONUtil.parseObj(ctx.outputText());
		assertFalse(body.getBool("success"), ctx.path());
		assertEquals("401", body.getStr("status"), ctx.path());
		assertEquals(m.get("loginStr.notPermission"), body.getStr("msg"), ctx.path());
	}

	/** 被擋＝handler 0 次，而且回 loginStr.notPermission */
	private void assertBlocked(FakeContext ctx) throws Throwable {
		assertEquals(0, run(ctx), ctx.path() + "：不應送到 handler");
		assertNotPermission(ctx);
	}

	/** E-647 被擋的完整回應：HTTP 200、沒有轉址、success 原值 false、status 字串 "401"、msg 同 assertBlocked */
	private void assertDenied(FakeContext ctx) throws Throwable {
		assertBlocked(ctx);
		assertEquals(200, ctx.status(), ctx.path());
		assertNull(ctx.redirectUrl(), ctx.path());
		JSONObject body = JSONUtil.parseObj(ctx.outputText());
		assertEquals(Boolean.FALSE, body.get("success"), ctx.path());
		assertTrue(body.get("status") instanceof String, ctx.path());
		assertEquals("401", body.get("status"), ctx.path());
	}

	// ───────────── 清單與路徑變形 ─────────────

	@Test
	void writePathsAreTheFourGeoEndpoints() {
		// 整份清單精確相等：E-554 的 geo 四條，加 E-616 的 denyAllow 四條與 asn 九條、E-617 的 cert 十二條、E-647 的四頁二十九條、E-739 的 monitor／dashboard 三條、
		// E-746 的 server 十一條與 root 兩條、E-743 的 conf／bak／http／ai 二十條與 /api/nginx、/api/basic 六條、
		// E-952 的 wafWebhook 三條（方法名稱沿用 E-554）；加路徑時同步擴充
		assertEquals(Set.of("/adminpage/geoip/download", "/adminpage/geoip/downloadcloudflare",
				"/adminpage/geo/addover", "/adminpage/geo/del", "/adminpage/denyallow/addover",
				"/adminpage/denyallow/del", "/api/denyallow/insertorupdate", "/api/denyallow/del",
				"/adminpage/asn/setprofile", "/adminpage/asn/syncmeta", "/adminpage/asn/addintent",
				"/adminpage/asn/pushintent", "/adminpage/asn/revokeintent", "/adminpage/asn/suggestcandidates",
				"/adminpage/asn/addover", "/adminpage/asn/del", "/adminpage/asn/setenable",
				"/adminpage/cert/addover", "/adminpage/cert/del", "/adminpage/cert/setautorenew",
				"/adminpage/cert/apply", "/adminpage/cert/gettxtvalue", "/adminpage/cert/download",
				"/api/cert/addover", "/api/cert/del", "/api/cert/setautorenew", "/api/cert/apply",
				"/api/cert/gettxtvalue", "/api/cert/download",
				"/adminpage/upstream/addover", "/adminpage/upstream/saveblock", "/adminpage/upstream/del",
				"/adminpage/upstream/setmonitor", "/adminpage/upstream/setorder", "/adminpage/upstream/editdescr",
				"/adminpage/upstream/upstreamstatus", "/adminpage/upstream/upstreamover",
				"/adminpage/stream/addover", "/adminpage/stream/saveblock", "/adminpage/stream/addtemplate",
				"/adminpage/stream/del", "/adminpage/stream/setorder", "/adminpage/stream/addgiudeover",
				"/adminpage/basic/addover", "/adminpage/basic/setorder", "/adminpage/basic/del",
				"/adminpage/basic/setmoduleenable", "/adminpage/template/addover", "/adminpage/template/del",
				"/api/upstream/insertorupdate", "/api/upstream/delete", "/api/upstream/insertorupdateserver",
				"/api/basic/insertorupdatebasic", "/api/basic/delbasic", "/api/basic/insertorupdatestream",
				"/api/basic/delstream", "/api/param/insertorupdate", "/api/param/del",
				"/adminpage/monitor/addnginxgiudeover", "/adminpage/dashboard/qpsretry",
				"/adminpage/dashboard/qpsdisable",
				"/adminpage/server/addover", "/adminpage/server/setenable", "/adminpage/server/del",
				"/adminpage/server/importserver", "/adminpage/server/editdescr", "/adminpage/server/setorder",
				"/adminpage/server/setlocationdescr", "/adminpage/root/getlist", "/adminpage/root/mkdir",
				"/api/server/insertorupdate", "/api/server/delete", "/api/server/insertorupdatelocation",
				"/api/server/deletelocation",
				"/adminpage/conf/savecmd", "/adminpage/conf/replace", "/adminpage/conf/runcmd",
				"/adminpage/conf/reload", "/adminpage/conf/decompose", "/adminpage/conf/check",
				"/adminpage/conf/checkdetail", "/adminpage/conf/checkbase", "/adminpage/bak/replace",
				"/adminpage/bak/del", "/adminpage/bak/delall", "/adminpage/http/addover", "/adminpage/http/del",
				"/adminpage/http/addgiudeover", "/adminpage/http/setorder", "/adminpage/http/setenable",
				"/adminpage/http/saveenable", "/adminpage/http/saveblock", "/adminpage/ai/fixconf",
				"/adminpage/ai/applyfix", "/api/nginx/replace", "/api/nginx/check", "/api/nginx/reload",
				"/api/nginx/runnginxcmd", "/api/basic/insertorupdatehttp", "/api/basic/delhttp",
				"/adminpage/crowdsecguard/wafwebhook/settings", "/adminpage/crowdsecguard/wafwebhook/save",
				"/adminpage/crowdsecguard/wafwebhook/test"),
				AppFilter.SUPER_ADMIN_WRITE_PATHS);
	}

	private static Set<String> pathsUnder(String prefix) {
		return AppFilter.SUPER_ADMIN_WRITE_PATHS.stream().filter(p -> p.startsWith(prefix))
				.collect(java.util.stream.Collectors.toSet());
	}

	@Test
	void pathVariantsStillRequireSuperAdmin() throws Throwable {
		for (String path : List.of("/adminPage/Geo/AddOver", "/adminPage/geo/addOver/", "/adminPage//geo/addOver",
				"/adminPage/geo/addOver;x=1", "/adminPage/x/../geo/addOver", "/adminPage\\geo\\addOver",
				"/ADMINPAGE/GEOIP/DOWNLOAD")) {
			assertTrue(AppFilter.requiresSuperAdminWrite(path), path);
		}
		for (String path : List.of("/adminPage/geo/detail", "/adminPage/geo/addOverX", "/adminPage/geoip/versions",
				"/adminPage/geo")) {
			assertFalse(AppFilter.requiresSuperAdminWrite(path), path);
		}
		Admin restricted = storedAdmin("limited-variant", 1);
		assertBlocked(loggedIn("/adminPage/Geo/AddOver;x=1", restricted));
	}

	// ───────────── session ─────────────

	@Test
	void restrictedSessionIsRejected() throws Throwable {
		Admin restricted = storedAdmin("limited-session", 1);
		for (String path : WRITE_PATHS) {
			assertBlocked(loggedIn(path, restricted));
		}
	}

	@Test
	void restrictedSessionWithSuperCreditKeyIsRejected() throws Throwable {
		Admin restricted = storedAdmin("limited-with-key", 1);
		Admin root = storedAdmin("root-key", 0);
		String superKey = creditService.make(root.getId());
		for (String path : WRITE_PATHS) {
			assertBlocked(loggedIn(path, restricted).param("creditKey", superKey));
		}
	}

	@Test
	void superSessionReachesHandler() throws Throwable {
		Admin root = storedAdmin("root-session", 0);
		for (String path : WRITE_PATHS) {
			FakeContext ctx = loggedIn(path, root);
			assertEquals(1, run(ctx), path);
		}
	}

	// ───────────── 沒有 session、只帶 creditKey ─────────────

	@Test
	void restrictedCreditKeyWithoutSessionIsRejected() throws Throwable {
		Admin restricted = storedAdmin("limited-credit", 1);
		String key = creditService.make(restricted.getId());
		for (String path : WRITE_PATHS) {
			assertBlocked(creditPost(path, key, null));
		}
	}

	@Test
	void superCreditKeyWithoutSessionReachesHandler() throws Throwable {
		Admin root = storedAdmin("root-credit", 0);
		String key = creditService.make(root.getId());
		for (String path : WRITE_PATHS) {
			assertEquals(1, run(creditPost(path, key, null)), path);
		}
	}

	// ───────────── 遠端模式 ─────────────

	@Test
	void remoteModeRejectsRestrictedBeforeForward() throws Throwable {
		Admin restricted = storedAdmin("limited-remote", 1);
		Admin root = storedAdmin("root-remote-key", 0);
		String superKey = creditService.make(root.getId());
		try (TestNode node = new TestNode()) {
			for (String key : new String[] { null, superKey }) {
				FakeContext ctx = viewingRemoteNode(loggedIn("/adminPage/geo/addOver", restricted), node.remote);
				if (key != null) {
					ctx.param("creditKey", key);
				}
				assertBlocked(ctx);
				assertNull(ctx.redirectUrl(), "不應導向 noServer");
			}
			assertEquals(0, node.calls.get());
		}
	}

	@Test
	void remoteModeForwardsSuperAdmin() throws Throwable {
		Admin root = storedAdmin("root-remote", 0);
		try (TestNode node = new TestNode()) {
			FakeContext ctx = viewingRemoteNode(loggedIn("/adminPage/geo/addOver", root), node.remote);
			assertEquals(0, run(ctx));
			assertNull(ctx.redirectUrl());
			assertEquals(1, node.calls.get());
		}
	}

	@Test
	void roleIsNotForwardedInRemoteMode() throws Throwable {
		Admin restricted = storedAdmin("limited-role", 1);
		try (TestNode node = new TestNode()) {
			for (String path : List.of("/adminPage/protectionCert/role", "/adminPage/ProtectionCert/Role/",
					"/adminPage/protectionCert/role;x=1")) {
				FakeContext ctx = viewingRemoteNode(loggedIn(path, restricted), node.remote);
				assertEquals(1, run(ctx), path);
				assertNull(ctx.redirectUrl(), path);
			}
			assertEquals(0, node.calls.get());
		}
	}

	@Test
	void pageDataIsStillForwardedInRemoteMode() throws Throwable {
		Admin root = storedAdmin("root-page-data", 0);
		try (TestNode node = new TestNode()) {
			FakeContext ctx = viewingRemoteNode(loggedIn("/adminPage/protectionCert/pageData", root).method("GET"),
					node.remote);
			assertEquals(0, run(ctx));
			assertNull(ctx.redirectUrl());
			assertEquals(1, node.calls.get());
		}
	}

	// ───────────── 讀取放行 ─────────────

	@Test
	void readEndpointsStayOpenForRestricted() throws Throwable {
		Admin restricted = storedAdmin("limited-read", 1);
		for (String path : List.of("/adminPage/protectionCert/pageData", "/adminPage/protectionCert/certPage",
				"/adminPage/protectionCert/role", "/adminPage/geo/detail", "/adminPage/geo/countries",
				"/adminPage/geo/hasGeoIp2", "/adminPage/geoip/versions")) {
			FakeContext ctx = loggedIn(path, restricted).method("GET");
			assertEquals(1, run(ctx), path);
		}
	}

	@Test
	void apiReadEndpointsStayOpenForBothTokens() throws Throwable {
		apiAdmin("limited-token", 1);
		apiAdmin("root-token", 0);
		for (String token : List.of("limited-token", "root-token")) {
			for (String path : List.of("/api/cert/getPage", "/api/denyAllow/getList")) {
				FakeContext ctx = new FakeContext(path).method("POST").header("token", token);
				assertEquals(1, run(ctx), token + " " + path);
			}
		}
	}

	// ───────────── E-616：denyAllow 寫入與 /api/denyAllow 寫入 ─────────────

	private static final List<String> DENY_ALLOW_PAGE_PATHS = List.of("/adminPage/denyAllow/addOver",
			"/adminPage/denyAllow/del");
	private static final List<String> DENY_ALLOW_API_PATHS = List.of("/api/denyAllow/insertOrUpdate",
			"/api/denyAllow/del");

	@Test
	void denyAllowWritePathsListed() {
		assertEquals(Set.of("/adminpage/denyallow/addover", "/adminpage/denyallow/del"), pathsUnder("/adminpage/denyallow"));
		assertEquals(Set.of("/api/denyallow/insertorupdate", "/api/denyallow/del"), pathsUnder("/api/denyallow"));
		for (String path : List.of("/adminPage/DenyAllow/AddOver", "/adminPage/denyAllow/del/", "/api//denyAllow/insertOrUpdate",
				"/api/denyAllow/del;x=1")) {
			assertTrue(AppFilter.requiresSuperAdminWrite(path), path);
		}
	}

	@Test
	void denyAllowWriteBlocksLimitedSession() throws Throwable {
		Admin restricted = storedAdmin("e616-limited-session", 1);
		for (String path : DENY_ALLOW_PAGE_PATHS) {
			assertBlocked(loggedIn(path, restricted));
		}
	}

	@Test
	void denyAllowWriteBlocksLimitedSessionWithRootCreditKey() throws Throwable {
		Admin restricted = storedAdmin("e616-limited-with-key", 1);
		Admin root = storedAdmin("e616-root-key", 0);
		String superKey = creditService.make(root.getId());
		for (String path : DENY_ALLOW_PAGE_PATHS) {
			assertBlocked(loggedIn(path, restricted).param("creditKey", superKey));
		}
	}

	@Test
	void denyAllowWriteAllowsSuperAdminSession() throws Throwable {
		Admin root = storedAdmin("e616-root-session", 0);
		for (String path : DENY_ALLOW_PAGE_PATHS) {
			assertEquals(1, run(loggedIn(path, root)), path);
		}
	}

	@Test
	void denyAllowWriteBlocksLimitedCreditKey() throws Throwable {
		Admin restricted = storedAdmin("e616-limited-credit", 1);
		String key = creditService.make(restricted.getId());
		for (String path : DENY_ALLOW_PAGE_PATHS) {
			assertBlocked(creditPost(path, key, null));
		}
	}

	@Test
	void denyAllowWriteAllowsRootCreditKey() throws Throwable {
		Admin root = storedAdmin("e616-root-credit", 0);
		String key = creditService.make(root.getId());
		for (String path : DENY_ALLOW_PAGE_PATHS) {
			assertEquals(1, run(creditPost(path, key, null)), path);
		}
	}

	@Test
	void denyAllowApiBlocksLimitedToken() throws Throwable {
		apiAdmin("e616-limited-token", 1);
		for (String path : DENY_ALLOW_API_PATHS) {
			assertBlocked(new FakeContext(path).method("POST").header("token", "e616-limited-token"));
		}
	}

	@Test
	void denyAllowApiAllowsRootToken() throws Throwable {
		apiAdmin("e616-root-token", 0);
		for (String path : DENY_ALLOW_API_PATHS) {
			assertEquals(1, run(new FakeContext(path).method("POST").header("token", "e616-root-token")), path);
		}
	}

	@Test
	void denyAllowReadsAllowLimited() throws Throwable {
		for (String path : List.of("/adminPage/denyAllow", "/adminPage/denyAllow/detail", "/api/denyAllow/getList")) {
			assertFalse(AppFilter.requiresSuperAdminWrite(path), path);
		}
		Admin restricted = storedAdmin("e616-limited-read", 1);
		// GET /adminPage/denyAllow 在過濾器就轉址，見 AppFilterTest.legacyPageUrlsRedirectToVuePages
		assertEquals(1, run(loggedIn("/adminPage/denyAllow/detail", restricted).method("GET")));
		apiAdmin("e616-limited-read-token", 1);
		assertEquals(1, run(new FakeContext("/api/denyAllow/getList").method("POST").header("token", "e616-limited-read-token")));
	}

	// ───────────── E-616：asn 寫入 ─────────────

	private static final List<String> ASN_WRITE_PATHS = List.of("/adminPage/asn/setProfile", "/adminPage/asn/syncMeta",
			"/adminPage/asn/addIntent", "/adminPage/asn/pushIntent", "/adminPage/asn/revokeIntent",
			"/adminPage/asn/suggestCandidates", "/adminPage/asn/addOver", "/adminPage/asn/del",
			"/adminPage/asn/setEnable");

	@Test
	void asnWritePathsListed() {
		assertEquals(Set.of("/adminpage/asn/setprofile", "/adminpage/asn/syncmeta", "/adminpage/asn/addintent",
				"/adminpage/asn/pushintent", "/adminpage/asn/revokeintent", "/adminpage/asn/suggestcandidates",
				"/adminpage/asn/addover", "/adminpage/asn/del", "/adminpage/asn/setenable"), pathsUnder("/adminpage/asn"));
		for (String path : List.of("/adminPage/Asn/SetProfile", "/adminPage/asn/syncMeta/", "/adminPage//asn/addIntent",
				"/adminPage/asn/del;x=1")) {
			assertTrue(AppFilter.requiresSuperAdminWrite(path), path);
		}
	}

	@Test
	void asnWriteBlocksLimitedSession() throws Throwable {
		Admin restricted = storedAdmin("e616-asn-limited-session", 1);
		for (String path : ASN_WRITE_PATHS) {
			assertBlocked(loggedIn(path, restricted));
		}
	}

	@Test
	void asnWriteBlocksLimitedSessionWithRootCreditKey() throws Throwable {
		Admin restricted = storedAdmin("e616-asn-limited-with-key", 1);
		Admin root = storedAdmin("e616-asn-root-key", 0);
		String superKey = creditService.make(root.getId());
		for (String path : ASN_WRITE_PATHS) {
			assertBlocked(loggedIn(path, restricted).param("creditKey", superKey));
		}
	}

	@Test
	void asnWriteAllowsSuperAdminSession() throws Throwable {
		Admin root = storedAdmin("e616-asn-root-session", 0);
		for (String path : ASN_WRITE_PATHS) {
			assertEquals(1, run(loggedIn(path, root)), path);
		}
	}

	@Test
	void asnWriteBlocksLimitedCreditKey() throws Throwable {
		Admin restricted = storedAdmin("e616-asn-limited-credit", 1);
		String key = creditService.make(restricted.getId());
		for (String path : ASN_WRITE_PATHS) {
			assertBlocked(creditPost(path, key, null));
		}
	}

	@Test
	void asnWriteAllowsRootCreditKey() throws Throwable {
		Admin root = storedAdmin("e616-asn-root-credit", 0);
		String key = creditService.make(root.getId());
		for (String path : ASN_WRITE_PATHS) {
			assertEquals(1, run(creditPost(path, key, null)), path);
		}
	}

	@Test
	void asnReadsAllowLimited() throws Throwable {
		Admin restricted = storedAdmin("e616-asn-limited-read", 1);
		for (String path : List.of("/adminPage/asn/list", "/adminPage/asn/catalog", "/adminPage/asn/syncStatus",
				"/adminPage/asn/profile", "/adminPage/asn/intents")) {
			assertFalse(AppFilter.requiresSuperAdminWrite(path), path);
			// POST：syncStatus 只收 POST，其他讀取端點兩種都收
			assertEquals(1, run(loggedIn(path, restricted)), path);
		}
	}

	// ───────────── E-617：cert 與 /api/cert 的寫入與下載 ─────────────

	private static final List<String> CERT_ACTIONS = List.of("addOver", "del", "setAutoRenew", "apply", "getTxtValue",
			"download");

	@Test
	void certWritePathsRequireSuperAdmin() throws Throwable {
		Admin restricted = storedAdmin("e617-limited", 1);
		Admin root = storedAdmin("e617-root", 0);
		String limitedKey = creditService.make(restricted.getId());
		String superKey = creditService.make(root.getId());
		for (String action : CERT_ACTIONS) {
			String path = "/adminPage/cert/" + action;
			assertBlocked(loggedIn(path, restricted));
			assertBlocked(loggedIn(path, restricted).param("creditKey", superKey));
			assertEquals(1, run(loggedIn(path, root)), path);
			assertBlocked(creditPost(path, limitedKey, null));
			assertEquals(1, run(creditPost(path, superKey, null)), path);
		}
		// 舊頁與 Vue 版都用 GET 下載
		assertBlocked(loggedIn("/adminPage/cert/download", restricted).method("GET"));
		assertEquals(1, run(loggedIn("/adminPage/cert/download", root).method("GET")));
	}

	@Test
	void certApiWritePathsRequireSuperAdminToken() throws Throwable {
		apiAdmin("e617-limited-token", 1);
		apiAdmin("e617-root-token", 0);
		for (String action : CERT_ACTIONS) {
			for (String method : List.of("GET", "POST")) {
				String path = "/api/cert/" + action;
				assertBlocked(new FakeContext(path).method(method).header("token", "e617-limited-token"));
				assertEquals(1, run(new FakeContext(path).method(method).header("token", "e617-root-token")), path);
			}
		}
	}

	@Test
	void certReadPathsStayOpen() throws Throwable {
		Admin restricted = storedAdmin("e617-limited-read", 1);
		// GET /adminPage/cert 在過濾器就轉址，見 AppFilterTest.legacyPageUrlsRedirectToVuePages
		assertFalse(AppFilter.requiresSuperAdminWrite("/adminPage/cert"));
		for (String path : List.of("/adminPage/cert/detail", "/adminPage/protectionCert/certPage")) {
			assertFalse(AppFilter.requiresSuperAdminWrite(path), path);
			assertEquals(1, run(loggedIn(path, restricted).method("GET")), path);
		}
		apiAdmin("e617-limited-read-token", 1);
		assertEquals(1, run(new FakeContext("/api/cert/getPage").method("POST").header("token", "e617-limited-read-token")));
	}

	@Test
	void certDownloadBlockedBeforeForward() throws Throwable {
		Admin restricted = storedAdmin("e617-limited-remote", 1);
		try (TestNode node = new TestNode()) {
			FakeContext ctx = viewingRemoteNode(loggedIn("/adminPage/cert/download", restricted).method("GET"), node.remote);
			assertBlocked(ctx);
			assertNull(ctx.redirectUrl(), "不應導向 noServer");
			assertEquals(0, node.calls.get());
		}
	}

	// ───────────── E-647：四頁與 API 寫入 ─────────────

	private static final List<String> CONFIG_PAGE_WRITE_PATHS = List.of("/adminPage/upstream/addOver",
			"/adminPage/upstream/saveBlock", "/adminPage/upstream/del", "/adminPage/upstream/setMonitor",
			"/adminPage/upstream/setOrder", "/adminPage/upstream/editDescr", "/adminPage/upstream/upstreamStatus",
			"/adminPage/upstream/upstreamOver", "/adminPage/stream/addOver", "/adminPage/stream/saveBlock",
			"/adminPage/stream/addTemplate", "/adminPage/stream/del", "/adminPage/stream/setOrder",
			"/adminPage/stream/addGiudeOver", "/adminPage/basic/addOver", "/adminPage/basic/setOrder",
			"/adminPage/basic/del", "/adminPage/basic/setModuleEnable", "/adminPage/template/addOver",
			"/adminPage/template/del");
	private static final List<String> CONFIG_API_WRITE_PATHS = List.of("/api/upstream/insertOrUpdate",
			"/api/upstream/delete", "/api/upstream/insertOrUpdateServer", "/api/basic/insertOrUpdateBasic",
			"/api/basic/delBasic", "/api/basic/insertOrUpdateStream", "/api/basic/delStream",
			"/api/param/insertOrUpdate", "/api/param/del");
	// 由上面兩份原大小寫清單推導，不另手寫第三份
	private static final List<String> CONFIG_NORMALIZED_PATHS = java.util.stream.Stream
			.concat(CONFIG_PAGE_WRITE_PATHS.stream(), CONFIG_API_WRITE_PATHS.stream())
			.map(p -> p.toLowerCase(java.util.Locale.ROOT)).toList();

	/** 逐字交替大小寫，做出混用形狀（/adminpage/... 變 /AdminPage/... 這類） */
	private static String mixedCase(String path) {
		StringBuilder out = new StringBuilder(path.length());
		boolean upper = true;
		for (char c : path.toCharArray()) {
			if (Character.isLetter(c)) {
				out.append(upper ? Character.toUpperCase(c) : Character.toLowerCase(c));
				upper = !upper;
			} else {
				out.append(c);
			}
		}
		return out.toString();
	}

	@Test
	void configWritePathsListed() {
		assertEquals(Set.of("/adminpage/upstream/addover", "/adminpage/upstream/saveblock",
				"/adminpage/upstream/del", "/adminpage/upstream/setmonitor", "/adminpage/upstream/setorder",
				"/adminpage/upstream/editdescr", "/adminpage/upstream/upstreamstatus",
				"/adminpage/upstream/upstreamover"), pathsUnder("/adminpage/upstream"));
		assertEquals(Set.of("/adminpage/stream/addover", "/adminpage/stream/saveblock",
				"/adminpage/stream/addtemplate", "/adminpage/stream/del", "/adminpage/stream/setorder",
				"/adminpage/stream/addgiudeover"), pathsUnder("/adminpage/stream"));
		assertEquals(Set.of("/adminpage/basic/addover", "/adminpage/basic/setorder", "/adminpage/basic/del",
				"/adminpage/basic/setmoduleenable"), pathsUnder("/adminpage/basic"));
		assertEquals(Set.of("/adminpage/template/addover", "/adminpage/template/del"),
				pathsUnder("/adminpage/template"));
		assertEquals(Set.of("/api/upstream/insertorupdate", "/api/upstream/delete",
				"/api/upstream/insertorupdateserver"), pathsUnder("/api/upstream"));
		assertEquals(Set.of("/api/param/insertorupdate", "/api/param/del"), pathsUnder("/api/param"));
		// /api/basic 之後還有 E-743 的 Http 條目，只驗本單四條都在
		assertTrue(pathsUnder("/api/basic").containsAll(Set.of("/api/basic/insertorupdatebasic",
				"/api/basic/delbasic", "/api/basic/insertorupdatestream", "/api/basic/delstream")));
	}

	@Test
	void configPathsMatchAfterNormalize() {
		for (String path : CONFIG_NORMALIZED_PATHS) {
			assertTrue(AppFilter.requiresSuperAdminWrite(mixedCase(path)), path);
			assertTrue(AppFilter.requiresSuperAdminWrite(path + "/"), path);
		}
		for (String path : List.of("/adminPage/upstream/addOverX", "/adminPage/template/delete",
				"/api/param/delAll")) {
			assertFalse(AppFilter.requiresSuperAdminWrite(path), path);
		}
	}

	@Test
	void configWriteBlocksLimitedSession() throws Throwable {
		Admin restricted = storedAdmin("e647-limited-session", 1);
		for (String path : CONFIG_PAGE_WRITE_PATHS) {
			assertDenied(loggedIn(path, restricted));
		}
	}

	@Test
	void configWriteBlocksLimitedSessionWithRootCreditKey() throws Throwable {
		Admin restricted = storedAdmin("e647-limited-with-key", 1);
		Admin root = storedAdmin("e647-root-key", 0);
		String superKey = creditService.make(root.getId());
		for (String path : CONFIG_PAGE_WRITE_PATHS) {
			assertDenied(loggedIn(path, restricted).param("creditKey", superKey));
		}
	}

	@Test
	void configWriteBlocksLimitedCreditKey() throws Throwable {
		Admin restricted = storedAdmin("e647-limited-credit", 1);
		String key = creditService.make(restricted.getId());
		for (String path : CONFIG_PAGE_WRITE_PATHS) {
			FakeContext ctx = creditPost(path, key, null);
			assertNull(ctx.session("admin", Admin.class), path);
			assertNull(ctx.header("token"), path);
			assertDenied(ctx);
		}
	}

	@Test
	void configWriteAllowsSuperAdminSession() throws Throwable {
		Admin root = storedAdmin("e647-root-session", 0);
		for (String path : CONFIG_PAGE_WRITE_PATHS) {
			assertEquals(1, run(loggedIn(path, root)), path);
		}
	}

	@Test
	void configWriteAllowsRootCreditKey() throws Throwable {
		Admin root = storedAdmin("e647-root-credit", 0);
		String key = creditService.make(root.getId());
		for (String path : CONFIG_PAGE_WRITE_PATHS) {
			assertEquals(1, run(creditPost(path, key, null)), path);
		}
	}

	@Test
	void configApiWriteRequiresSuperAdminToken() throws Throwable {
		apiAdmin("e647-limited-token", 1);
		apiAdmin("e647-root-token", 0);
		for (String path : CONFIG_API_WRITE_PATHS) {
			assertDenied(new FakeContext(path).method("POST").header("token", "e647-limited-token"));
			assertEquals(1, run(new FakeContext(path).method("POST").header("token", "e647-root-token")), path);
		}
	}

	@Test
	void configRemoteBlocksLimitedBeforeForward() throws Throwable {
		Admin restricted = storedAdmin("e647-limited-remote", 1);
		Admin root = storedAdmin("e647-root-remote-key", 0);
		try (TestNode node = new TestNode()) {
			// 節點憑證設成超管：主控端仍要在轉發前擋下受限 session
			node.remote.setCreditKey(creditService.make(root.getId()));
			for (String path : List.of("/adminPage/upstream/addOver", "/adminPage/stream/saveBlock",
					"/adminPage/basic/setModuleEnable", "/adminPage/template/del",
					"/adminPage/upstream/upstreamOver", "/adminPage/upstream/upstreamStatus")) {
				assertDenied(viewingRemoteNode(loggedIn(path, restricted), node.remote));
			}
			assertEquals(0, node.calls.get());
		}
	}

	@Test
	void configRemoteForwardsSuperAdmin() throws Throwable {
		Admin root = storedAdmin("e647-root-remote", 0);
		try (TestNode node = new TestNode()) {
			FakeContext ctx = viewingRemoteNode(loggedIn("/adminPage/upstream/addOver", root), node.remote);
			assertEquals(0, run(ctx));
			assertNull(ctx.redirectUrl());
			assertEquals(1, node.calls.get());
		}
	}

	@Test
	void configReadPathsStayOpen() throws Throwable {
		Admin restricted = storedAdmin("e647-limited-read", 1);
		for (String path : List.of("/adminPage/upstream", "/adminPage/stream", "/adminPage/basic",
				"/adminPage/template", "/adminPage/upstream/pageData", "/adminPage/stream/pageData",
				"/adminPage/basic/pageData", "/adminPage/template/pageData", "/adminPage/upstream/detail",
				"/adminPage/stream/detail", "/adminPage/basic/detail", "/adminPage/template/detail")) {
			assertEquals(1, run(loggedIn(path, restricted).method("GET")), path);
		}
		// 這組唯讀端點只收 POST（不在 AdminCsrfGuard 的 GET 白名單），照前端實際打法送
		for (String path : List.of("/adminPage/upstream/parseBlock", "/adminPage/upstream/blockPreview",
				"/adminPage/upstream/getDescr", "/adminPage/stream/parseBlock",
				"/adminPage/stream/previewBlock", "/adminPage/template/allowedDefs",
				"/adminPage/template/getTemplate", "/adminPage/main/preview")) {
			assertEquals(1, run(loggedIn(path, restricted)), path);
		}
		for (String path : List.of("/adminPage/upstream", "/adminPage/stream", "/adminPage/basic",
				"/adminPage/template")) {
			assertEquals(1, run(loggedIn(path, restricted).method("GET").param("legacy", "1")),
					path + "?legacy=1");
		}
		apiAdmin("e647-limited-read-token", 1);
		for (String path : List.of("/api/upstream/getPage", "/api/upstream/getServerByUpstreamId",
				"/api/basic/getBasic", "/api/basic/getStream", "/api/param/getList")) {
			assertEquals(1,
					run(new FakeContext(path).method("POST").header("token", "e647-limited-read-token")), path);
		}
	}

	@Test
	void certPathsMatchAfterNormalize() throws Throwable {
		Admin restricted = storedAdmin("e617-limited-variant", 1);
		for (String path : List.of("/adminPage/Cert/AddOver", "//adminPage/cert/addOver", "/adminPage/cert/download/",
				"/adminPage/cert/del;x=1")) {
			assertTrue(AppFilter.requiresSuperAdminWrite(path), path);
			assertBlocked(loggedIn(path, restricted));
		}
		assertTrue(AppFilter.requiresSuperAdminWrite("/api//Cert/GetTxtValue"));
	}

	// ───────────── E-739：nginx 路徑設定與 QPS 停用、重試 ─────────────

	private static final List<String> MONITOR_WRITE_PATHS = List.of("/adminPage/monitor/addNginxGiudeOver",
			"/adminPage/dashboard/qpsRetry", "/adminPage/dashboard/qpsDisable");

	@Test
	void monitorWriteBlocksLimitedSession() throws Throwable {
		Admin restricted = storedAdmin("e739-limited-session", 1);
		for (String path : MONITOR_WRITE_PATHS) {
			assertBlocked(loggedIn(path, restricted));
		}
	}

	@Test
	void monitorWriteBlocksLimitedSessionWithRootCreditKey() throws Throwable {
		Admin restricted = storedAdmin("e739-limited-with-key", 1);
		Admin root = storedAdmin("e739-root-key", 0);
		String superKey = creditService.make(root.getId());
		for (String path : MONITOR_WRITE_PATHS) {
			assertBlocked(loggedIn(path, restricted).param("creditKey", superKey));
		}
	}

	@Test
	void monitorWriteAllowsSuperAdminSession() throws Throwable {
		Admin root = storedAdmin("e739-root-session", 0);
		for (String path : MONITOR_WRITE_PATHS) {
			assertEquals(1, run(loggedIn(path, root)), path);
		}
	}

	@Test
	void monitorWriteBlocksLimitedCreditKey() throws Throwable {
		Admin restricted = storedAdmin("e739-limited-credit", 1);
		String key = creditService.make(restricted.getId());
		for (String path : MONITOR_WRITE_PATHS) {
			assertBlocked(creditPost(path, key, null));
		}
	}

	@Test
	void monitorWriteAllowsRootCreditKey() throws Throwable {
		Admin root = storedAdmin("e739-root-credit", 0);
		String key = creditService.make(root.getId());
		for (String path : MONITOR_WRITE_PATHS) {
			assertEquals(1, run(creditPost(path, key, null)), path);
		}
	}

	@Test
	void nginxGuideRemoteBlocksLimitedBeforeForward() throws Throwable {
		Admin restricted = storedAdmin("e739-limited-remote", 1);
		Admin root = storedAdmin("e739-root-remote-key", 0);
		String superKey = creditService.make(root.getId());
		try (TestNode node = new TestNode()) {
			for (String key : new String[] { null, superKey }) {
				FakeContext ctx = viewingRemoteNode(loggedIn("/adminPage/monitor/addNginxGiudeOver", restricted),
						node.remote).param("nginxExe", "nginx");
				if (key != null) {
					ctx.param("creditKey", key);
				}
				assertBlocked(ctx);
				assertNull(ctx.redirectUrl(), "不應導向 noServer");
			}
			assertEquals(0, node.calls.get());
		}
	}

	@Test
	void nginxGuideRemoteForwardsSuperAdmin() throws Throwable {
		Admin root = storedAdmin("e739-root-remote", 0);
		try (TestNode node = new TestNode()) {
			FakeContext ctx = viewingRemoteNode(loggedIn("/adminPage/monitor/addNginxGiudeOver", root), node.remote);
			assertEquals(0, run(ctx));
			assertNull(ctx.redirectUrl());
			assertEquals(1, node.calls.get());
		}
	}

	@Test
	void monitorReadsAllowLimited() throws Throwable {
		Admin restricted = storedAdmin("e739-limited-read", 1);
		for (String path : List.of("/adminPage/monitor/load", "/adminPage/monitor/network")) {
			assertFalse(AppFilter.requiresSuperAdminWrite(path), path);
			assertEquals(1, run(loggedIn(path, restricted)), path);
		}
		for (String path : List.of("/adminPage/monitor/pageData", "/adminPage/monitor/nginxInfo",
				"/adminPage/dashboard/qps")) {
			assertFalse(AppFilter.requiresSuperAdminWrite(path), path);
			assertEquals(1, run(loggedIn(path, restricted).method("GET")), path);
		}
	}

	// ───────────── E-746：反向代理寫入、主機檔案樹與 /api/server 寫入 ─────────────

	private static final List<String> SERVER_ROOT_PAGE_PATHS = List.of("/adminPage/server/addOver",
			"/adminPage/server/setEnable", "/adminPage/server/del", "/adminPage/server/importServer",
			"/adminPage/server/editDescr", "/adminPage/server/setOrder", "/adminPage/server/setLocationDescr",
			"/adminPage/root/getList", "/adminPage/root/mkdir");
	private static final List<String> SERVER_API_PATHS = List.of("/api/server/insertOrUpdate", "/api/server/delete",
			"/api/server/insertOrUpdateLocation", "/api/server/deleteLocation");
	private static final List<String> SERVER_PAGE_READ_PATHS = List.of("/adminPage/server", "/adminPage/server/pageData",
			"/adminPage/server/detail", "/adminPage/server/testPort", "/adminPage/server/getDescr",
			"/adminPage/server/getLocationDescr", "/adminPage/main/preview", "/adminPage/main/upload");
	private static final List<String> SERVER_API_READ_PATHS = List.of("/api/server/getPage",
			"/api/server/getLocationByServerId");

	@Test
	void serverAndRootWritePathsRequireSuperAdmin() {
		for (List<String> paths : List.of(SERVER_ROOT_PAGE_PATHS, SERVER_API_PATHS)) {
			for (String path : paths) {
				assertTrue(AppFilter.requiresSuperAdminWrite(path), path);
			}
		}
		for (List<String> paths : List.of(SERVER_PAGE_READ_PATHS, SERVER_API_READ_PATHS)) {
			for (String path : paths) {
				assertFalse(AppFilter.requiresSuperAdminWrite(path), path);
			}
		}
	}

	@Test
	void restrictedSessionIsRejectedOnServerAndRootWrites() throws Throwable {
		Admin restricted = storedAdmin("e746-limited-session", 1);
		for (String path : SERVER_ROOT_PAGE_PATHS) {
			assertBlocked(loggedIn(path, restricted));
		}
	}

	@Test
	void superSessionReachesServerAndRootWrites() throws Throwable {
		Admin root = storedAdmin("e746-root-session", 0);
		for (String path : SERVER_ROOT_PAGE_PATHS) {
			assertEquals(1, run(loggedIn(path, root)), path);
		}
	}

	@Test
	void restrictedTokenIsRejectedOnServerApiWrites() throws Throwable {
		apiAdmin("e746-limited-token", 1);
		for (String path : SERVER_API_PATHS) {
			assertBlocked(new FakeContext(path).method("POST").header("token", "e746-limited-token"));
		}
	}

	@Test
	void superTokenReachesServerApiWrites() throws Throwable {
		apiAdmin("e746-root-token", 0);
		for (String path : SERVER_API_PATHS) {
			assertEquals(1, run(new FakeContext(path).method("POST").header("token", "e746-root-token")), path);
		}
	}

	@Test
	void remoteModeRejectsRestrictedServerWriteBeforeForward() throws Throwable {
		Admin restricted = storedAdmin("e746-limited-remote", 1);
		for (String path : List.of("/adminPage/server/addOver", "/adminPage/root/getList")) {
			try (TestNode node = new TestNode()) {
				FakeContext ctx = viewingRemoteNode(loggedIn(path, restricted), node.remote);
				assertBlocked(ctx);
				assertNull(ctx.redirectUrl(), path + " 不應導向 noServer");
				assertEquals(0, node.calls.get(), path);
			}
		}
	}

	@Test
	void serverReadEndpointsStayOpenForRestricted() throws Throwable {
		Admin restricted = storedAdmin("e746-limited-read", 1);
		for (String path : SERVER_PAGE_READ_PATHS) {
			assertEquals(1, run(loggedIn(path, restricted)), path);
		}
		apiAdmin("e746-limited-read-token", 1);
		for (String path : SERVER_API_READ_PATHS) {
			assertEquals(1, run(new FakeContext(path).method("POST").header("token", "e746-limited-read-token")), path);
		}
	}

	// ───────────── E-743：conf、bak、http、ai 的寫入與執行，以及 /api/nginx、/api/basic 的 http 寫入 ─────────────

	private static final List<String> CONF_ADMIN_WRITE_PATHS = List.of("/adminPage/conf/saveCmd",
			"/adminPage/conf/replace", "/adminPage/conf/runCmd", "/adminPage/conf/reload",
			"/adminPage/conf/decompose", "/adminPage/conf/check", "/adminPage/conf/checkDetail",
			"/adminPage/conf/checkBase", "/adminPage/bak/replace", "/adminPage/bak/del", "/adminPage/bak/delAll",
			"/adminPage/http/addOver", "/adminPage/http/del", "/adminPage/http/addGiudeOver",
			"/adminPage/http/setOrder", "/adminPage/http/setEnable", "/adminPage/http/saveEnable",
			"/adminPage/http/saveBlock", "/adminPage/ai/fixConf", "/adminPage/ai/applyFix");
	private static final List<String> CONF_API_WRITE_PATHS = List.of("/api/nginx/replace", "/api/nginx/check",
			"/api/nginx/reload", "/api/nginx/runNginxCmd", "/api/basic/insertOrUpdateHttp", "/api/basic/delHttp");
	// Spec E 節「照舊可讀」清單
	private static final List<String> CONF_ADMIN_READ_PATHS = List.of("/adminPage/conf", "/adminPage/bak",
			"/adminPage/http", "/adminPage/conf/pageData", "/adminPage/conf/nginxStatus", "/adminPage/conf/loadConf",
			"/adminPage/conf/loadOrg", "/adminPage/conf/getLastCmd", "/adminPage/conf/testConnectivity",
			"/adminPage/bak/pageData", "/adminPage/bak/content", "/adminPage/bak/getCompare",
			"/adminPage/http/pageData", "/adminPage/http/detail", "/adminPage/http/mapDetail",
			"/adminPage/http/parseBlock", "/adminPage/ai/status", "/adminPage/remote/readContent");
	private static final List<String> CONF_API_READ_PATHS = List.of("/api/nginx/nginxStatus",
			"/api/nginx/getNginxStartCmd", "/api/nginx/getNginxStopCmd", "/api/basic/getHttp");

	@Test
	void confWritePathsListed() {
		for (List<String> paths : List.of(CONF_ADMIN_WRITE_PATHS, CONF_API_WRITE_PATHS)) {
			for (String path : paths) {
				assertTrue(AppFilter.SUPER_ADMIN_WRITE_PATHS.contains(path.toLowerCase(java.util.Locale.ROOT)), path);
			}
		}
	}

	@Test
	void confPathsMatchAfterNormalize() {
		for (String path : List.of("/adminPage/Conf/CheckBase", "/adminPage/conf/replace/", "/adminPage//bak/delAll",
				"/adminPage/http/addOver;x=1", "/adminPage/x/../ai/applyFix", "/adminPage\\conf\\runCmd",
				"/API/NGINX/RUNNGINXCMD", "/api/basic/delHttp/",
				// E-724 的四條已在清單
				"/api/basic/insertOrUpdateBasic", "/api/basic/delBasic", "/api/basic/insertOrUpdateStream",
				"/api/basic/delStream")) {
			assertTrue(AppFilter.requiresSuperAdminWrite(path), path);
		}
		for (List<String> paths : List.of(CONF_ADMIN_READ_PATHS, CONF_API_READ_PATHS,
				List.of("/adminPage/conf/checkBaseX", "/adminPage/conf/update", "/adminPage/http/delX"))) {
			for (String path : paths) {
				assertFalse(AppFilter.requiresSuperAdminWrite(path), path);
			}
		}
	}

	@Test
	void confWriteBlocksLimitedSession() throws Throwable {
		Admin restricted = storedAdmin("e743-limited-session", 1);
		for (String path : CONF_ADMIN_WRITE_PATHS) {
			assertBlocked(loggedIn(path, restricted));
		}
	}

	@Test
	void confWriteBlocksLimitedSessionWithRootCreditKey() throws Throwable {
		Admin restricted = storedAdmin("e743-limited-with-key", 1);
		Admin root = storedAdmin("e743-root-key", 0);
		String superKey = creditService.make(root.getId());
		for (String path : CONF_ADMIN_WRITE_PATHS) {
			assertBlocked(loggedIn(path, restricted).param("creditKey", superKey));
		}
	}

	@Test
	void confWriteBlocksLimitedCreditKey() throws Throwable {
		Admin restricted = storedAdmin("e743-limited-credit", 1);
		String key = creditService.make(restricted.getId());
		for (String path : CONF_ADMIN_WRITE_PATHS) {
			assertBlocked(creditPost(path, key, null));
		}
	}

	@Test
	void confWriteAllowsSuperAdminSession() throws Throwable {
		Admin root = storedAdmin("e743-root-session", 0);
		for (String path : CONF_ADMIN_WRITE_PATHS) {
			assertEquals(1, run(loggedIn(path, root)), path);
		}
	}

	@Test
	void confWriteAllowsRootCreditKey() throws Throwable {
		Admin root = storedAdmin("e743-root-credit", 0);
		String key = creditService.make(root.getId());
		for (String path : CONF_ADMIN_WRITE_PATHS) {
			assertEquals(1, run(creditPost(path, key, null)), path);
		}
	}

	@Test
	void confWriteRemoteBlocksLimitedBeforeForward() throws Throwable {
		Admin restricted = storedAdmin("e743-limited-remote", 1);
		try (TestNode node = new TestNode()) {
			FakeContext ctx = viewingRemoteNode(loggedIn("/adminPage/conf/replace", restricted), node.remote);
			assertBlocked(ctx);
			assertNull(ctx.redirectUrl(), "不應導向 noServer");
			assertEquals(0, node.calls.get());
		}
	}

	@Test
	void confWriteRemoteForwardsSuperAdmin() throws Throwable {
		Admin root = storedAdmin("e743-root-remote", 0);
		try (TestNode node = new TestNode()) {
			FakeContext ctx = viewingRemoteNode(loggedIn("/adminPage/conf/replace", root), node.remote);
			assertEquals(0, run(ctx));
			assertNull(ctx.redirectUrl());
			assertEquals(1, node.calls.get());
		}
	}

	@Test
	void confApiWriteRequiresSuperAdminToken() throws Throwable {
		apiAdmin("e743-limited-token", 1);
		apiAdmin("e743-root-token", 0);
		for (String path : CONF_API_WRITE_PATHS) {
			assertBlocked(new FakeContext(path).method("POST").header("token", "e743-limited-token"));
			assertEquals(1, run(new FakeContext(path).method("POST").header("token", "e743-root-token")), path);
		}
	}

	@Test
	void confReadPathsStayOpen() throws Throwable {
		Admin restricted = storedAdmin("e743-limited-read", 1);
		for (String path : CONF_ADMIN_READ_PATHS) {
			if ("/adminPage/bak".equals(path)) {
				continue; // 在過濾器就轉址，見 AppFilterTest.legacyPageUrlsRedirectToVuePages
			}
			assertEquals(1, run(loggedIn(path, restricted)), path);
		}
		for (String path : List.of("/adminPage/conf", "/adminPage/http")) {
			assertEquals(1, run(loggedIn(path, restricted).method("GET").param("legacy", "1")), path + "?legacy=1");
		}
		apiAdmin("e743-limited-read-token", 1);
		for (String path : CONF_API_READ_PATHS) {
			assertEquals(1, run(new FakeContext(path).method("POST").header("token", "e743-limited-read-token")), path);
		}
	}

	// ───────────── E-952：WAF Webhook 設定，讀取也限超管（網址可能帶權杖） ─────────────

	private static final String WAF_WEBHOOK_SETTINGS = "/adminPage/crowdsecGuard/wafWebhook/settings";
	private static final List<String> WAF_WEBHOOK_PATHS = List.of(WAF_WEBHOOK_SETTINGS,
			"/adminPage/crowdsecGuard/wafWebhook/save", "/adminPage/crowdsecGuard/wafWebhook/test");

	@Test
	void wafWebhookBlocksLimitedSession() throws Throwable {
		Admin restricted = storedAdmin("e952-limited-session", 1);
		assertDenied(loggedIn(WAF_WEBHOOK_SETTINGS, restricted).method("GET"));
		for (String path : WAF_WEBHOOK_PATHS) {
			assertDenied(loggedIn(path, restricted));
		}
	}

	@Test
	void wafWebhookAllowsSuperAdmin() throws Throwable {
		Admin root = storedAdmin("e952-root-session", 0);
		assertEquals(1, run(loggedIn(WAF_WEBHOOK_SETTINGS, root).method("GET")));
		for (String path : WAF_WEBHOOK_PATHS) {
			assertEquals(1, run(loggedIn(path, root)), path);
		}
	}

	@Test
	void wafWebhookRemoteBlocksLimitedBeforeForward() throws Throwable {
		Admin restricted = storedAdmin("e952-limited-remote", 1);
		Admin root = storedAdmin("e952-root-remote-key", 0);
		try (TestNode node = new TestNode()) {
			// 節點憑證設成超管：主控端若照樣轉發，受限帳號就會讀到網址
			node.remote.setCreditKey(creditService.make(root.getId()));
			assertDenied(viewingRemoteNode(loggedIn(WAF_WEBHOOK_SETTINGS, restricted).method("GET"), node.remote));
			for (String path : WAF_WEBHOOK_PATHS) {
				assertDenied(viewingRemoteNode(loggedIn(path, restricted), node.remote));
			}
			assertEquals(0, node.calls.get());
			assertEquals(List.of(), node.requests);
		}
	}

	@Test
	void wafWebhookRemoteForwardsSuperAdminRead() throws Throwable {
		Admin root = storedAdmin("e952-root-remote", 0);
		try (TestNode node = new TestNode()) {
			FakeContext ctx = viewingRemoteNode(loggedIn(WAF_WEBHOOK_SETTINGS, root).method("GET"), node.remote);
			assertEquals(0, run(ctx));
			assertNull(ctx.redirectUrl());
			assertEquals(1, node.calls.get());
			assertEquals(List.of("POST " + WAF_WEBHOOK_SETTINGS), node.requests);
		}
	}

	/** 節點端：轉發來的請求沒有 session，看 creditKey 對應的帳號 */
	@Test
	void wafWebhookNodeChecksCreditKeyAccount() throws Throwable {
		Admin root = storedAdmin("e952-root-credit", 0);
		Admin restricted = storedAdmin("e952-limited-credit", 1);
		assertEquals(1, run(creditPost(WAF_WEBHOOK_SETTINGS, creditService.make(root.getId()), null)));
		assertDenied(creditPost(WAF_WEBHOOK_SETTINGS, creditService.make(restricted.getId()), null));
	}
}
