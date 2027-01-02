package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.Field;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketException;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import javax.servlet.http.HttpServlet;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.SessionState;
import org.noear.solon.core.handle.SessionStateEmpty;
import org.noear.solon.web.servlet.SolonServletContext;

import com.cym.config.HaPortGuard.Verdict;
import com.cym.service.HaPeerService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;

import cn.hutool.core.util.ReflectUtil;
import io.undertow.Undertow;
import io.undertow.servlet.Servlets;
import io.undertow.servlet.api.DeploymentManager;
import io.undertow.servlet.util.ImmediateInstanceFactory;

/** 備機的連接埠只給主機與本機的健康檢查（E-1018）；接到 AppFilter 與登入流程的部分另外測 */
class HaPortGuardTest {
	private static final String PRIMARY = "192.0.2.11";
	private static final String OTHER = "192.0.2.99";
	private static final String EPOCH = "ha.sessionEpoch";
	private static final String SECRET = "db-secret-in-message";

	/** 新配對的主機會呼叫的路徑，寫法和實際送出的相同 */
	private static final List<String> PEER_CALLS = List.of("/adminPage/remote/version", "/adminPage/remote/setAsycPack",
			"/adminPage/remote/ha/host", "/adminPage/remote/ha/probe", "/adminPage/remote/ha/apply", "/adminPage/remote/ha/release",
			"/adminPage/remote/ha/applyConf", "/adminPage/remote/ha/syncState", "/adminPage/remote/ha/syncAccounts",
			"/adminPage/remote/ha/syncMail", "/adminPage/remote/ha/rekey");
	/** 舊配對換授權之前只能呼叫這三個 */
	private static final List<String> LEGACY_CALLS = List.of("/adminPage/remote/version", "/adminPage/login/renewCredit",
			"/adminPage/remote/ha/rekey");
	/** 頁面、靜態檔、MCP、API、不存在的路徑 */
	private static final List<String> OTHER_PATHS = List.of("/", "/adminPage/login", "/adminPage/monitor", "/adminPage/remote",
			"/js/spa/adminShell.js", "/static/css/adminPage/page-shell.css", "/mcp", "/api/nginx/check", "/no-such-page");

	/** 可以模擬資料庫讀寫失敗的設定 */
	private static final class FlakySettings extends SettingService {
		boolean failGet;
		boolean failSet;
		int reads;

		@Override
		public String get(String key) {
			reads++;
			if (failGet) {
				throw new IllegalStateException(SECRET);
			}
			return super.get(key);
		}

		@Override
		public void set(String key, String value) {
			if (failSet) {
				throw new IllegalStateException(SECRET);
			}
			super.set(key, value);
		}
	}

	private FlakySettings settings;
	private HaPortGuard guard;

	@BeforeEach
	void setUp() {
		settings = new FlakySettings();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		guard = newGuard();
	}

	/** 同一個資料庫、全新的物件，等於重新啟動 */
	private HaPortGuard newGuard() {
		HaPortGuard created = new HaPortGuard();
		created.settingService = settings;
		return created;
	}

	private void pair(String role, String peerIp, boolean legacy) {
		settings.set("ha.enabled", "true");
		settings.set("ha.role", role);
		settings.set("ha.peerIp", peerIp);
		if (legacy) {
			settings.remove("ha.pairKey");
		} else {
			settings.set("ha.pairKey", "test-pair-key");
		}
	}

	private void standby() {
		pair("backup", PRIMARY, false);
		guard.refresh();
	}

	/** 和 HaService.clear 一樣移除配對的設定 */
	private void release() {
		settings.applyChanges(Map.of(), Set.of("ha.enabled", "ha.role", "ha.peerIp", "ha.pairKey"));
	}

	@Test
	void everyOtherSourceGetsNothing() {
		standby();

		for (String ip : List.of(OTHER, "192.0.2.1", "192.0.2.110", "10.0.0.5", "2001:db8::5", "128.0.0.1", "")) {
			for (String path : OTHER_PATHS) {
				assertEquals(Verdict.DROP, guard.check(ip, path), ip + " " + path);
			}
			for (String path : PEER_CALLS) {
				assertEquals(Verdict.DROP, guard.check(ip, path), ip + " " + path);
			}
		}
		assertEquals(Verdict.DROP, guard.check(null, "/"));
	}

