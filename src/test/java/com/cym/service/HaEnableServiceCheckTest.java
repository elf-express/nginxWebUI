package com.cym.service;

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
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.LoggerFactory;

import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.ext.HaCheckFail;
import com.cym.ext.HaConfig;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.model.Setting;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;
import com.sun.net.httpserver.HttpServer;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.classic.spi.ThrowableProxyUtil;
import ch.qos.logback.core.read.ListAppender;

/**
 * E-958：啟用主備前的檢查。對方用本機 HttpServer 代替，所以它的位址是 127.0.0.1、網段是 127.0.0.0/8。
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
	private final Map<String, String> replies = new ConcurrentHashMap<>(Map.of(VERSION_PATH, VERSION, HOST_PATH, HOST));
	private final Map<String, Integer> statuses = new ConcurrentHashMap<>();
	/** 這個端點要等 4 秒才回，超過測試縮短後的逾時；tearDown 會提早放開 */
	private volatile String slowPath;
	/** 這個端點收到請求後直接斷線 */
	private volatile String droppedPath;
	/** 對方收到 ha/host 時，在回應之前寫進本機 host.json 的時間 */
	private volatile Long hostTimeOnCall;
	private final CountDownLatch replyNow = new CountDownLatch(1);
	private final ExecutorService executor = Executors.newCachedThreadPool();
	private HttpServer server;

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final SettingService settings = new SettingService();
	private final MessageUtils messages = TestMessages.load();
	private final HaService haService = new HaService();
	private final HaEnableService service = new HaEnableService();
	private final Admin superAdmin = new Admin();
	private final Remote remote = new Remote();
	private String local;

	@BeforeEach
	void setUp() throws IOException {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/", exchange -> {
			try (exchange) {
				String path = exchange.getRequestURI().getPath();
				calls.add(new Call(exchange.getRequestMethod(), path, new String(exchange.getRequestBody().readAllBytes(), UTF_8)));
				if (path.equals(droppedPath)) {
					return;
				}
				if (path.equals(slowPath)) {
					awaitReplyNow();
				}
				if (path.equals(HOST_PATH) && hostTimeOnCall != null) {
					writeHost(hostTimeOnCall, LOCAL_NICS);
				}
				// 轉址的目的地一律回合格的內容：跟著轉址就會被當成正常的回應
				boolean moved = path.startsWith("/moved");
				String target = moved ? path.substring("/moved".length()) : path;
				int status = moved ? 200 : statuses.getOrDefault(path, 200);
				if (status == 302) {
					exchange.getResponseHeaders().set("Location", "/moved" + path);
				}
				byte[] bytes = replies.getOrDefault(target, "").getBytes(UTF_8);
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
		service.haService = haService;
		service.versionConfig = new VersionConfig();
		service.versionConfig.currentVersion = "9.9.9";
		service.m = messages;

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
	}

	@AfterEach
	void tearDown() {
		replyNow.countDown();
		server.stop(0);
		executor.shutdownNow();
	}

	@Test
	void items1to7Pass_returnsNull() throws IOException {
		assertPasses("預設的資料");
		String form = "creditKey=" + CREDIT_KEY;
		assertEquals(List.of(new Call("POST", VERSION_PATH, form), new Call("POST", HOST_PATH, form)), calls);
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
		writeRelease(true);
		assertNull(service.precheck(superAdmin, remote, VIP));
		// 留著的話，啟用後再停用會認到這個舊請求
		assertEquals(List.of(), settingRows());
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
		for (ILoggingEvent event : appender.list) {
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

	/** 不論結果，整張 setting 表與 home/ha/ 的內容都要和檢查前一樣 */
	private HaCheckFail check(Admin admin, Remote b, String vip) throws IOException {
		List<String> rows = settingRows();
		Map<String, String> files = haFiles();
		HaCheckFail result = service.precheck(admin, b, vip);
		assertEquals(rows, settingRows());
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

	private Path hostFile() {
		return home.resolve("ha/host.json");
	}

	private static String nic(String name, String address, int prefix) {
		return "{\"name\":\"" + name + "\",\"address\":\"" + address + "\",\"prefix\":" + prefix + "}";
	}

	/** 整張 setting 表；轉成字串，之後改了資料列也不會跟著變 */
	private List<String> settingRows() {
		return sql.findAll(Setting.class).stream().map(row -> row.getKey() + "=" + row.getValue()).toList();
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
