package com.cym.service;

import static com.cym.utils.MessageArgs.fillArgs;
import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Collectors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.controller.adminPage.HaController;
import com.cym.ext.HaConfig;
import com.cym.model.Setting;
import com.cym.service.HaRequestService.Result;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

/**
 * E-1004：主備要求的送出與取消。兩台各有自己的資料庫、目錄與本機 HttpServer，端點是真的 HaController；
 * 只代替位址探測。第一台是 127.0.0.1、第二台是 127.0.0.2，同一個埠。
 */
class HaRequestServiceTest {
	private static final String PRIMARY = "127.0.0.1";
	private static final String STANDBY = "127.0.0.2";
	private static final String VIP = "127.0.0.100";
	private static final String INVITE = "/adminPage/remote/ha/invite";
	private static final String WITHDRAW = "/adminPage/remote/ha/withdraw";
	private static final String ID = "0123456789abcdef0123456789abcdef";
	private static final String OTHER_ID = "fedcba9876543210fedcba9876543210";
	private static final ObjectMapper JSON = new ObjectMapper();

	@TempDir
	Path home;

	/** 兩台共用的時鐘；host.json 是否過期看真的時間，不受它影響 */
	private final AtomicLong now = new AtomicLong(1_800_000_000_000L);
	private final ExecutorService executor = Executors.newCachedThreadPool();
	private Node first;
	private Node second;

	private final class Node {
		private final String ip;
		private final InMemorySqlHelper sql = new InMemorySqlHelper();
		/** 記憶體的替身不能同時讀寫，所以整個鎖住 */
		private final SettingService settings = new SettingService() {
			@Override
			public synchronized void set(String key, String value) {
				super.set(key, value);
			}

			@Override
			public synchronized String get(String key) {
				return super.get(key);
			}

			@Override
			public synchronized void remove(String key) {
				super.remove(key);
			}

			@Override
			public synchronized void applyChanges(Map<String, String> set, Set<String> remove) {
				super.applyChanges(set, remove);
			}
		};
		private final MessageUtils messages = TestMessages.load();
		private final HaRequestService requests = new HaRequestService();
		private final HaController controller = new HaController();
		private final HaService ha = new HaService() {
			@Override
			public Boolean probe(String address, String iface) {
				probes.add(address + " " + iface);
				probing.countDown();
				await(answerProbe);
				return inUse;
			}
		};
		/** 探測的答案；null 是沒有明確的答案 */
		private volatile Boolean inUse = false;
		private final List<String> probes = new CopyOnWriteArrayList<>();
		private final CountDownLatch probing = new CountDownLatch(1);
		/** 換成沒有放開的，探測就會停在那裡 */
		private volatile CountDownLatch answerProbe = new CountDownLatch(0);
		/** 收到的請求：路徑與參數 */
		private final List<Map<String, String>> calls = new CopyOnWriteArrayList<>();
		/** 不是 null 時代替連線的來源 */
		private volatile String source;
		/** 不是 null 時 invite 不經控制器，直接回這個內容 */
		private volatile String canned;
		private volatile int cannedStatus = 200;
		/** 處理完 invite 就斷線，不回應 */
		private volatile boolean dropReply;
		private HttpServer server;

		private Node(String ip) throws IOException {
			this.ip = ip;
			settings.sqlHelper = sql;
			messages.setSettingService(settings);
			ha.homeConfig = new HomeConfig();
			ha.homeConfig.home = home.resolve(ip) + "/";
			ha.settingService = settings;
			ha.versionConfig = new VersionConfig();
			ha.versionConfig.currentVersion = "9.9.9";
			HaEnableService enable = new HaEnableService();
			enable.haService = ha;
			enable.settingService = settings;
			enable.hostWaitMs = 100;
			enable.hostPollMs = 20;
			requests.settingService = settings;
			requests.haService = ha;
			requests.haEnableService = enable;
			requests.versionConfig = ha.versionConfig;
			requests.m = messages;
			requests.clock = now::get;
			ReflectUtil.setFieldValue(controller, "haRequestService", requests);
			ReflectUtil.setFieldValue(controller, "m", messages);
			Files.createDirectories(ha.haDir());
			host(System.currentTimeMillis(), nic("eth0", ip, 8));
		}