	@Test
	void primaryStillReachesEveryPeerPath() {
		standby();

		for (String path : PEER_CALLS) {
			assertEquals(Verdict.PEER, guard.check(PRIMARY, path), path);
		}
		for (String path : OTHER_PATHS) {
			assertEquals(Verdict.DROP, guard.check(PRIMARY, path), path);
		}
		assertEquals(Verdict.DROP, guard.check(PRIMARY, "/adminPage/login/renewCredit"));
		assertEquals(Verdict.DROP, guard.check(PRIMARY, "/adminPage/remote/ha/host/../../../login"));
		assertEquals(Verdict.DROP, guard.check(PRIMARY, "/adminPage/remote/ha/hostx"));
		assertEquals(Verdict.DROP, guard.check(PRIMARY, null));
	}

	/** HaPeerService 增加路徑而這裡沒跟上的話，主機會連不到備機 */
	@Test
	void peerPathsFollowHaPeerService() throws ReflectiveOperationException {
		Field field = HaPeerService.class.getDeclaredField("PEER_PATHS");
		field.setAccessible(true);
		Set<Object> expected = new HashSet<>((Set<?>) field.get(null));
		expected.add("/adminpage/remote/ha/rekey");

		assertEquals(expected, HaPortGuard.PEER_PATHS);
	}

	@Test
	void oldPairOnlyReachesTheThreePathsBeforeRekey() {
		pair("backup", PRIMARY, true);
		guard.refresh();

		for (String path : LEGACY_CALLS) {
			assertEquals(Verdict.PEER, guard.check(PRIMARY, path), path);
			assertEquals(Verdict.DROP, guard.check(OTHER, path), path);
		}
		for (String path : PEER_CALLS) {
			if (!LEGACY_CALLS.contains(path)) {
				assertEquals(Verdict.DROP, guard.check(PRIMARY, path), path);
			}
		}

		// 換好授權之後改用新配對的清單，埠一直是關著的，不換識別
		String epoch = guard.sessionEpoch();
		settings.set("ha.pairKey", "test-pair-key");
		guard.refresh();
		assertEquals(Verdict.PEER, guard.check(PRIMARY, "/adminPage/remote/ha/host"));
		assertEquals(Verdict.DROP, guard.check(PRIMARY, "/adminPage/login/renewCredit"));
		assertEquals(epoch, guard.sessionEpoch());
	}

	/** AppFilter 靠這個屬性決定節點的 creditKey 還算不算；換好授權的那一刻就不算 */
	@Test
	void onlyThePairKeyCountsAfterRekey() throws Throwable {
		pair("backup", PRIMARY, true);
		guard.refresh();
		FakeContext before = from(PRIMARY, "/adminPage/remote/version");
		assertTrue(guard.admit(before));
		assertEquals(Boolean.FALSE, before.attr(HaPortGuard.PAIR_KEY_ONLY));

		settings.set("ha.pairKey", "test-pair-key");
		guard.refresh();
		FakeContext after = from(PRIMARY, "/adminPage/remote/version");
		assertTrue(guard.admit(after));
		assertEquals(Boolean.TRUE, after.attr(HaPortGuard.PAIR_KEY_ONLY));

		release();
		guard.refresh();
		FakeContext open = from(PRIMARY, "/adminPage/remote/version");
		assertTrue(guard.admit(open));
		assertNull(open.attr(HaPortGuard.PAIR_KEY_ONLY));
	}

