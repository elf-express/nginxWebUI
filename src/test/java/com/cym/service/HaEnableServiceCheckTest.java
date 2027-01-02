package com.cym.service;

import static com.cym.utils.MessageArgs.fillArgs;
import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTimeout;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URLDecoder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.FileTime;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;
import org.slf4j.LoggerFactory;

import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.controller.adminPage.HaController;
import com.cym.ext.HaApplyResult;
import com.cym.ext.HaCheckFail;
import com.cym.ext.HaConfig;
import com.cym.model.Admin;
import com.cym.model.Credit;
import com.cym.model.Http;
import com.cym.model.Remote;
import com.cym.model.Setting;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.classic.spi.ThrowableProxyUtil;
import ch.qos.logback.core.read.ListAppender;
import cn.hutool.core.util.ReflectUtil;

/**
 * E-958：啟用主備前的檢查。對方用本機 HttpServer 代替，所以它的位址是 127.0.0.1、網段是 127.0.0.0/8；
 * 它的 syncState 與 applyConf 是另一個資料庫加上真的 HaController，只代替 nginx 的三步。
 * 每個測試開始時全部的項目都會過，各案例只弄壞一項
 */
class HaEnableServiceCheckTest {
	private static final String VIP = "127.0.0.100";
	private static final String LOCAL_IP = "127.0.0.2";
	private static final String LOCAL_NICS = "[" + nic("eth1", LOCAL_IP, 8) + "," + nic("docker0", "172.17.0.1", 16) + "]";
	private static final String PEER_NICS = "[" + nic("lo", "127.0.0.9", 32) + "," + nic("eth0", "127.0.0.1", 8) + "]";
	private static final String CREDIT_KEY = "credit-secret-958";
	private static final String VERSION_PATH = "/adminPage/remote/version";
	private static final String HOST_PATH = "/adminPage/remote/ha/host";
	private static final String PROBE_PATH = "/adminPage/remote/ha/probe";
	private static final String SYNC_PATH = "/adminPage/remote/ha/syncState";
	private static final String APPLY_PATH = "/adminPage/remote/ha/applyConf";
	private static final List<String> ALL = HaSyncService.CATEGORIES;
	private static final String OTHER = "11111111-2222-3333-4444-555555555555";
	private static final HaApplyResult APPLIED = new HaApplyResult(true, null, false, null);
	private static final String APPLY_OK = "{\"success\":true,\"status\":\"200\",\"obj\":{\"ok\":true,\"step\":null,"
			+ "\"unknown\":false,\"reason\":null}}";
	private static final String PROBE_FREE = "{\"success\":true,\"status\":\"200\",\"obj\":{\"inUse\":false}}";
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String VERSION = "{\"version\":\"9.9.9\",\"nginx\":1}";
	private static final String HOST = "{\"success\":true,\"status\":\"200\",\"obj\":{\"hostExists\":true,\"hostFresh\":true,"
			+ "\"interfaces\":" + PEER_NICS + ",\"enabled\":false,\"role\":null,\"state\":null,\"vipHere\":null,"
			+ "\"version\":\"9.9.9\",\"releasePending\":false}}";
	private static final String PENDING = "ha.releasePending";
	private static final String ID = "11111111-1111-4111-8111-111111111111";

	private record Call(String method, String path, String body) {
	}

	@TempDir
	Path home;

	private final List<Call> calls = new CopyOnWriteArrayList<>();
	/** 對方各端點回的內容；syncState 與 applyConf 沒有列在這裡時由備機真的端點回答 */
	private final Map<String, String> replies = new ConcurrentHashMap<>(
			Map.of(VERSION_PATH, VERSION, HOST_PATH, HOST, PROBE_PATH, PROBE_FREE));
	private final Map<String, Integer> statuses = new ConcurrentHashMap<>();
	/** 這個端點要等 4 秒才回，超過測試縮短後的逾時；tearDown 會提早放開 */
	private volatile String slowPath;
	/** 這個端點做完事情後斷線，不回應；JDK 會自動重送一次 */
	private volatile String droppedPath;
	/** 對方收到 ha/host 時，在回應之前寫進本機 host.json 的時間 */
	private volatile Long hostTimeOnCall;
	/** 同上，寫進去的網卡 */
	private volatile String hostNicsOnCall = LOCAL_NICS;
	/** 對方的 ha/host 前幾次回的內容，用完才回 replies 裡的 */
	private final Queue<String> firstHostReplies = new ConcurrentLinkedQueue<>();
	private final CountDownLatch replyNow = new CountDownLatch(1);
	private final ExecutorService executor = Executors.newCachedThreadPool();
	private HttpServer server;

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final SettingService settings = new SettingService();
	private final MessageUtils messages = TestMessages.load();
	/** 本機探測的答案；null 是沒有明確的答案 */
	private volatile Boolean localInUse = false;
	private final List<String> localProbes = new ArrayList<>();
	private final HaService haService = new HaService() {
		@Override
		public Boolean probe(String ip, String iface) {
			localProbes.add(ip + " " + iface);
			return localInUse;
		}
	};
	/** 探測沒有換掉的，和 haService 用同一個目錄 */
	private final HaService prober = new HaService();
	private final HaSyncService sync = new HaSyncService();
	private final HaEnableService service = new HaEnableService();
	private final InMemorySqlHelper standbySql = new InMemorySqlHelper();
	/** 備機 nginx 三步的結果 */
	private volatile HaApplyResult applied = APPLIED;
	/** 備機套用時另外做的事 */
	private volatile Runnable onApply = () -> {
	};
	private final HaSyncService standbySync = new HaSyncService() {
		@Override
		public HaApplyResult applyLocal() {
			onApply.run();
			return applied;
		}
	};
	private final HaController standby = new HaController();
	private String masterId;
	private final Admin superAdmin = new Admin();
	private final Remote remote = new Remote();
	private String local;