		private void listen(int port) throws IOException {
			server = HttpServer.create(new InetSocketAddress(ip, port), 0);
			server.createContext("/", exchange -> {
				try (exchange) {
					String path = exchange.getRequestURI().getPath();
					Map<String, String> params = form(new String(exchange.getRequestBody().readAllBytes(), UTF_8));
					params.put("path", path);
					params.put("method", exchange.getRequestMethod());
					calls.add(params);
					boolean invite = INVITE.equals(path);
					String reply = invite && canned != null ? canned
							: answer(path, params, source != null ? source : exchange.getRemoteAddress().getAddress().getHostAddress());
					if (invite && dropReply) {
						return;
					}
					int status = invite && canned != null ? cannedStatus : 200;
					if (status == 302) {
						exchange.getResponseHeaders().set("Location", "/adminPage/login");
					}
					byte[] bytes = reply.getBytes(UTF_8);
					exchange.sendResponseHeaders(status, bytes.length == 0 ? -1 : bytes.length);
					exchange.getResponseBody().write(bytes);
				}
			});
			server.setExecutor(executor);
			server.start();
		}

		private String answer(String path, Map<String, String> params, String from) {
			FakeContext context = new FakeContext(path) {
				@Override
				public String remoteIp() {
					return from;
				}
			};
			ContextHolder.currentSet(context);
			try {
				JsonResult<?> result = INVITE.equals(path)
						? controller.invite(params.get("id"), params.get("version"), params.get("protocol"), params.get("port"),
								params.get("primaryIp"), params.get("standbyIp"), params.get("vip"))
						: controller.withdraw(params.get("id"));
				assertNotNull(result);
				return context.outputText();
			} finally {
				ContextHolder.currentRemove();
			}
		}

		private void host(long time, String... nics) throws IOException {
			Files.writeString(ha.haDir().resolve("host.json"),
					"{\"time\":" + time + ",\"interfaces\":[" + String.join(",", nics) + "]}\n");
		}

		private JsonNode status(boolean superAdmin) {
			// 經過文字：直接轉的話整數與長整數的節點不相等
			return json(JSON.valueToTree(requests.status(superAdmin)).toString());
		}

		private Map<String, String> rows() {
			return sql.findAll(Setting.class).stream().collect(Collectors.toMap(Setting::getKey, Setting::getValue));
		}

		private String text(String key, String arg) {
			return fillArgs(messages.get("remoteStr." + key), arg);
		}

		private List<Map<String, String>> received(String path) {
			return calls.stream().filter(call -> path.equals(call.get("path"))).toList();
		}
	}

	@BeforeEach
	void setUp() throws IOException {
		first = new Node(PRIMARY);
		second = new Node(STANDBY);
		second.listen(0);
		first.listen(port());
	}

	@AfterEach
	void tearDown() {
		first.answerProbe.countDown();
		second.answerProbe.countDown();
		first.server.stop(0);
		second.server.stop(0);
		executor.shutdownNow();
	}

	// ---- 第一台的檢查 ----

	@Test
	void badAddress_pointsAtItsField() {
		String format = first.text("haFormat", null);
		for (String bad : Arrays.asList(null, "", " ", "abc", "1.2.3", "256.1.1.1", " 192.0.2.1", "192.0.2.1/24", "::1", "localhost")) {
			assertField(Map.of("primaryIp", format), "haFormat", request(bad, STANDBY, VIP));
			assertField(Map.of("standbyIp", format), "haFormat", request(PRIMARY, bad, VIP));
			assertField(Map.of("vip", format), "haFormat", request(PRIMARY, STANDBY, bad));
		}
		assertField(Map.of("primaryIp", format, "standbyIp", format, "vip", format), "haFormat", request("", "", ""));
		assertEquals(List.of(), second.calls);
		assertEquals(List.of(), first.probes);
	}