	@Test
	void healthCheckStaysOk() throws Throwable {
		standby();

		for (String ip : List.of("127.0.0.1", "127.0.0.53", "::1", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1")) {
			assertEquals(Verdict.HEALTH, guard.check(ip, "/"), ip);
			assertEquals(Verdict.HEALTH, guard.check(ip, "/adminPage/login"), ip);
			assertEquals(Verdict.HEALTH, guard.check(ip, "/mcp"), ip);
		}
		FakeContext ctx = from("127.0.0.1", "/adminPage/login");
		assertFalse(guard.admit(ctx));
		assertEquals(200, ctx.status());
		assertEquals("", ctx.outputText());
		assertTrue(ctx.getHandled());
	}

	@Test
	void mappedIpv4IsTheSameAddress() {
		standby();

		assertEquals(Verdict.PEER, guard.check("::ffff:" + PRIMARY, "/adminPage/remote/ha/host"));
		assertEquals(Verdict.PEER, guard.check("::FFFF:" + PRIMARY, "/adminPage/remote/ha/host"));
		assertEquals(Verdict.DROP, guard.check("::ffff:" + PRIMARY, "/adminPage/login"));
		assertEquals(Verdict.DROP, guard.check("::ffff:" + OTHER, "/adminPage/remote/ha/host"));
	}

	/** 沒有主機位址時沒有人算主機，空白的來源也不算 */
	@Test
	void missingPrimaryAddressMatchesNobody() {
		for (String peerIp : new String[] { null, "", " " }) {
			pair("backup", peerIp, false);
			guard.refresh();
			assertEquals(Verdict.DROP, guard.check(PRIMARY, "/adminPage/remote/ha/host"));
			assertEquals(Verdict.DROP, guard.check(peerIp, "/adminPage/remote/ha/host"));
			assertEquals(Verdict.HEALTH, guard.check("127.0.0.1", "/"));
		}
	}

	@Test
	void forgedHeadersAreStillDropped() throws Throwable {
		standby();

		for (String forged : List.of(PRIMARY, "127.0.0.1")) {
			FakeContext ctx = from(OTHER, "/adminPage/remote/ha/host");
			ctx.header("X-Forwarded-For", forged).header("X-Real-IP", forged);
			assertFalse(guard.admit(ctx), forged);
			assertEquals("", ctx.outputText());
			assertTrue(ctx.getHandled());
		}
	}

	@Test
	void openWhenNotAnEnabledStandby() throws Throwable {
		// 單機
		assertAllOpen();
		// 主機
		pair("master", PRIMARY, false);
		guard.refresh();
		assertAllOpen();
		// 等待確認中：收到要求但還沒寫入主備設定
		release();
		settings.set("ha.incoming", "{}");
		guard.refresh();
		assertAllOpen();
		// 有角色但沒有啟用
		settings.set("ha.role", "backup");
		settings.set("ha.peerIp", PRIMARY);
		guard.refresh();
		assertAllOpen();
	}

	private void assertAllOpen() throws Throwable {
		for (String ip : List.of(PRIMARY, OTHER, "127.0.0.1")) {
			for (String path : OTHER_PATHS) {
				assertEquals(Verdict.OPEN, guard.check(ip, path), ip + " " + path);
			}
		}
		FakeContext ctx = from(OTHER, "/adminPage/login");
		assertTrue(guard.admit(ctx));
		assertFalse(ctx.getHandled());
	}

	@Test
	void closesOnSaveStaysClosedAfterRestartAndOpensOnRelease() {
		assertEquals(Verdict.OPEN, guard.check(OTHER, "/"));

		standby();
		assertEquals(Verdict.DROP, guard.check(OTHER, "/"));

		// 重新啟動後第一個請求就要擋下，不等排程
		guard = newGuard();
		assertEquals(Verdict.DROP, guard.check(OTHER, "/"));

		release();
		guard.refresh();
		assertEquals(Verdict.OPEN, guard.check(OTHER, "/"));
	}

	/** 每個請求都會經過，平常不可以讀資料庫 */
	@Test
	void requestsDoNotReadTheDatabase() {
		standby();
		int reads = settings.reads;

		for (int i = 0; i < 5; i++) {
			guard.check(OTHER, "/");
			guard.check(PRIMARY, "/adminPage/remote/ha/host");
		}
		assertEquals(reads, settings.reads);
	}

	@Test
	void sessionFromBeforeTheCloseIsInvalidAfterReopening() {
		guard.refresh();
		String before = guard.sessionEpoch();
		assertTrue(guard.isCurrentSession(before));

		standby();
		assertFalse(guard.isCurrentSession(before));
		String closed = guard.sessionEpoch();
		assertEquals(closed, settings.get(EPOCH));

		// 關著的時候重讀不會一直換
		guard.refresh();
		assertEquals(closed, guard.sessionEpoch());

		release();
		guard.refresh();
		assertFalse(guard.isCurrentSession(before));
		assertTrue(guard.isCurrentSession(guard.sessionEpoch()));

		// 開放後重新啟動，同一個識別還能用
		String open = guard.sessionEpoch();
		guard = newGuard();
		guard.refresh();
		assertTrue(guard.isCurrentSession(open));
		assertFalse(guard.isCurrentSession(before));

		// 第二次關閉再換一次
		standby();
		assertNotEquals(open, guard.sessionEpoch());
	}

	/** 從來沒有關過的機器，升級前登入的 session 沒有這個值，不可以被登出 */
	@Test
	void sessionWithoutEpochStaysValidUntilTheFirstClose() {
		guard.refresh();
		assertTrue(guard.isCurrentSession(null));
		assertTrue(guard.isCurrentSession(""));

		standby();
		assertFalse(guard.isCurrentSession(null));
		assertFalse(guard.isCurrentSession(""));
	}

	@Test
	void closesEvenWhenTheEpochCannotBeSaved() {
		guard.refresh();
		String before = guard.sessionEpoch();
		pair("backup", PRIMARY, false);

		settings.failSet = true;
		assertThrows(IllegalStateException.class, guard::refresh);
		assertEquals(Verdict.DROP, guard.check(OTHER, "/"));
		assertFalse(guard.isCurrentSession(before));

		// 還沒存成功就不開放，不然重新啟動後舊的 session 又能用
		settings.failSet = false;
		release();
		settings.failSet = true;
		assertThrows(IllegalStateException.class, guard::refresh);
		assertEquals(Verdict.DROP, guard.check(OTHER, "/"));

		settings.failSet = false;
		guard.refresh();
		assertEquals(Verdict.OPEN, guard.check(OTHER, "/"));
		assertEquals(guard.sessionEpoch(), settings.get(EPOCH));
	}

	@Test
	void readFailureKeepsTheLastAnswer() {
		guard.refresh();
		settings.failGet = true;
		assertThrows(IllegalStateException.class, guard::refresh);
		assertEquals(Verdict.OPEN, guard.check(OTHER, "/"));

		settings.failGet = false;
		standby();
		settings.failGet = true;
		assertThrows(IllegalStateException.class, guard::refresh);
		assertEquals(Verdict.DROP, guard.check(OTHER, "/"));
		assertEquals(Verdict.PEER, guard.check(PRIMARY, "/adminPage/remote/ha/host"));
	}

	/** 啟動後第一次就讀不到：不知道是不是備機，先不開放，讀得到之後自己恢復 */
	@Test
	void firstReadFailureStaysClosed() {
		settings.failGet = true;
		try (LogCapture log = LogCapture.attach(HaPortGuard.class)) {
			assertEquals(Verdict.DROP, guard.check(OTHER, "/"));
			assertEquals(Verdict.DROP, guard.check(PRIMARY, "/adminPage/remote/ha/host"));
			assertEquals(Verdict.HEALTH, guard.check("127.0.0.1", "/"));
			// 每個請求都會再試一次，只記第一次
			assertEquals(1, log.messages().size());
			assertFalse(log.messages().get(0).contains(SECRET));
			assertTrue(log.messages().get(0).contains("IllegalStateException"));
		}

		settings.failGet = false;
		assertEquals(Verdict.OPEN, guard.check(OTHER, "/"));
	}

	private static FakeContext from(String ip, String path) {
		return new FakeContext(path) {
			@Override
			public String remoteIp() {
				return ip;
			}
		};
	}

	/**
	 * 送出回應的步驟和 SolonServletHandler 相同；remoteIp 是 Solon 原本的。沒有啟動 Solon，所以不用它的 session，
	 * 也不經 ContextBase.path：它會初始化 ServerProps，在這裡失敗後同一個 JVM 的其他測試也不能用。
	 */
	private static final class ServerContext extends SolonServletContext {
		ServerContext(HttpServletRequest request, HttpServletResponse response) {
			super(request, response);
		}

		@Override
		public String path() {
			return ((HttpServletRequest) request()).getRequestURI();
		}

		@Override
		public SessionState sessionState() {
			return new SessionStateEmpty();
		}

		@Override
		public SessionState sessionState(boolean create) {
			return new SessionStateEmpty();
		}

		void commit() throws IOException {
			innerCommit();
		}
	}

	private static final class GuardServlet extends HttpServlet {
		private static final long serialVersionUID = 1L;
		private final transient HaPortGuard guard;

		GuardServlet(HaPortGuard guard) {
			this.guard = guard;
		}

		@Override
		protected void service(HttpServletRequest request, HttpServletResponse response) throws IOException {
			ServerContext ctx = new ServerContext(request, response);
			if (guard.admit(ctx)) {
				ctx.output("through " + ctx.path());
			}
			ctx.commit();
		}
	}

	private interface ServerTest {
		void run(int port) throws Exception;
	}

	private void withServer(ServerTest test) throws Exception {
		DeploymentManager manager = Servlets.newContainer().addDeployment(Servlets.deployment()
				.setClassLoader(HaPortGuardTest.class.getClassLoader()).setContextPath("/").setDeploymentName("ha-port-guard")
				.addServlet(Servlets.servlet("guard", GuardServlet.class, new ImmediateInstanceFactory<>(new GuardServlet(guard)))
						.addMapping("/*")));
		manager.deploy();
		Undertow server = Undertow.builder().addHttpListener(0, "127.0.0.1").setHandler(manager.start()).build();
		server.start();
		try {
			test.run(((InetSocketAddress) server.getListenerInfo().get(0).getAddress()).getPort());
		} finally {
			server.stop();
			manager.stop();
			manager.undeploy();
		}
	}

	/** 用戶端收到的全部位元組；連線被對方中斷時只算中斷前收到的 */
	private static String exchange(int port, String method, String path, String headers, String body) throws IOException {
		try (Socket socket = new Socket("127.0.0.1", port)) {
			socket.setSoTimeout(10_000);
			socket.getOutputStream().write((method + " " + path + " HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n" + headers
					+ "Content-Length: " + body.length() + "\r\n\r\n" + body).getBytes(StandardCharsets.US_ASCII));
			ByteArrayOutputStream received = new ByteArrayOutputStream();
			byte[] buffer = new byte[4096];
			try {
				InputStream in = socket.getInputStream();
				for (int n = in.read(buffer); n >= 0; n = in.read(buffer)) {
					received.write(buffer, 0, n);
				}
			} catch (SocketException e) {
				// 對方直接中斷連線（reset），已收到的照算
			}
			return received.toString(StandardCharsets.US_ASCII);
		}
	}

	private static final String FORGED = "X-Forwarded-For: " + PRIMARY + "\r\nX-Real-IP: " + PRIMARY + "\r\nForwarded: for=" + PRIMARY
			+ "\r\n";

	/** 測試只能從 127.0.0.1 連線，所以把主機的位址設成它：不在清單內的路徑要斷線，清單內的照常 */
	@Test
	void droppedClientReceivesZeroBytes() throws Exception {
		pair("backup", "127.0.0.1", false);
		guard.refresh();

		withServer(port -> {
			for (String path : OTHER_PATHS) {
				assertEquals("", exchange(port, "GET", path, "", ""), path);
				assertEquals("", exchange(port, "GET", path, FORGED, ""), path);
			}
			assertEquals("", exchange(port, "POST", "/adminPage/login/login", "", "name=a&pass=b"));

			// 斷線之後伺服器還能服務主機
			String reply = exchange(port, "POST", "/adminPage/remote/ha/host", "", "a=b");
			assertTrue(reply.startsWith("HTTP/1.1 200 "), reply);
			assertTrue(reply.contains("through /adminPage/remote/ha/host"), reply);
		});
	}

	/** 來源只看真正的連線：本機帶著主機位址的標頭，仍然只是健康檢查 */
	@Test
	void headersCannotChangeTheSourceOnARealServer() throws Exception {
		standby();

		withServer(port -> {
			for (String path : List.of("/", "/adminPage/remote/ha/host")) {
				String reply = exchange(port, "GET", path, FORGED, "");
				assertTrue(reply.startsWith("HTTP/1.1 200 "), reply);
				assertTrue(reply.endsWith("\r\n\r\n"), reply);
				assertFalse(reply.contains("through"), reply);
			}
		});
	}
}