	@BeforeEach
	void setUp() throws IOException {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/", exchange -> {
			try (exchange) {
				String path = exchange.getRequestURI().getPath();
				String request = new String(exchange.getRequestBody().readAllBytes(), UTF_8);
				calls.add(new Call(exchange.getRequestMethod(), path, request));
				boolean real = (path.equals(SYNC_PATH) || path.equals(APPLY_PATH)) && !replies.containsKey(path);
				String realReply = real ? standbyReply(path, form(request)) : null;
				if (path.equals(droppedPath)) {
					return;
				}
				if (path.equals(slowPath)) {
					awaitReplyNow();
				}
				if (path.equals(HOST_PATH) && hostTimeOnCall != null) {
					writeHost(hostTimeOnCall, hostNicsOnCall);
				}
				// 轉址的目的地一律回合格的內容：跟著轉址就會被當成正常的回應
				boolean moved = path.startsWith("/moved");
				String target = moved ? path.substring("/moved".length()) : path;
				int status = moved ? 200 : statuses.getOrDefault(path, 200);
				if (status == 302) {
					exchange.getResponseHeaders().set("Location", "/moved" + path);
				}
				String first = path.equals(HOST_PATH) ? firstHostReplies.poll() : null;
				byte[] bytes = (real ? realReply : first != null ? first : replies.getOrDefault(target, "")).getBytes(UTF_8);
				// 長度 0 在 HttpServer 代表分塊傳送，沒有內容要給 -1
				exchange.sendResponseHeaders(status, bytes.length == 0 ? -1 : bytes.length);
				if (bytes.length > 0) {
					exchange.getResponseBody().write(bytes);
				}
			}
		});
		server.setExecutor(executor);
		server.start();

		settings.sqlHelper = sql;
		messages.setSettingService(settings);
		haService.homeConfig = new HomeConfig();
		haService.homeConfig.home = home + "/";
		haService.settingService = settings;
		prober.homeConfig = haService.homeConfig;
		sync.sqlHelper = sql;
		sync.settingService = settings;
		service.haService = haService;
		service.haSyncService = sync;
		service.versionConfig = new VersionConfig();
		service.versionConfig.currentVersion = "9.9.9";
		service.m = messages;
		// 多數案例的 host.json 不會重寫，不必真的等
		service.hostWaitMs = 200;
		service.hostPollMs = 20;

		superAdmin.setType(0);
		remote.setId("7");
		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(server.getAddress().getPort());
		remote.setCreditKey(CREDIT_KEY);
		Files.createDirectories(home.resolve("ha"));
		writeHost(System.currentTimeMillis(), LOCAL_NICS);
		local = messages.get("remoteStr.local");
		assertNotNull(local);
		setUpStandby();
		masterId = sync.ensureNodeId();
		syncToStandby(ALL);
	}

	private void setUpStandby() {
		SettingService standbySettings = new SettingService();
		standbySettings.sqlHelper = standbySql;
		standbySync.sqlHelper = standbySql;
		standbySync.settingService = standbySettings;
		Admin admin = new Admin();
		admin.setType(0);
		standbySql.insertOrUpdate(admin);
		Credit credit = new Credit();
		credit.setKey(CREDIT_KEY);
		credit.setAdminId(admin.getId());
		credit.setExpireTime(Long.MAX_VALUE);
		standbySql.insertOrUpdate(credit);
		CreditService credits = new CreditService();
		credits.sqlHelper = standbySql;
		AdminService admins = new AdminService();
		admins.sqlHelper = standbySql;
		admins.creditService = credits;
		MessageUtils standbyMessages = TestMessages.load();
		standbyMessages.setSettingService(standbySettings);
		ReflectUtil.setFieldValue(standby, "haSyncService", standbySync);
		ReflectUtil.setFieldValue(standby, "haPeerService", new HaPeerService());
		ReflectUtil.setFieldValue(standby, "adminService", admins);
		ReflectUtil.setFieldValue(standby, "m", standbyMessages);
	}

	@AfterEach
	void tearDown() {
		replyNow.countDown();
		server.stop(0);
		executor.shutdownNow();
	}

	@Test
	void allPass_returnsNull() throws IOException {
		assertPasses("預設的資料");
		String form = "creditKey=" + CREDIT_KEY;
		assertEquals(List.of(new Call("POST", VERSION_PATH, form), new Call("POST", HOST_PATH, form)), calls.subList(0, 2));
		assertEquals(List.of(VERSION_PATH, HOST_PATH, PROBE_PATH, SYNC_PATH, APPLY_PATH), calls.stream().map(Call::path).toList());
		assertTrue(calls.stream().allMatch(call -> "POST".equals(call.method())));
		assertEquals(Map.of("creditKey", CREDIT_KEY, "ip", VIP), form(calls.get(2).body()));
		assertEquals(List.of(VIP + " eth1"), localProbes);
	}

	@Test
	void item1_limitedAdmin() throws IOException {
		Admin limited = new Admin();
		limited.setType(1);
		HaCheckFail denied = new HaCheckFail(1, "remoteStr.noPermission", null);
		assertEquals(denied, check(limited, remote, VIP));
		assertEquals(denied, check(new Admin(), remote, VIP), "沒有帳號類型");
		assertEquals(denied, check(null, remote, VIP), "沒有登入");
		assertEquals(denied, check(superAdmin, null, VIP), "沒有這個節點");
		assertNoCalls();
	}

	@Test
	void item2_alreadyEnabled() throws IOException {
		haService.save(new HaConfig("master", "127.0.0.200", "8", "127.0.0.3", LOCAL_IP, "eth1", 8, 56, "Ha958abc"));
		assertFails(2, "haExists", null);

		// 啟用中的證據要留給停用用，check() 會比對它沒有被收掉
		writeRelease(true);
		assertTrue(haService.releaseConfirmed());
		assertFails(2, "haExists", null);
		assertNoCalls();
	}

	@Test
	void item2_releasePending() throws IOException {
		writeRelease(false);
		assertFalse(haService.releaseConfirmed());
		assertFails(2, "haExists", null);
		assertEquals(ID, settings.get(PENDING));
		assertNoCalls();
	}

	@Test
	void item2_releaseConfirmed_completesAndPasses() throws IOException {
		List<String> before = settingRows();
		writeRelease(true);
		assertNull(service.precheck(superAdmin, remote, VIP));
		// 留著的話，啟用後再停用會認到這個舊請求
		assertEquals(before, settingRows());
		assertEquals(List.of("host.json"), List.copyOf(haFiles().keySet()));
	}

	@Test
	void item3_notIpv4() throws IOException {
		for (String vip : List.of("abc", "1.2.3", "256.1.1.1", " 192.0.2.100", "192.0.2.100/24", "::1", "", " ", " " + VIP, VIP + " ",
				VIP + "\n", VIP + "/8", "127.0.0.0100", "localhost")) {
			assertEquals(new HaCheckFail(3, "remoteStr.haFormat", null), check(superAdmin, remote, vip), "[" + vip + "]");
		}
		assertEquals(new HaCheckFail(3, "remoteStr.haFormat", null), check(superAdmin, remote, null));
		assertNoCalls();
	}

	@Test
	void item3_sameAsPrimary() throws IOException {
		HaCheckFail same = new HaCheckFail(3, "remoteStr.haSamePrimary", null);
		assertEquals(same, check(superAdmin, remote, LOCAL_IP));
		assertEquals(same, check(superAdmin, remote, "172.17.0.1"), "其他網卡的位址也算");
		assertNoCalls();
	}

	@Test
	void item3_sameAsStandby() throws IOException {
		assertEquals(new HaCheckFail(3, "remoteStr.haSameStandby", null), check(superAdmin, remote, remote.getIp()));
		assertNoCalls();
	}

	@Test
	void item3_sameAsStandbyOtherNic() throws IOException {
		HaCheckFail same = new HaCheckFail(3, "remoteStr.haSameStandby", null);
		String registered = nic("eth0", "127.0.0.1", 8);
		peerHost(PEER_NICS, "[" + registered + "," + nic("eth1", VIP, 8) + "]");
		assertEquals(same, check(superAdmin, remote, VIP));
		// 不在 VIP 網段的網卡也算；排在第 6 項之前
		peerHost(PEER_NICS, "[" + registered + "," + nic("lo", VIP, 32) + "]");
		Files.delete(hostFile());
		assertEquals(same, check(superAdmin, remote, VIP));

		// 第 5 項沒過就還不能相信對方回的網卡
		peerHost("\"interfaces\":" + PEER_NICS + ",\"enabled\":false",
				"\"interfaces\":[" + nic("eth1", VIP, 8) + "],\"enabled\":true");
		assertFails(5, "haPeerActive", peer());
	}

	/** 要比 keepalived 服務兩次寫 host.json 的間隔（10 秒，加上每輪停 1 秒）長 */
	@Test
	void item3_waitCoversHostInterval() {
		assertEquals(15_000, new HaEnableService().hostWaitMs);
	}

	/** 停用剛完成時，host.json 還是放掉 VIP 之前寫的那份，最多約 10 秒後才重寫 */
	@Test
	void item3_vipLeftFromDisable_waitsForNextHostJson() throws Exception {
		service.hostWaitMs = 10_000;
		writeHost(System.currentTimeMillis() - 5_000, withVip(LOCAL_NICS));
		Future<?> rewritten = rewriteHostSoon(LOCAL_NICS);
		assertNull(service.precheck(superAdmin, remote, VIP));
		rewritten.get(10, TimeUnit.SECONDS);
		assertEquals(List.of(VIP + " eth1"), localProbes);
	}

	@Test
	void item3_vipStillInNextHostJson_sameAsPrimary() throws Exception {
		service.hostWaitMs = 10_000;
		writeHost(System.currentTimeMillis() - 5_000, withVip(LOCAL_NICS));
		Future<?> rewritten = rewriteHostSoon(withVip(LOCAL_NICS));
		assertEquals(new HaCheckFail(3, "remoteStr.haSamePrimary", null), service.precheck(superAdmin, remote, VIP));
		rewritten.get(10, TimeUnit.SECONDS);
		assertNoCalls();
	}

	/** 過期的 host.json 不能證明 VIP 還在這一台 */
	@Test
	void item3_vipInStaleHostJson_isItem6() throws IOException {
		writeHost(System.currentTimeMillis() - 60_000, withVip(LOCAL_NICS));
		assertFails(6, "haStale", local);
	}

	@Test
	void item3_vipInHostJsonWrittenAfterPeerReplied_sameAsPrimary() throws IOException {
		hostNicsOnCall = withVip(LOCAL_NICS);
		// 一開始看不出來的兩種：沒有 VIP、已過期。第 7、8 項都看不出 VIP 就在這一台，放過去會啟用
		for (long age : new long[] { 5_000, 60_000 }) {
			writeHost(System.currentTimeMillis() - age, age == 5_000 ? LOCAL_NICS : withVip(LOCAL_NICS));
			hostTimeOnCall = System.currentTimeMillis();
			assertEquals(new HaCheckFail(3, "remoteStr.haSamePrimary", null), service.precheck(superAdmin, remote, VIP));
		}
		assertEquals(List.of(), localProbes);
	}

	@Test
	void item3_vipInStalePeerHost_isItem6() throws IOException {
		String stale = HOST.replace(PEER_NICS, withVip(PEER_NICS)).replace("\"hostFresh\":true", "\"hostFresh\":false");
		replies.put(HOST_PATH, stale);
		assertFails(6, "haStale", peer());
	}

	@Test
	void item3_vipLeftOnPeer_asksAgain() throws IOException {
		service.hostWaitMs = 10_000;
		String left = HOST.replace(PEER_NICS, withVip(PEER_NICS));
		firstHostReplies.addAll(List.of(left, left));
		assertPasses("對方重寫之後就沒有 VIP");
		assertEquals(3, calls.stream().filter(call -> HOST_PATH.equals(call.path())).count());

		// 重問時對方的狀態可能變了，要用最後一次的回應
		firstHostReplies.add(left);
		peerHost("\"enabled\":false", "\"enabled\":true");
		assertFails(5, "haPeerActive", peer());
		firstHostReplies.add(left);
		peerHost("\"hostFresh\":true", "\"hostFresh\":false");
		assertFails(6, "haStale", peer());
	}

	@Test
	void item4_domainNode() throws IOException {
		// localhost 連得到同一個假節點：會擋下只是因為它是網域
		for (String ip : List.of("localhost", "standby.example.test", "[::1]")) {
			remote.setIp(ip);
			assertFails(4, "haDomain", null);
		}
		remote.setIp(null);
		assertFails(4, "haDomain", null);
		assertNoCalls();
	}

	@Test
	void item5_unreachable() throws IOException {
		assertEquals(3_000, service.connectTimeoutMs);
		int open = remote.getPort();
		try (ServerSocket closed = new ServerSocket(0)) {
			remote.setPort(closed.getLocalPort());
		}
		assertFails(5, "haUnreachable", peer());
		assertNoCalls();

		// 等候佇列滿了又沒有人接受，新的連線會等到逾時；沒設連線逾時會等到系統放棄，只能看時間
		service.connectTimeoutMs = 200;
		try (ServerSocket full = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
			List<Socket> waiting = fillBacklog(full);
			try {
				remote.setPort(full.getLocalPort());
				assertTimeout(Duration.ofSeconds(10), () -> assertFails(5, "haUnreachable", peer()));
			} finally {
				for (Socket socket : waiting) {
					socket.close();
				}
			}
		}

		service.connectTimeoutMs = 3_000;
		remote.setPort(open);
		assertPasses("連得到");
	}

	@Test
	void item5_noReply_unreachable() throws IOException {
		int timeout = service.queryReadTimeoutMs;
		for (String path : List.of(VERSION_PATH, HOST_PATH)) {
			droppedPath = path;
			assertFails(5, "haUnreachable", peer());
			droppedPath = null;
			service.queryReadTimeoutMs = 300;
			slowPath = path;
			assertFails(5, "haUnreachable", peer());
			slowPath = null;
			service.queryReadTimeoutMs = timeout;
			assertPasses(path);
		}
	}

	@Test
	void item5_versionUnreadable_unreachable() throws IOException {
		for (String body : List.of("", "<html>login</html>", "[]", "null", "{}", "{\"version\":null}", "{\"version\":9}",
				"{\"version\":\" \"}", VERSION + "x")) {
			replies.put(VERSION_PATH, body);
			assertFails(5, "haUnreachable", peer());
		}
		// 內容都是合格的，只有狀態碼不對；302 是 creditKey 失效，不可跟隨轉址
		replies.put(VERSION_PATH, VERSION);
		for (int status : new int[] { 302, 404, 500 }) {
			statuses.put(VERSION_PATH, status);
			assertFails(5, "haUnreachable", peer());
		}
		assertEquals(List.of(VERSION_PATH), calledPaths(), "版本沒過就不問 ha/host，也不跟隨轉址");
	}

	@Test
	void item5_versionDiffers() throws IOException {
		replies.put(VERSION_PATH, VERSION.replace("9.9.9", "9.9.8"));
		assertFails(5, "haVersion", peer());
		assertEquals(List.of(VERSION_PATH), calledPaths(), "先比版本");
		replies.put(VERSION_PATH, VERSION);
		assertPasses("版本相同");
		calls.clear();

		// 沒有 ha/host 的舊版，內容是合格的，只有狀態碼不對
		for (int status : new int[] { 404, 302, 500 }) {
			statuses.put(HOST_PATH, status);
			assertFails(5, "haVersion", peer());
		}
		assertEquals(List.of(HOST_PATH, VERSION_PATH), calledPaths(), "不跟隨轉址");
		statuses.clear();
		for (String body : List.of("", "<html>login</html>", "[]", "null", "{}", HOST + "x", "{\"success\":true}",
				"{\"success\":true,\"obj\":null}", "{\"success\":true,\"obj\":[]}", "{\"success\":true,\"obj\":{}}")) {
			replies.put(HOST_PATH, body);
			assertFails(5, "haVersion", peer());
		}
		// 少了或型別不對的布林不可以當成 false
		for (String field : List.of("\"enabled\":false", "\"releasePending\":false")) {
			String name = field.substring(0, field.indexOf(':'));
			for (String bad : List.of("\"other\":false", name + ":null", name + ":\"false\"", name + ":0")) {
				peerHost(field, bad);
				assertFails(5, "haVersion", peer());
			}
		}
		peerHost("\"success\":true", "\"success\":\"true\"");
		assertFails(5, "haVersion", peer());
	}

	@Test
	void item5_peerNoPermission() throws IOException {
		replies.put(HOST_PATH, "{\"success\":false,\"status\":\"500\",\"msg\":\"denied\"}");
		assertFails(5, "noPermission", peer());
		peerHost("\"success\":true", "\"success\":false");
		assertFails(5, "noPermission", peer());
	}

	@Test
	void item5_peerAlreadyPaired() throws IOException {
		peerHost("\"enabled\":false", "\"enabled\":true");
		assertFails(5, "haPeerActive", peer());
	}

	@Test
	void item5_peerReleasePending() throws IOException {
		peerHost("\"releasePending\":false", "\"releasePending\":true");
		assertFails(5, "haPeerActive", peer());
	}

	@Test
	void item6_missingHostJson() throws IOException {
		String noPeerHost = HOST.replace("\"hostExists\":true,\"hostFresh\":true", "\"hostExists\":false,\"hostFresh\":false")
				.replace(PEER_NICS, "[]");
		replies.put(HOST_PATH, noPeerHost);
		assertFails(6, "haMissing", peer());
		peerHost("\"hostExists\":true", "\"hostExists\":\"true\"");
		assertFails(6, "haMissing", peer());

		// 兩台都沒有時先報本機
		replies.put(HOST_PATH, noPeerHost);
		Files.delete(hostFile());
		assertFails(6, "haMissing", local);
		replies.put(HOST_PATH, HOST);
		assertFails(6, "haMissing", local);
		// 沒有 host.json 就不知道本機的位址，等於本機位址也要到這一項才擋下
		assertEquals(new HaCheckFail(6, "remoteStr.haMissing", local), check(superAdmin, remote, LOCAL_IP));

		settings.set("lang", "en_US");
		assertFails(6, "haMissing", "Local");
	}

	@Test
	void item6_staleHostJson() throws IOException {
		peerHost("\"hostFresh\":true", "\"hostFresh\":false");
		assertFails(6, "haStale", peer());
		peerHost("\"hostFresh\":true", "\"hostFresh\":\"true\"");
		assertFails(6, "haStale", peer());

		// 一分鐘前與一分鐘後都超過容許的 30 秒；對方也過期時先報本機
		for (long offset : new long[] { -60_000, 60_000 }) {
			writeHost(System.currentTimeMillis() + offset, LOCAL_NICS);
			assertFails(6, "haStale", local);
		}
		replies.put(HOST_PATH, HOST);
		assertFails(6, "haStale", local);
	}

	@Test
	void item6_readsLocalHostAfterPeerReplied() throws IOException {
		writeHost(System.currentTimeMillis() - 60_000, LOCAL_NICS);
		hostTimeOnCall = System.currentTimeMillis();
		// 等對方時 keepalived 服務會繼續更新 host.json，用一開始讀的那份會誤判成過期
		assertNull(service.precheck(superAdmin, remote, VIP));
	}

	@Test
	void item7_noNicInSubnet() throws IOException {
		String good = nic("eth0", "127.0.0.1", 8);
		for (String nics : List.of("[]", "null", "\"" + VIP + "\"", "[" + nic("eth0", "127.0.0.1", 32) + "]",
				"[" + nic("eth0", "192.0.2.13", 24) + "]",
				// 型別不對的項目不可以湊合著用
				"[" + good.replace("\"prefix\":8", "\"prefix\":\"8\"") + "]", "[" + good.replace("\"prefix\":8", "\"prefix\":8.5") + "]",
				"[" + good.replace("\"eth0\"", "1") + "]", "[null,1]")) {
			peerHost(PEER_NICS, nics);
			assertFails(7, "haInterface", peer());
		}
		peerHost(PEER_NICS, "[null,{}," + good + "]");
		assertPasses("只略過壞掉的項目");

		// 兩台都沒有時先報本機
		peerHost(PEER_NICS, "[]");
		writeHost(System.currentTimeMillis(), "[" + nic("eth1", "192.0.2.12", 24) + "]");
		assertFails(7, "haInterface", local);
		replies.put(HOST_PATH, HOST);
		assertFails(7, "haInterface", local);
		writeHost(System.currentTimeMillis(), "[]");
		assertFails(7, "haInterface", local);
	}

	@Test
	void item7_standbyOutsideSubnet() throws IOException {
		// 對方另有一張網卡在 VIP 的網段，只是節點登記的位址不在上面
		String other = nic("eth1", "127.0.0.9", 8);
		String registered = nic("eth0", "127.0.0.1", 8);
		for (String nics : List.of("[" + other + "]", "[" + nic("eth0", "127.0.0.1", 32) + "," + other + "]",
				"[" + registered.replace("\"prefix\":8", "\"prefix\":\"8\"") + "," + other + "]")) {
			peerHost(PEER_NICS, nics);
			assertFails(7, "haSubnet", peer());
		}
		peerHost(PEER_NICS, "[" + other + "," + registered + "]");
		assertPasses("登記的位址在同網段的網卡上");
	}

	@Test
	void probe_inUse_true() throws Exception {
		Future<String> request = answerProbe("{\"inUse\":true}");
		assertEquals(Boolean.TRUE, prober.probe(VIP, "eth1"));
		assertEquals(JSON.readTree("{\"ip\":\"" + VIP + "\",\"interface\":\"eth1\"}"), JSON.readTree(request.get(10, TimeUnit.SECONDS)));
	}

	@Test
	void probe_free_false() throws Exception {
		Future<String> request = answerProbe("{\"inUse\":false}");
		assertEquals(Boolean.FALSE, prober.probe(VIP, "eth1"));
		request.get(10, TimeUnit.SECONDS);
	}

	@Test
	void probe_timeout_null() throws Exception {
		assertEquals(10_000, prober.probeWaitMs);
		prober.probeWaitMs = 300;
		long start = System.nanoTime();
		assertNull(prober.probe(VIP, "eth1"));
		long elapsed = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
		assertTrue(elapsed >= 300 && elapsed < 5_000, elapsed + " ms");

		// 看不懂的答案不可以當成沒有人用
		prober.probeWaitMs = 2_000;
		for (String answer : List.of("{}", "{\"inUse\":null}", "{\"inUse\":\"false\"}", "{\"inUse\":false}x")) {
			Future<String> request = answerProbe(answer);
			assertNull(prober.probe(VIP, "eth1"), answer);
			request.get(10, TimeUnit.SECONDS);
		}

		// 請求寫不進去：不丟例外，也不等
		prober.probeWaitMs = 10_000;
		try (Stream<Path> files = Files.list(probeDir())) {
			for (Path file : files.toList()) {
				Files.delete(file);
			}
		}
		Files.delete(probeDir());
		Files.writeString(probeDir(), "");
		assertTimeout(Duration.ofSeconds(5), () -> assertNull(prober.probe(VIP, "eth1")));
	}

	@Test
	void probe_cleansFiles() throws Exception {
		Future<String> request = answerProbe("{\"inUse\":false}");
		assertEquals(Boolean.FALSE, prober.probe(VIP, "eth1"));
		request.get(10, TimeUnit.SECONDS);
		assertEquals(List.of(), probeFiles(), "有答案");

		// 以前逾時之後才到的答案：超過 1 分鐘的刪掉，其他的可能還有人在等，也不可以拿來當這一次的答案
		Path late = probeDir().resolve(OTHER + ".res");
		Path recent = probeDir().resolve(ID + ".res");
		Files.writeString(late, "{\"inUse\":true}");
		Files.setLastModifiedTime(late, FileTime.fromMillis(System.currentTimeMillis() - 120_000));
		Files.writeString(recent, "{\"inUse\":true}");
		prober.probeWaitMs = 50;
		assertNull(prober.probe(VIP, "eth1"));
		assertEquals(List.of(ID + ".res"), probeFiles(), "沒有人回答");
		Files.delete(recent);

		// 等待中被中斷：馬上回，旗標留給呼叫端
		prober.probeWaitMs = 10_000;
		Thread waiting = Thread.currentThread();
		Future<?> interrupter = executor.submit(() -> {
			awaitProbeRequest();
			waiting.interrupt();
			return null;
		});
		long start = System.nanoTime();
		Boolean answer = prober.probe(VIP, "eth1");
		boolean interrupted = Thread.interrupted();
		interrupter.get(10, TimeUnit.SECONDS);
		assertNull(answer);
		assertTrue(interrupted);
		assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) < 5_000);
		assertEquals(List.of(), probeFiles(), "被中斷");
	}

	@Test
	void item8_localInUse() throws IOException {
		localInUse = true;
		assertFails(8, "haUsed", null);
		assertEquals(List.of(VIP + " eth1"), localProbes);
		assertEquals(List.of(HOST_PATH, VERSION_PATH), calledPaths(), "已經知道有人用，不必問對方");
	}

	@Test
	void item8_peerInUse() throws IOException {
		replies.put(PROBE_PATH, PROBE_FREE.replace("false", "true"));
		assertFails(8, "haUsed", null);
		assertEquals(List.of(VERSION_PATH, HOST_PATH, PROBE_PATH), calls.stream().map(Call::path).toList());
	}

	@Test
	void item8_noAnswer() throws IOException {
		localInUse = null;
		assertFails(8, "haFailed", null);
		assertEquals(List.of(HOST_PATH, VERSION_PATH), calledPaths());

		localInUse = false;
		for (String body : List.of("", "<html>login</html>", "[]", "null", "{}", PROBE_FREE + "x", PROBE_FREE.replace("false", "null"),
				PROBE_FREE.replace("false", "\"false\""), PROBE_FREE.replace("false", "0"), PROBE_FREE.replace("inUse", "other"),
				PROBE_FREE.replace("true", "false"), PROBE_FREE.replace("true", "\"true\""), "{\"success\":true,\"obj\":null}")) {
			replies.put(PROBE_PATH, body);
			assertFails(8, "haFailed", null);
		}
		replies.put(PROBE_PATH, PROBE_FREE);
		for (int status : new int[] { 302, 404, 500 }) {
			statuses.put(PROBE_PATH, status);
			assertFails(8, "haFailed", null);
		}
		statuses.clear();
		droppedPath = PROBE_PATH;
		assertFails(8, "haFailed", null);
		droppedPath = null;

		// 對方自己要等探測，讀取逾時要比它長
		assertTrue(service.probeReadTimeoutMs > prober.probeWaitMs);
		int timeout = service.probeReadTimeoutMs;
		service.probeReadTimeoutMs = 300;
		slowPath = PROBE_PATH;
		assertFails(8, "haFailed", null);
		slowPath = null;
		service.probeReadTimeoutMs = timeout;
		assertEquals(List.of(HOST_PATH, PROBE_PATH, VERSION_PATH), calledPaths(), "第 8 項沒過就不往下做，也不跟隨轉址");
		assertPasses("有明確的答案");
	}

	@Test
	void item9_different() throws IOException {
		addHttp(sql, "row1");
		assertFails(9, "haSyncFirst", null);
		syncToStandby(List.of("http"));
		addHttp(standbySql, "row1");
		assertFails(9, "haSyncFirst", null);
		assertNotApplied();
		syncToStandby(List.of("http"));
		assertPasses("重新同步之後");
	}

	@Test
	void item9_unknown() throws IOException {
		statuses.put(SYNC_PATH, 404);
		assertFails(9, "haSyncUnknown", null);
		sync.markFailed(remote.getId(), List.of("cert"));
		assertFails(9, "haSyncUnknown", null);
		assertNotApplied();
	}

	@Test
	void item9_freshDb_writesNothing() throws IOException {
		for (Setting row : sql.findAll(Setting.class)) {
			settings.remove(row.getKey());
		}
		assertEquals(List.of(), settingRows());
		assertFails(9, "haSyncFirst", null);
		assertEquals(List.of(), settingRows());
		assertNull(sync.nodeId());
		assertEquals(List.of(HOST_PATH, PROBE_PATH, VERSION_PATH), calledPaths());
	}

	@Test
	void item9_pendingNotResynced() throws IOException {
		sync.markFailed(remote.getId(), List.of("server"));
		assertBaselineSame();
		assertFails(9, "haSyncFirst", null);
		assertNotApplied();
	}

	@Test
	void item9_onlyStandbyFailed() throws IOException {
		standbySync.markFailed(masterId, List.of("cert"));
		assertEquals(Map.of(), sync.pending(remote.getId()));
		assertBaselineSame();
		assertFails(9, "haSyncFirst", null);
		assertNotApplied();
	}

	@Test
	void item9_onlyOtherCategoryResynced() throws IOException {
		markBothFailed(List.of("http", "server"));
		syncToStandby(List.of("http"));
		assertEquals(Map.of("http", "resynced", "server", "failed"), sync.pending(remote.getId()));
		assertBaselineSame();
		assertFails(9, "haSyncFirst", null);
		assertNotApplied();

		syncToStandby(List.of("server"));
		assertNull(service.precheck(superAdmin, remote, VIP));
		assertPending(Map.of(), Map.of());
	}

	@Test
	void item9_otherSourceFullSync_stillRefused() throws IOException {
		Map<String, String> resynced = Map.of("server", "resynced");
		markBothFailed(List.of("server"));
		syncToStandby(List.of("server"));

		// 另一台 C 把 9 類都同步到備機
		addHttp(standbySql, "from-c");
		standbySync.commitSelf(UUID.randomUUID().toString(), ALL);
		standbySync.markResynced(OTHER, ALL);
		assertPending(resynced, resynced);
		assertFails(9, "haSyncFirst", null);
		assertNotApplied();
		assertPending(resynced, resynced);

		syncToStandby(ALL);
		assertNull(service.precheck(superAdmin, remote, VIP));
		assertPending(Map.of(), Map.of());
	}

	@Test
	void item10_sendsSourceIdAndCategories() throws IOException {
		assertPasses("沒有待套用也要套用一次");
		Map<String, String> form = new HashMap<>(applyForm());
		assertEquals("", form.remove("clearPending"));
		assertEquals(Map.of("creditKey", CREDIT_KEY, "sourceId", masterId), form);

		sync.markFailed(remote.getId(), List.of("server", "cert"));
		standbySync.markFailed(masterId, List.of("http", "server"));
		syncToStandby(ALL);
		calls.clear();
		assertNull(service.precheck(superAdmin, remote, VIP));
		assertEquals(Map.of("creditKey", CREDIT_KEY, "sourceId", masterId, "clearPending", "http,server,cert"), applyForm());
		assertEquals(1, calls.stream().filter(call -> SYNC_PATH.equals(call.path())).count());
		assertPending(Map.of(), Map.of());
	}

	@Test
	void item10_pendingResynced_okClearsBoth() throws IOException {
		// 別組不動
		sync.markFailed(OTHER, List.of("server"));
		standbySync.markFailed(OTHER, List.of("server"));
		List<String> before = settingRows();
		List<String> standbyBefore = rows(standbySql);
		Map<String, String> files = haFiles();
		markBothFailed(List.of("server", "cert"));
		// 只標記，基準不變：成功後兩端都應該和標記之前完全相同
		sync.markResynced(remote.getId(), ALL);
		standbySync.markResynced(masterId, ALL);
		Map<String, String> resynced = Map.of("server", "resynced", "cert", "resynced");
		assertPending(resynced, resynced);

		assertNull(service.precheck(superAdmin, remote, VIP));
		assertPending(Map.of(), Map.of());
		assertEquals(before, settingRows());
		assertEquals(standbyBefore, rows(standbySql));
		assertEquals(files, haFiles());
	}

	@Test
	void item10_failsAgain_keepsPending() throws IOException {
		Map<String, String> resynced = Map.of("server", "resynced");
		markBothFailed(List.of("server"));
		syncToStandby(List.of("server"));
		applied = new HaApplyResult(false, "check", false, "check failed");
		assertFails(10, "haPreflight", "check failed");
		assertFails(10, "haPreflight", "check failed");
		assertPending(resynced, resynced);

		applied = APPLIED;
		assertNull(service.precheck(superAdmin, remote, VIP));
		assertPending(Map.of(), Map.of());
	}

	@Test
	void item10_replyLost_thenRetryClears() throws IOException {
		assertEquals(300_000, service.applyReadTimeoutMs);
		Map<String, String> resynced = Map.of("server", "resynced");
		for (boolean dropped : new boolean[] { true, false }) {
			markBothFailed(List.of("server"));
			syncToStandby(List.of("server"));
			assertPending(resynced, resynced);
			List<String> before = settingRows();
			if (dropped) {
				droppedPath = APPLY_PATH;
			} else {
				service.applyReadTimeoutMs = 1_500;
				slowPath = APPLY_PATH;
			}
			assertEquals(new HaCheckFail(10, "remoteStr.haFailed", null), service.precheck(superAdmin, remote, VIP));
			// 備機其實做完了，主機不知道就不可以清
			assertPending(resynced, Map.of());
			assertEquals(before, settingRows());

			droppedPath = null;
			slowPath = null;
			service.applyReadTimeoutMs = 300_000;
			assertNull(service.precheck(superAdmin, remote, VIP));
			assertPending(Map.of(), Map.of());
		}
	}

	@Test
	void item10_unclearReply_failed() throws IOException {
		markBothFailed(List.of("server"));
		syncToStandby(List.of("server"));
		for (String body : List.of("", "<html>login</html>", "[]", "null", "{}", APPLY_OK + "x", "{\"success\":true}",
				"{\"success\":true,\"obj\":null}", APPLY_OK.replace("\"ok\":true", "\"ok\":\"true\""),
				APPLY_OK.replace("\"ok\":true", "\"ok\":1"), APPLY_OK.replace("\"ok\":true", "\"ok\":null"),
				APPLY_OK.replace("\"success\":true", "\"success\":\"true\""),
				// 失敗但沒有原因
				APPLY_OK.replace("\"ok\":true", "\"ok\":false"),
				APPLY_OK.replace("\"ok\":true", "\"ok\":false").replace("\"reason\":null", "\"reason\":\" \""))) {
			replies.put(APPLY_PATH, body);
			assertFails(10, "haFailed", null);
		}
		replies.put(APPLY_PATH, APPLY_OK);
		for (int status : new int[] { 302, 404, 500 }) {
			statuses.put(APPLY_PATH, status);
			assertFails(10, "haFailed", null);
		}
		// 內容本身是合格的：上面不是因為它才失敗
		statuses.clear();
		assertNull(service.precheck(superAdmin, remote, VIP));
	}

	@Test
	void item10_standbyApplyFails() throws IOException {
		String check = fillArgs(messages.get("remoteStr.haCheck"), "nginx: [emerg] unknown directive");
		String reload = fillArgs(messages.get("remoteStr.haReloadUnknown"), "timeout");
		applied = new HaApplyResult(false, "check", false, check);
		assertFails(10, "haPreflight", check);
		applied = new HaApplyResult(false, "reload", true, reload);
		assertFails(10, "haPreflight", reload);

		// 對方明確拒絕，沒有套用
		replies.put(APPLY_PATH, "{\"success\":false,\"status\":\"500\",\"msg\":\"denied\"}");
		assertFails(10, "haPreflight", "denied");
		replies.put(APPLY_PATH, "{\"success\":false,\"status\":\"500\"}");
		assertFails(10, "haPreflight", "-");

		// 對方給的文字最多 200 個字，不可切壞一個字；也不會跟著物件印進 log
		String emoji = "\uD83D\uDE00";
		replies.put(APPLY_PATH, "{\"success\":false,\"msg\":\"" + emoji.repeat(201) + "\"}");
		assertFails(10, "haPreflight", emoji.repeat(200));
		replies.remove(APPLY_PATH);
		applied = new HaApplyResult(false, "check", false, emoji.repeat(201));
		assertFails(10, "haPreflight", emoji.repeat(200));
		assertEquals("HaCheckFail[item=10, key=remoteStr.haPreflight]", check(superAdmin, remote, VIP).toString());
	}

	@Test
	void item10_failedWhileApplying_keepsPending() throws IOException {
		markBothFailed(List.of("server"));
		syncToStandby(List.of("server"));
		// 等對方時持鎖的話，這裡會卡到逾時
		service.applyReadTimeoutMs = 5_000;
		onApply = () -> sync.markFailed(remote.getId(), List.of("http"));
		assertEquals(new HaCheckFail(9, "remoteStr.haSyncFirst", null), service.precheck(superAdmin, remote, VIP));
		assertEquals(Map.of("http", "failed", "server", "resynced"), sync.pending(remote.getId()));

		syncToStandby(List.of("http"));
		onApply = () -> sync.markFailed(remote.getId(), List.of("server"));
		assertEquals(new HaCheckFail(9, "remoteStr.haSyncFirst", null), service.precheck(superAdmin, remote, VIP));
		assertEquals(Map.of("http", "resynced", "server", "failed"), sync.pending(remote.getId()), "同一類又失敗");
	}

	@Test
	void order_stopsAtFirstFailure() throws IOException {
		Files.delete(hostFile());
		assertEquals(new HaCheckFail(3, "remoteStr.haFormat", null), check(superAdmin, remote, "abc"));
		assertNoCalls();
		assertFails(6, "haMissing", local);
	}

	@Test
	void logs_haveNoCreditKeyOrReplyContent() throws IOException {
		Logger logger = (Logger) LoggerFactory.getLogger(HaEnableService.class);
		ListAppender<ILoggingEvent> appender = new ListAppender<>();
		appender.start();
		logger.addAppender(appender);
		try {
			// 解析失敗的例外會帶出讀不懂的那個字
			replies.put(VERSION_PATH, "replysecret958");
			assertFails(5, "haUnreachable", peer());
			statuses.put(VERSION_PATH, 500);
			assertFails(5, "haUnreachable", peer());
			droppedPath = VERSION_PATH;
			assertFails(5, "haUnreachable", peer());
		} finally {
			logger.detachAppender(appender);
			appender.stop();
		}
		assertEquals(3, appender.list.size());
		assertNoSecrets(appender.list);
	}

	@Test
	void logs_probeAndApplyReplies_haveNoCreditKeyOrContent() throws IOException {
		Logger logger = (Logger) LoggerFactory.getLogger(HaEnableService.class);
		ListAppender<ILoggingEvent> appender = new ListAppender<>();
		appender.start();
		logger.addAppender(appender);
		try {
			String probeFree = replies.put(PROBE_PATH, "replysecret958");
			assertFails(8, "haFailed", null);
			statuses.put(PROBE_PATH, 500);
			assertFails(8, "haFailed", null);
			droppedPath = PROBE_PATH;
			assertFails(8, "haFailed", null);

			droppedPath = null;
			statuses.clear();
			replies.put(PROBE_PATH, probeFree);
			replies.put(APPLY_PATH, "replysecret958");
			assertFails(10, "haFailed", null);
			statuses.put(APPLY_PATH, 500);
			assertFails(10, "haFailed", null);
			droppedPath = APPLY_PATH;
			assertFails(10, "haFailed", null);
		} finally {
			logger.detachAppender(appender);
			appender.stop();
		}
		// 第 8 項每次另有一筆說明是哪一台沒有答案
		assertEquals(9, appender.list.size());
		assertNoSecrets(appender.list);
	}

	private static void assertNoSecrets(List<ILoggingEvent> events) {
		for (ILoggingEvent event : events) {
			String text = event.getFormattedMessage()
					+ (event.getThrowableProxy() == null ? "" : ThrowableProxyUtil.asString(event.getThrowableProxy()));
			assertFalse(text.contains(CREDIT_KEY));
			assertFalse(text.contains("replysecret958"));
		}
	}

	private void assertPasses(String reason) throws IOException {
		assertNull(check(superAdmin, remote, VIP), reason);
	}

	private void assertFails(int item, String key, String arg) throws IOException {
		String full = "remoteStr." + key;
		assertNotNull(messages.get(full), full);
		assertEquals(new HaCheckFail(item, full, arg), check(superAdmin, remote, VIP));
	}

	/** 不論結果，兩台的 setting 表與 home/ha/ 的內容都要和檢查前一樣 */
	private HaCheckFail check(Admin admin, Remote b, String vip) throws IOException {
		List<String> rows = settingRows();
		List<String> standbyRows = rows(standbySql);
		Map<String, String> files = haFiles();
		HaCheckFail result = service.precheck(admin, b, vip);
		assertEquals(rows, settingRows());
		assertEquals(standbyRows, rows(standbySql));
		assertEquals(files, haFiles());
		return result;
	}

	private void assertNoCalls() {
		assertEquals(List.of(), calls);
	}

	/** 呼叫過的路徑，不重複 */
	private List<String> calledPaths() {
		return calls.stream().map(Call::path).distinct().sorted().toList();
	}

	private String peer() {
		return "127.0.0.1:" + remote.getPort();
	}

	/** 對方的 ha/host 只改這一處，其他都是合格的 */
	private void peerHost(String from, String to) {
		assertTrue(HOST.contains(from), from);
		replies.put(HOST_PATH, HOST.replace(from, to));
	}

	/** 一個釋放請求；confirmed 時另有 VIP 已不在網卡上的回執 */
	private void writeRelease(boolean confirmed) throws IOException {
		settings.set(PENDING, ID);
		String request = "{\"id\":\"" + ID + "\",\"vip\":\"127.0.0.200\",\"time\":1790000000500";
		Files.writeString(home.resolve("ha/release.req"), request + "}");
		if (confirmed) {
			Files.writeString(home.resolve("ha/released.json"), request + ",\"held\":false}");
		}
	}

	private void writeHost(long time, String interfaces) throws IOException {
		Files.writeString(hostFile(), "{\"time\":" + time + ",\"interfaces\":" + interfaces + "}");
	}

	/** 網卡清單另外加上 VIP，像 keepalived 加在同一張網卡上那樣 */
	private static String withVip(String nics) {
		String iface = nics.contains("eth1") ? "eth1" : "eth0";
		return nics.substring(0, nics.length() - 1) + "," + nic(iface, VIP, 8) + "]";
	}

	/** 檢查開始之後 keepalived 服務才重寫 host.json；換檔和真的一樣是 rename */
	private Future<?> rewriteHostSoon(String nics) {
		return executor.submit(() -> {
			TimeUnit.MILLISECONDS.sleep(500);
			Path next = home.resolve("ha/.host.json.next");
			Files.writeString(next, "{\"time\":" + System.currentTimeMillis() + ",\"interfaces\":" + nics + "}");
			return Files.move(next, hostFile(), StandardCopyOption.ATOMIC_MOVE);
		});
	}

	private Path hostFile() {
		return home.resolve("ha/host.json");
	}

	private static String nic(String name, String address, int prefix) {
		return "{\"name\":\"" + name + "\",\"address\":\"" + address + "\",\"prefix\":" + prefix + "}";
	}

	/** 整張 setting 表；轉成字串，之後改了資料列也不會跟著變 */
	private List<String> settingRows() {
		return rows(sql);
	}

	private static List<String> rows(InMemorySqlHelper helper) {
		return helper.findAll(Setting.class).stream().map(row -> row.getKey() + "=" + row.getValue()).toList();
	}

	/** home/ha/ 裡的檔名與內容 */
	private Map<String, String> haFiles() throws IOException {
		Map<String, String> contents = new TreeMap<>();
		try (Stream<Path> files = Files.list(home.resolve("ha"))) {
			for (Path file : files.toList()) {
				contents.put(file.getFileName().toString(), Files.readString(file));
			}
		}
		return contents;
	}

	/** 沒有啟用時的普通同步成功，在兩端留下的基準與待套用；資料本身由各測試準備 */
	private void syncToStandby(List<String> categories) {
		String syncId = UUID.randomUUID().toString();
		standbySync.commitSelf(syncId, categories);
		standbySync.markResynced(masterId, categories);
		sync.commitSource(remote.getId(), syncId, sync.fingerprints(categories));
		sync.markResynced(remote.getId(), categories);
	}

	/** 上一次啟用期間套用失敗，兩端都會留下 */
	private void markBothFailed(List<String> categories) {
		sync.markFailed(remote.getId(), categories);
		standbySync.markFailed(masterId, categories);
	}

	private void assertPending(Map<String, String> primary, Map<String, String> standby) {
		assertEquals(primary, sync.pending(remote.getId()), "主機那端");
		assertEquals(standby, standbySync.pending(masterId), "備機那端");
	}

	/** 確定接下來的失敗不是因為基準不同 */
	private void assertBaselineSame() {
		assertEquals("same", sync.pairState(remote).baseline());
	}

	private void assertNotApplied() {
		assertFalse(calledPaths().contains(APPLY_PATH));
	}

	/** 唯一一次 applyConf 帶的欄位 */
	private Map<String, String> applyForm() {
		List<Call> applies = calls.stream().filter(call -> APPLY_PATH.equals(call.path())).toList();
		assertEquals(1, applies.size());
		return form(applies.get(0).body());
	}

	private static void addHttp(InMemorySqlHelper helper, String id) {
		Http http = new Http();
		http.setId(id);
		helper.insertOrUpdate(http);
	}

	/** 備機真的端點：creditKey 換成帳號，再照自己的資料庫回答 */
	private String standbyReply(String path, Map<String, String> form) {
		FakeContext context = new FakeContext(path).method("POST");
		form.forEach((name, value) -> context.param(name, value));
		ContextHolder.currentSet(context);
		try {
			if (path.equals(APPLY_PATH)) {
				standby.applyConf(form.get("sourceId"), form.get("clearPending"));
			} else {
				standby.syncState(form.get("sourceId"));
			}
		} finally {
			ContextHolder.currentRemove();
		}
		return context.outputText();
	}

	private static Map<String, String> form(String body) {
		Map<String, String> form = new HashMap<>();
		for (String pair : body.split("&")) {
			String[] parts = pair.split("=", 2);
			form.put(URLDecoder.decode(parts[0], UTF_8), parts.length < 2 ? "" : URLDecoder.decode(parts[1], UTF_8));
		}
		return form;
	}

	/** 代替 keepalived 服務：等請求出現就收走，再寫下答案；回傳請求的內容 */
	private Future<String> answerProbe(String answer) {
		return executor.submit(() -> {
			Path request = awaitProbeRequest();
			String name = request.getFileName().toString();
			String id = name.substring(0, name.length() - ".req".length());
			assertEquals(id, UUID.fromString(id).toString());
			String content = Files.readString(request);
			Files.delete(request);
			Path temp = Files.writeString(probeDir().resolve("." + id + ".res.1"), answer);
			Files.move(temp, probeDir().resolve(id + ".res"), StandardCopyOption.ATOMIC_MOVE);
			return content;
		});
	}

	private Path awaitProbeRequest() throws Exception {
		long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
		while (System.nanoTime() < deadline) {
			for (String name : probeFiles()) {
				if (name.endsWith(".req")) {
					return probeDir().resolve(name);
				}
			}
			Thread.sleep(5);
		}
		return fail("等不到請求");
	}

	private Path probeDir() {
		return home.resolve("ha/probe");
	}

	private List<String> probeFiles() throws IOException {
		if (!Files.isDirectory(probeDir())) {
			return List.of();
		}
		try (Stream<Path> files = Files.list(probeDir())) {
			return files.map(file -> file.getFileName().toString()).sorted().toList();
		}
	}

	/** 一直連到連不上為止；回傳的連線關掉前佇列都是滿的 */
	private static List<Socket> fillBacklog(ServerSocket full) throws IOException {
		List<Socket> waiting = new ArrayList<>();
		for (int i = 0; i < 64; i++) {
			Socket socket = new Socket();
			try {
				socket.connect(full.getLocalSocketAddress(), 200);
				waiting.add(socket);
			} catch (SocketTimeoutException e) {
				socket.close();
				return waiting;
			}
		}
		return fail("等候佇列塞不滿");
	}

	private void awaitReplyNow() {
		try {
			replyNow.await(4, TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}
}