	@Test
	void sameAddressTwice_pointsAtTheLaterField() {
		assertField(Map.of("standbyIp", first.text("haStandbyIpLocal", null)), "haStandbyIpLocal", request(PRIMARY, PRIMARY, VIP));
		assertField(Map.of("vip", first.text("haSamePrimary", null)), "haSamePrimary", request(PRIMARY, STANDBY, PRIMARY));
		assertField(Map.of("vip", first.text("haSameStandby", null)), "haSameStandby", request(PRIMARY, STANDBY, STANDBY));
		assertEquals(List.of(), second.calls);
	}

	@Test
	void primaryIpNotOnThisNode_isRejected() {
		assertField(Map.of("primaryIp", first.text("haPrimaryIpInvalid", null)), "haPrimaryIpInvalid",
				request("127.0.0.9", STANDBY, VIP));
		assertEquals(List.of(), second.calls);
	}

	@Test
	void standbyIpOnThisNode_isRejected() throws IOException {
		first.host(System.currentTimeMillis(), nic("eth0", PRIMARY, 8), nic("eth1", STANDBY, 8));
		assertField(Map.of("standbyIp", first.text("haStandbyIpLocal", null)), "haStandbyIpLocal", request(PRIMARY, STANDBY, VIP));
		assertEquals(List.of(), second.calls);
	}

	@Test
	void vipOnThisNode_isRejected() throws IOException {
		first.host(System.currentTimeMillis(), nic("eth0", PRIMARY, 8), nic("eth1", VIP, 32));
		assertField(Map.of("vip", first.text("haSamePrimary", null)), "haSamePrimary", request(PRIMARY, STANDBY, VIP));
		assertEquals(List.of(), second.calls);
	}

	@Test
	void localHostProblems_haveTheirOwnReason() throws IOException {
		String local = first.messages.get("remoteStr.local");
		Files.delete(first.ha.haDir().resolve("host.json"));
		assertFailed("haMissing", local, request(PRIMARY, STANDBY, VIP));
		first.host(System.currentTimeMillis() - 60_000, nic("eth0", PRIMARY, 8));
		assertFailed("haStale", local, request(PRIMARY, STANDBY, VIP));
		first.host(System.currentTimeMillis(), nic("eth0", PRIMARY, 32), nic("eth1", "127.0.0.9", 8));
		assertFailed("haInterface", local, request(PRIMARY, STANDBY, VIP));
		assertEquals(List.of(), second.calls);
	}

	@Test
	void vipUsedOnThisSide_isRejected() {
		first.inUse = true;
		assertFailed("haUsed", null, request(PRIMARY, STANDBY, VIP));
		first.inUse = null;
		assertFailed("haFailed", null, request(PRIMARY, STANDBY, VIP));
		assertEquals(List.of(VIP + " eth0", VIP + " eth0"), first.probes);
		assertEquals(List.of(), second.calls);
	}

	@Test
	void alreadyPaired_isRejected() {
		pair(first);
		Map<String, String> before = first.rows();
		assertEquals(new Result("remoteStr.haExists", null, Map.of()), request(PRIMARY, STANDBY, VIP));
		assertEquals("enabled", first.requests.phase());
		assertEquals(before, first.rows());

		first.ha.clear();
		first.settings.set("ha.releasePending", "1");
		assertFailed("haExists", null, request(PRIMARY, STANDBY, VIP));
		assertEquals(List.of(), second.calls);
	}

	@Test
	void unusablePageAddress_isRejected() {
		assertFailed("haFailed", null, first.requests.request(PRIMARY, STANDBY, VIP, "ftp", port()));
		assertFailed("haFailed", null, first.requests.request(PRIMARY, STANDBY, VIP, "http", 0));
		assertEquals(List.of(), second.calls);
	}

	// ---- 第二台的檢查 ----

	@Test
	void standbyUnreachable_pointsAtStandbyIp() {
		second.server.stop(0);
		String peer = peer();
		assertField(Map.of("standbyIp", first.text("haUnreachable", peer)), "haUnreachable", peer, request(PRIMARY, STANDBY, VIP));
	}

	@Test
	void standbyProblems_haveTheirOwnReason() throws IOException {
		second.ha.versionConfig.currentVersion = "9.9.8";
		assertRefused("haVersion", null);
		second.ha.versionConfig.currentVersion = "9.9.9";

		Files.delete(second.ha.haDir().resolve("host.json"));
		assertRefused("haMissing", peer());
		second.host(System.currentTimeMillis() - 60_000, nic("eth0", STANDBY, 8));
		assertRefused("haStale", peer());
		second.host(System.currentTimeMillis(), nic("eth0", STANDBY, 32));
		assertRefused("haInterface", peer());
		second.host(System.currentTimeMillis(), nic("eth0", STANDBY, 32), nic("eth1", "127.0.0.9", 8));
		assertRefused("haSubnet", null);
		assertEquals(List.of(), second.probes, "貴的動作放最後");

		second.host(System.currentTimeMillis(), nic("eth0", STANDBY, 8));
		second.inUse = true;
		assertRefused("haUsed", null);
		second.inUse = null;
		assertRefused("haFailed", null);
		second.inUse = false;

		second.settings.set("ha.releasePending", "1");
		assertRefused("haPeerActive", peer());
		second.settings.remove("ha.releasePending");
		assertNull(request(PRIMARY, STANDBY, VIP).key(), "排除之後就能送出");
	}

	@Test
	void vipOnStandby_pointsAtVip() throws IOException {
		second.host(System.currentTimeMillis(), nic("eth0", STANDBY, 8), nic("eth1", VIP, 32));
		assertField(Map.of("vip", first.text("haSameStandby", null)), "haSameStandby", request(PRIMARY, STANDBY, VIP));
		assertNull(second.settings.get("ha.incoming"));
	}

	@Test
	void standbyAlreadyPaired_isRejected() {
		pair(second);
		Map<String, String> before = second.rows();
		assertFailed("haPeerActive", peer(), request(PRIMARY, STANDBY, VIP));
		assertEquals(before, second.rows());
	}

	@Test
	void otherSourceAddress_isShownOnPrimaryIp() {
		second.source = "127.0.0.77";
		assertField(Map.of("primaryIp", first.text("haPrimaryIpSeen", "127.0.0.77")), "haPrimaryIpSeen", "127.0.0.77",
				request(PRIMARY, STANDBY, VIP));
		assertNull(second.settings.get("ha.incoming"));

		second.source = "::ffff:" + PRIMARY;
		assertNull(request(PRIMARY, STANDBY, VIP).key(), "IPv4 對應的 IPv6 寫法是同一個位址");
	}

	@Test
	void untrustedReply_isNeverShown() {
		for (String reason : List.of("<b>evil</b>", "remoteStr.haMailBody", "loginStr.password", "")) {
			second.canned = "{\"success\":false,\"msg\":\"evil\",\"obj\":{\"reason\":\"" + reason + "\",\"seenIp\":\"evil\"}}";
			assertFailed("haFailed", null, request(PRIMARY, STANDBY, VIP));
		}
		second.canned = "{\"success\":false,\"obj\":{\"reason\":\"remoteStr.haPrimaryIpSeen\",\"seenIp\":\"<b>evil</b>\"}}";
		assertFailed("haFailed", null, request(PRIMARY, STANDBY, VIP));
		// 看不懂的回應：舊版沒有這個端點，會轉址到登入頁
		for (String body : List.of("", "<html>login</html>", "[]", "{}", "{\"success\":\"true\"}")) {
			second.canned = body;
			assertFailed("haVersion", null, request(PRIMARY, STANDBY, VIP));
		}
		second.cannedStatus = 302;
		second.canned = "{\"success\":true}";
		assertFailed("haVersion", null, request(PRIMARY, STANDBY, VIP));
	}

	@Test
	void lostReply_leavesNoRequestOnEitherNode() {
		second.dropReply = true;
		assertField(Map.of("standbyIp", first.text("haUnreachable", peer())), "haUnreachable", peer(), request(PRIMARY, STANDBY, VIP));
		assertFalse(second.received(WITHDRAW).isEmpty());
		assertEquals("off", second.requests.phase());
	}

	// ---- 送出之後 ----

	@Test
	void request_waitsForTheStandby() {
		first.settings.set("ha.lastResult", "{\"type\":\"expired\"}");
		assertEquals(new Result(null, null, Map.of()), request(PRIMARY, STANDBY, VIP));

		assertEquals("pending", first.requests.phase());
		assertEquals("incoming", second.requests.phase());
		assertEquals(json("{'phase':'pending','request':{'standbyIp':'127.0.0.2','remainingSeconds':1800},"
				+ "'candidates':[{'address':'127.0.0.1','prefix':8}],'lastResult':null}"), first.status(true));
		assertEquals(json("{'phase':'incoming','request':{'requesterIp':'127.0.0.1','remainingSeconds':1800},"
				+ "'candidates':[{'address':'127.0.0.2','prefix':8}],'lastResult':null}"), second.status(true));

		// 兩台都還沒有啟用，第二台也不留第一台填的備 IP 與 VIP
		assertEquals(Set.of("ha.request"), first.rows().keySet());
		assertEquals(Set.of("ha.incoming"), second.rows().keySet());
		assertFalse(second.settings.get("ha.incoming").contains(VIP));
		assertFalse(second.settings.get("ha.incoming").contains(STANDBY));
		for (Node node : List.of(first, second)) {
			assertFalse(Files.exists(node.ha.haDir().resolve("keepalived.conf")));
		}

		Map<String, String> sent = second.received(INVITE).get(0);
		assertTrue(sent.get("id").matches("[0-9a-f]{32}"));
		assertEquals(Map.of("path", INVITE, "method", "POST", "id", sent.get("id"), "version", "9.9.9", "protocol", "http", "port",
				String.valueOf(port()), "primaryIp", PRIMARY, "standbyIp", STANDBY, "vip", VIP), sent);
	}

	@Test
	void limitedAdmin_onlySeesThePhase() {
		request(PRIMARY, STANDBY, VIP);
		for (Node node : List.of(first, second)) {
			node.settings.set("ha.lastResult", "{\"type\":\"expired\"}");
		}
		assertEquals(json("{'phase':'pending','request':null,'candidates':[],'lastResult':null}"), first.status(false));
		assertEquals(json("{'phase':'incoming','request':null,'candidates':[],'lastResult':null}"), second.status(false));
	}

	@Test
	void request_expiresAfterThirtyMinutes() {
		request(PRIMARY, STANDBY, VIP);
		now.addAndGet(TimeUnit.MINUTES.toMillis(30) - 1_000);
		assertEquals("pending", first.requests.phase());
		assertEquals("incoming", second.requests.phase());
		assertEquals(1, first.status(true).path("request").path("remainingSeconds").intValue());

		now.addAndGet(2_000);
		assertEquals(json("{'phase':'off','request':null,'candidates':[{'address':'127.0.0.1','prefix':8}],"
				+ "'lastResult':{'type':'expired','cause':null,'reason':null,'standbyWritten':false}}"), first.status(true));
		assertNull(first.settings.get("ha.request"));
		// 第二台要留著，才能回答這個要求已過期
		assertEquals("off", second.requests.phase());
		assertNotNull(second.settings.get("ha.incoming"));
		assertTrue(second.status(true).path("request").isNull());
	}

	@Test
	void cancel_withdrawsFromTheStandby() {
		request(PRIMARY, STANDBY, VIP);
		assertEquals(new Result(null, null, Map.of()), first.requests.cancel());
		assertEquals(List.of(second.received(INVITE).get(0).get("id")),
				second.received(WITHDRAW).stream().map(call -> call.get("id")).toList());
		assertNull(first.settings.get("ha.request"));
		assertEquals(json("{'type':'cancelled','cause':null,'reason':null,'standbyWritten':false}"),
				first.status(true).get("lastResult"));
		assertEquals("off", first.requests.phase());
		assertEquals("off", second.requests.phase());
		assertTrue(second.settings.get("ha.incoming").contains("\"cancelled\""), "要留著，才能回答這個要求已取消");

		// 再按一次沒有東西可以取消，也不算失敗
		assertNull(first.requests.cancel().key());
		assertEquals(1, second.received(WITHDRAW).size());

		assertNull(request(PRIMARY, STANDBY, VIP).key());
		assertNull(first.settings.get("ha.lastResult"), "下次送出時清掉");
		assertEquals("incoming", second.requests.phase());
	}

	@Test
	void cancel_standbyDown_stillCancels() {
		request(PRIMARY, STANDBY, VIP);
		second.server.stop(0);
		assertNull(first.requests.cancel().key());
		assertEquals("off", first.requests.phase());
	}

	@Test
	void failedRequest_keepsTheLastResult() {
		request(PRIMARY, STANDBY, VIP);
		first.requests.cancel();
		request("", STANDBY, VIP);
		second.inUse = true;
		request(PRIMARY, STANDBY, VIP);
		assertEquals("cancelled", first.status(true).path("lastResult").path("type").textValue());
	}

	@Test
	void withdraw_needsTheSameIdAndSource() {
		request(PRIMARY, STANDBY, VIP);
		String id = second.received(INVITE).get(0).get("id");
		String before = second.settings.get("ha.incoming");
		second.requests.withdraw(OTHER_ID, PRIMARY);
		second.requests.withdraw(null, PRIMARY);
		second.requests.withdraw(id, "127.0.0.77");
		second.requests.withdraw(id, null);
		assertEquals(before, second.settings.get("ha.incoming"));
		assertEquals("incoming", second.requests.phase());

		second.requests.withdraw(id, PRIMARY);
		assertEquals("off", second.requests.phase());
	}

	@Test
	void newRequest_replacesTheUnconfirmedOne() {
		request(PRIMARY, STANDBY, VIP);
		String old = second.received(INVITE).get(0).get("id");
		now.addAndGet(TimeUnit.MINUTES.toMillis(20));
		assertNull(request(PRIMARY, STANDBY, VIP).key());
		String id = second.received(INVITE).get(1).get("id");
		assertNotEquals(old, id);
		assertTrue(second.settings.get("ha.incoming").contains(id));
		assertEquals(1800, second.status(true).path("request").path("remainingSeconds").intValue());

		second.requests.withdraw(old, PRIMARY);
		assertEquals("incoming", second.requests.phase(), "舊編號不能撤回新的要求");

		assertNull(invite(OTHER_ID, "127.0.0.3").reason(), "別台送來的也一樣，只留最新一筆");
		assertEquals("127.0.0.3", second.status(true).path("request").path("requesterIp").textValue());
	}

	@Test
	void confirmedRequest_isNotReplaced() {
		request(PRIMARY, STANDBY, VIP);
		second.settings.set("ha.incoming", second.settings.get("ha.incoming").replace("\"state\":\"incoming\"", "\"state\":\"confirmed\""));
		String before = second.settings.get("ha.incoming");
		assertEquals("confirmed", second.requests.phase());
		assertTrue(second.status(true).path("request").isNull());
		assertEquals("remoteStr.haPeerActive", invite(OTHER_ID, "127.0.0.3").reason());
		assertEquals("remoteStr.haChecking",
				second.requests.request(STANDBY, PRIMARY, VIP, "http", port()).key(), "已確認的這一台也不能自己送出");
		assertEquals(before, second.settings.get("ha.incoming"));

		// 確認後只等 15 分鐘
		now.addAndGet(TimeUnit.MINUTES.toMillis(15) - 1_000);
		assertEquals("confirmed", second.requests.phase());
		now.addAndGet(2_000);
		assertEquals("off", second.requests.phase());
		assertNull(invite(OTHER_ID, "127.0.0.3").reason());
	}

	@Test
	void enabling_cannotBeCancelledOrReplaced() {
		request(PRIMARY, STANDBY, VIP);
		first.settings.set("ha.request", first.settings.get("ha.request").replace("\"state\":\"pending\"", "\"state\":\"enabling\""));
		String before = first.settings.get("ha.request");
		now.addAndGet(TimeUnit.HOURS.toMillis(1));
		assertEquals("enabling", first.requests.phase());
		assertEquals(new Result("remoteStr.haCancelError", null, Map.of()), first.requests.cancel());
		assertEquals("remoteStr.haChecking", request(PRIMARY, STANDBY, VIP).key());
		assertEquals(before, first.settings.get("ha.request"));
		assertEquals(1, second.calls.size());
	}

	@Test
	void cancel_onTheStandby_isRejected() {
		request(PRIMARY, STANDBY, VIP);
		assertEquals("remoteStr.haCancelError", second.requests.cancel().key());
		assertEquals("incoming", second.requests.phase());
	}

	// ---- 同時進行 ----

	@Test
	void cancelWhileWaitingForTheReply_wins() throws Exception {
		second.answerProbe = new CountDownLatch(1);
		Future<Result> sending = executor.submit(() -> request(PRIMARY, STANDBY, VIP));
		await(second.probing);
		assertEquals("pending", first.requests.phase(), "等回應時不持有狀態鎖");
		assertEquals("remoteStr.haChecking", request(PRIMARY, STANDBY, VIP).key(), "同時只送一個");
		assertNull(first.requests.cancel().key());
		second.answerProbe.countDown();

		assertEquals("remoteStr.haRequestCancelled", sending.get(10, TimeUnit.SECONDS).key());
		assertEquals("off", first.requests.phase());
		// 第一次撤回時第二台還沒存，所以回應之後要再撤回一次
		assertEquals("off", second.requests.phase());
		assertEquals("cancelled", first.status(true).path("lastResult").path("type").textValue());
	}

	@Test
	void secondInviteWhileBusy_isRefused() throws Exception {
		second.answerProbe = new CountDownLatch(1);
		Future<?> busy = executor.submit(() -> invite(ID, PRIMARY));
		await(second.probing);
		assertEquals("remoteStr.haChecking", invite(OTHER_ID, PRIMARY).reason());
		second.answerProbe.countDown();
		busy.get(10, TimeUnit.SECONDS);
		assertTrue(second.settings.get("ha.incoming").contains(ID));
	}

	@Test
	void bothRequestAtOnce_neitherWaitsForTheOther() throws Exception {
		first.source = STANDBY;
		Future<Result> one = executor.submit(() -> request(PRIMARY, STANDBY, VIP));
		Future<Result> two = executor.submit(() -> second.requests.request(STANDBY, PRIMARY, VIP, "http", port()));
		one.get(10, TimeUnit.SECONDS);
		two.get(10, TimeUnit.SECONDS);
		assertFalse("pending".equals(first.requests.phase()) && "pending".equals(second.requests.phase()));
	}

	// ---- 免登入端點收到的內容 ----

	@Test
	void malformedInvite_isRefusedBeforeAnythingElse() {
		Map<String, String> good = Map.of("id", ID, "version", "9.9.9", "protocol", "http", "port", "8080", "primaryIp", PRIMARY,
				"standbyIp", STANDBY, "vip", VIP);
		Map<String, List<String>> bad = Map.of("id", List.of("", "0123", ID.toUpperCase(), ID + "0", ID + "\n"), "version",
				List.of("", "9".repeat(65)), "protocol", List.of("", "ftp", "HTTP"), "port", List.of("", "0", "65536", "-1", "8080a"),
				"primaryIp", List.of("", "abc", " " + PRIMARY, "::1"), "standbyIp", List.of("", "localhost", PRIMARY), "vip",
				List.of("", "1.2.3", VIP + "/8", PRIMARY, STANDBY));
		bad.forEach((name, values) -> {
			for (String value : values) {
				assertEquals("remoteStr.haFormat", invite(with(good, name, value)), name + "=[" + value + "]");
			}
			assertEquals("remoteStr.haFormat", invite(with(good, name, null)), name);
		});
		assertEquals(Map.of(), second.rows());
		assertEquals(List.of(), second.probes);
		assertNull(invite(good));
	}

	// ---- 存下來的內容 ----

	@Test
	void failedResult_isTranslatedWhenRead() {
		first.settings.set("ha.lastResult", "{\"type\":\"failed\",\"cause\":\"check\",\"reason\":{\"key\":\"remoteStr.haStale\","
				+ "\"arg\":\"192.0.2.9:8080\"},\"standbyWritten\":true}");
		for (String lang : List.of("zh_TW", "en_US")) {
			first.settings.set("lang", lang);
			JsonNode result = first.status(true).get("lastResult");
			assertEquals(first.text("haStale", "192.0.2.9:8080"), result.path("reason").textValue());
			assertEquals("check", result.path("cause").textValue());
			assertTrue(result.path("standbyWritten").booleanValue());
		}
	}

	@Test
	void damagedRecords_countAsNone() {
		for (String damaged : List.of("", "x", "[]", "{}", "{\"id\":\"1\"}", "null")) {
			for (String key : List.of("ha.request", "ha.incoming", "ha.lastResult")) {
				first.settings.set(key, damaged);
			}
			assertEquals(json("{'phase':'off','request':null,'candidates':[{'address':'127.0.0.1','prefix':8}],'lastResult':null}"),
					first.status(true), damaged);
		}
		assertNull(request(PRIMARY, STANDBY, VIP).key());
	}

	// ---- 工具 ----

	private int port() {
		return second.server.getAddress().getPort();
	}

	private String peer() {
		return STANDBY + ":" + port();
	}

	private Result request(String primaryIp, String standbyIp, String vip) {
		return first.requests.request(primaryIp, standbyIp, vip, "http", port());
	}

	private HaRequestService.InviteReply invite(String id, String from) {
		return second.requests.invite(id, "9.9.9", "http", "8080", from, STANDBY, VIP, from);
	}

	private String invite(Map<String, String> p) {
		return second.requests.invite(p.get("id"), p.get("version"), p.get("protocol"), p.get("port"), p.get("primaryIp"),
				p.get("standbyIp"), p.get("vip"), PRIMARY).reason();
	}

	private static Map<String, String> with(Map<String, String> params, String name, String value) {
		Map<String, String> changed = new LinkedHashMap<>(params);
		changed.put(name, value);
		return changed;
	}

	private void assertRefused(String key, String arg) {
		assertFailed(key, arg, request(PRIMARY, STANDBY, VIP));
		assertNull(second.settings.get("ha.incoming"), key);
	}

	private void assertFailed(String key, String arg, Result result) {
		assertEquals(new Result("remoteStr." + key, arg, Map.of()), result);
		assertNoRequest();
	}

	private void assertField(Map<String, String> fields, String key, Result result) {
		assertField(fields, key, null, result);
	}

	private void assertField(Map<String, String> fields, String key, String arg, Result result) {
		assertEquals(new Result("remoteStr." + key, arg, fields), result);
		assertNoRequest();
	}

	private void assertNoRequest() {
		assertEquals("off", first.requests.phase());
		assertNull(first.settings.get("ha.request"));
	}

	private static void pair(Node node) {
		node.ha.save(new HaConfig("backup", "127.0.0.200", null, "127.0.0.3", node.ip, "eth0", 8, 56, "Ha1004ab"));
	}

	private static String nic(String name, String address, int prefix) {
		return "{\"name\":\"" + name + "\",\"address\":\"" + address + "\",\"prefix\":" + prefix + "}";
	}

	private static JsonNode json(String text) {
		try {
			return JSON.readTree(text.replace('\'', '"'));
		} catch (IOException e) {
			throw new AssertionError(e);
		}
	}

	private static Map<String, String> form(String body) {
		Map<String, String> params = new LinkedHashMap<>();
		for (String pair : body.split("&")) {
			int equals = pair.indexOf('=');
			if (equals > 0) {
				params.put(pair.substring(0, equals), URLDecoder.decode(pair.substring(equals + 1), UTF_8));
			}
		}
		return params;
	}

	private static void await(CountDownLatch latch) {
		try {
			assertTrue(latch.await(10, TimeUnit.SECONDS));
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}
}
