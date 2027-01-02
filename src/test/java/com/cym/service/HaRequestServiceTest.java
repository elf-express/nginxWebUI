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
import java.net.BindException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;
import java.util.function.UnaryOperator;
import java.util.stream.Collectors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.controller.adminPage.HaController;
import com.cym.controller.adminPage.RemoteController;
import com.cym.ext.HaApplyResult;
import com.cym.ext.HaConfig;
import com.cym.model.Admin;
import com.cym.model.Basic;
import com.cym.model.Cert;
import com.cym.model.CertCode;
import com.cym.model.DenyAllow;
import com.cym.model.Http;
import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Password;
import com.cym.model.Remote;
import com.cym.model.Server;
import com.cym.model.Setting;
import com.cym.model.Stream;
import com.cym.model.Template;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.service.HaRequestService.HaRequest;
import com.cym.service.HaRequestService.Result;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

/**
 * E-1004：主備要求的送出、取消、確認與背景啟用。兩台各有自己的資料庫、目錄與本機 HttpServer，端點是真的 HaController；
 * 9 類、帳號與郵件設定也真的打包、傳送、寫入；只代替位址探測、keepalived 服務的回執與 nginx 的套用。第一台是 127.0.0.1、第二台是 127.0.0.2，同一個埠。
 */
class HaRequestServiceTest {
	private static final String PRIMARY = "127.0.0.1";
	private static final String STANDBY = "127.0.0.2";
	private static final String VIP = "127.0.0.100";
	private static final String INVITE = "/adminPage/remote/ha/invite";
	private static final String WITHDRAW = "/adminPage/remote/ha/withdraw";
	private static final String ACCEPT = "/adminPage/remote/ha/accept";
	private static final String VERSION = "/adminPage/remote/version";
	private static final String HOST = "/adminPage/remote/ha/host";
	private static final String PROBE = "/adminPage/remote/ha/probe";
	private static final String APPLY_CONF = "/adminPage/remote/ha/applyConf";
	private static final String APPLY = "/adminPage/remote/ha/apply";
	private static final String RELEASE = "/adminPage/remote/ha/release";
	private static final String SET_PACK = "/adminPage/remote/setAsycPack";
	private static final String SYNC_ACCOUNTS = "/adminPage/remote/ha/syncAccounts";
	private static final String SYNC_MAIL = "/adminPage/remote/ha/syncMail";
	private static final String SYNC_STATE = "/adminPage/remote/ha/syncState";
	/** 啟用時會寫入備機的呼叫，照順序 */
	private static final List<String> STEPS = List.of(SET_PACK, APPLY_CONF, SYNC_ACCOUNTS, SYNC_MAIL, APPLY);
	/** 免登入的端點；其他的都要是配對的主機 */
	private static final Set<String> PUBLIC = Set.of(INVITE, WITHDRAW, ACCEPT);
	/** 不是配對的主機時，AppFilter 會轉到登入頁 */
	private static final String LOGIN = "<login>";
	private static final String CONF = "keepalived.conf";
	private static final String ID = "0123456789abcdef0123456789abcdef";
	private static final String KEY = "0123456789abcdef".repeat(4);
	private static final String OTHER_ID = "fedcba9876543210fedcba9876543210";
	private static final ObjectMapper JSON = new ObjectMapper();

	@TempDir
	Path home;

	/** 兩台共用的時鐘；host.json 是否過期看真的時間，不受它影響 */
	private final AtomicLong now = new AtomicLong(1_800_000_000_000L);
	private final ExecutorService executor = Executors.newCachedThreadPool();
	/** 交給背景的工作；用測試自己的執行緒池跑，結束時會收掉 */
	private final List<Future<?>> background = new CopyOnWriteArrayList<>();
	private Node first;
	private Node second;

	/** 背景、HTTP 與測試的執行緒會同時讀寫 */
	private static final class Db extends InMemorySqlHelper {
		@Override
		public synchronized String insertOrUpdate(Object object) {
			return super.insertOrUpdate(object);
		}

		@Override
		public synchronized <T> void insertAll(List<T> list) {
			list.forEach(this::insertOrUpdate);
		}

		@Override
		public synchronized <T> T findById(String id, Class<T> type) {
			return super.findById(id, type);
		}

		@Override
		public synchronized <T> List<T> findAll(Sort sort, Class<T> type) {
			return super.findAll(sort, type);
		}

		@Override
		public synchronized <T> List<T> findListByQuery(ConditionWrapper conditions, Sort sort, Class<T> type) {
			return super.findListByQuery(conditions, sort, type);
		}

		@Override
		public synchronized void deleteById(String id, Class<?> type) {
			super.deleteById(id, type);
		}

		@Override
		public synchronized void deleteByQuery(ConditionWrapper conditions, Class<?> type) {
			super.deleteByQuery(conditions, type);
		}
	}

	private final class Node {
		private final String ip;
		private final Db sql = new Db();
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

			/** 代替 keepalived 服務：設定檔一刪掉就回執 VIP 已放掉 */
			@Override
			public void removeConf() throws IOException {
				super.removeConf();
				Path request = haDir().resolve("release.req");
				if (Files.exists(request)) {
					ObjectNode receipt = (ObjectNode) JSON.readTree(Files.readString(request));
					receipt.put("held", false);
					Files.writeString(haDir().resolve("released.json"), receipt.toString());
				}
			}
		};
		/** 套用 nginx 設定的結果 */
		private volatile HaApplyResult applied = new HaApplyResult(true, null, false, null);
		private final HaSyncService sync = new HaSyncService() {
			@Override
			public HaApplyResult applyLocal(String operator) {
				return applied;
			}
		};
		private final HaPeerService peers = new HaPeerService();
		private final HaAutoSyncService auto = new HaAutoSyncService();
		private final HaAccountSync accounts = new HaAccountSync();
		private final HaEnableService enable = new HaEnableService();
		private final RemoteController remotes = new RemoteController();
		/** 憑證目錄打包失敗：正式的 CertService 只記 log 並回 null */
		private volatile boolean zipLost;
		/** 做完事情、還沒回應時要做的事 */
		private final Map<String, Runnable> beforeReply = new ConcurrentHashMap<>();
		/** 做完事情後改掉回應；改成 null 就直接斷線 */
		private final Map<String, UnaryOperator<String>> changeReply = new ConcurrentHashMap<>();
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
		/** 處理完 accept 就斷線的次數；JDK 會自己重送一次 */
		private final AtomicInteger dropAccepts = new AtomicInteger();
		/** 不是 null 時 accept 不經控制器，直接回這個內容 */
		private volatile String cannedAccept;
		/** accept 回過的內容 */
		private final List<String> acceptReplies = new CopyOnWriteArrayList<>();
		/** 相符之後交給背景啟用的要求 */
		private final List<HaRequest> started = new CopyOnWriteArrayList<>();
		/** 預設的做法：交給背景啟用 */
		private final Consumer<HaRequest> enableInBackground = requests.starter;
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
			for (String dir : List.of("temp", ".acme.sh", "cert")) {
				Files.createDirectories(home.resolve(ip).resolve(dir));
			}
			CertService certs = new CertService() {
				@Override
				public String getCertZipBase64() {
					return zipLost ? null : super.getCertZipBase64();
				}
			};
			ReflectUtil.setFieldValue(certs, "sqlHelper", sql);
			ReflectUtil.setFieldValue(certs, "homeConfig", ha.homeConfig);
			ConfService confService = new ConfService();
			ReflectUtil.setFieldValue(confService, "sqlHelper", sql);
			ReflectUtil.setFieldValue(confService, "homeConfig", ha.homeConfig);
			ReflectUtil.setFieldValue(confService, "certService", certs);
			ReflectUtil.setFieldValue(confService, "settingService", settings);
			HaAppliedConf appliedConf = new HaAppliedConf();
			appliedConf.settingService = settings;
			appliedConf.confService = confService;
			appliedConf.haSyncService = sync;
			auto.settingService = settings;
			auto.confService = confService;
			auto.haPeerService = peers;
			auto.haSyncService = sync;
			auto.haAppliedConf = appliedConf;
			auto.haAccountSync = accounts;
			auto.m = messages;
			enable.haAutoSyncService = auto;
			enable.haAccountSync = accounts;
			enable.haService = ha;
			enable.settingService = settings;
			enable.hostWaitMs = 100;
			enable.hostPollMs = 20;
			enable.sqlHelper = sql;
			enable.versionConfig = ha.versionConfig;
			enable.m = messages;
			enable.haSyncService = sync;
			sync.sqlHelper = sql;
			sync.settingService = settings;
			sync.haService = ha;
			sync.haPeerService = peers;
			sync.homeConfig = ha.homeConfig;
			sync.m = messages;
			sync.confService = confService;
			sync.remoteController = remotes;
			peers.sqlHelper = sql;
			peers.settingService = settings;
			peers.haRequestService = requests;
			CreditService credits = new CreditService();
			credits.sqlHelper = sql;
			AdminService admins = new AdminService();
			admins.sqlHelper = sql;
			admins.creditService = credits;
			requests.settingService = settings;
			requests.haService = ha;
			requests.haEnableService = enable;
			requests.haAutoSyncService = auto;
			requests.versionConfig = ha.versionConfig;
			requests.m = messages;
			requests.clock = now::get;
			requests.starter = started::add;
			accounts.sqlHelper = sql;
			accounts.settingService = settings;
			accounts.creditService = credits;
			accounts.haPeerService = peers;
			accounts.m = messages;
			for (Object target : List.of(controller, remotes)) {
				ReflectUtil.setFieldValue(target, "m", messages);
				ReflectUtil.setFieldValue(target, "sqlHelper", sql);
				ReflectUtil.setFieldValue(target, "adminService", admins);
				ReflectUtil.setFieldValue(target, "haService", ha);
				ReflectUtil.setFieldValue(target, "haSyncService", sync);
				ReflectUtil.setFieldValue(target, "haPeerService", peers);
				ReflectUtil.setFieldValue(target, "settingService", settings);
				ReflectUtil.setFieldValue(target, "versionConfig", ha.versionConfig);
			}
			ReflectUtil.setFieldValue(remotes, "homeConfig", ha.homeConfig);
			ReflectUtil.setFieldValue(remotes, "confService", confService);
			ReflectUtil.setFieldValue(controller, "haRequestService", requests);
			ReflectUtil.setFieldValue(controller, "haEnableService", enable);
			ReflectUtil.setFieldValue(controller, "haAccountSync", accounts);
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
					if (ACCEPT.equals(path) && cannedAccept != null) {
						byte[] bytes = cannedAccept.getBytes(UTF_8);
						exchange.sendResponseHeaders(200, bytes.length == 0 ? -1 : bytes.length);
						exchange.getResponseBody().write(bytes);
						return;
					}
					boolean invite = INVITE.equals(path);
					String reply = invite && canned != null ? canned
							: answer(path, params, source != null ? source : exchange.getRemoteAddress().getAddress().getHostAddress());
					beforeReply.getOrDefault(path, () -> {
					}).run();
					UnaryOperator<String> change = changeReply.get(path);
					if (change != null) {
						reply = change.apply(reply);
					}
					if (reply == null || invite && dropReply || ACCEPT.equals(path) && dropAccepts.getAndUpdate(left -> Math.max(0, left - 1)) > 0) {
						return;
					}
					int status = invite && canned != null ? cannedStatus : LOGIN.equals(reply) ? 302 : 200;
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

		private String answer(String path, Map<String, String> params, String from) throws IOException {
			FakeContext context = new FakeContext(path) {
				@Override
				public String remoteIp() {
					return from;
				}
			};
			params.forEach((name, value) -> context.param(name, value));
			if (!PUBLIC.contains(path) && !peers.isPeerCall(context)) {
				return LOGIN;
			}
			if (VERSION.equals(path)) {
				return "{\"version\":\"9.9.9\"}";
			}
			ContextHolder.currentSet(context);
			try {
				JsonResult<?> result = switch (path) {
					case INVITE -> controller.invite(params.get("id"), params.get("version"), params.get("protocol"), params.get("port"),
							params.get("primaryIp"), params.get("standbyIp"), params.get("vip"));
					case ACCEPT -> controller.accept(params.get("id"), params.get("primaryIp"), params.get("standbyIp"),
							params.get("vip"), params.get("key"));
					case WITHDRAW -> controller.withdraw(params.get("id"));
					case HOST -> controller.host();
					case PROBE -> controller.probe(params.get("ip"));
					case APPLY_CONF -> controller.applyConf(params.get("sourceId"), params.get("clearPending"));
					case APPLY -> controller.apply(params.get("role"), params.get("vip"), params.get("peerIp"), params.get("selfIp"),
							params.get("peerNodeId"), params.get("routerId"), params.get("authPass"));
					case RELEASE -> controller.release();
					case SET_PACK -> remotes.setAsycPack(params.get("json"), params.get("adminName"));
					case SYNC_ACCOUNTS -> controller.syncAccounts(params.get("accounts"));
					case SYNC_MAIL -> controller.syncMail();
					case SYNC_STATE -> controller.syncState(params.get("sourceId"));
					default -> throw new AssertionError(path);
				};
				assertNotNull(result);
				if (ACCEPT.equals(path)) {
					acceptReplies.add(context.outputText());
				}
				// 控制器沒有自己輸出時由框架輸出回傳值
				return PUBLIC.contains(path) || context.getRendered() ? context.outputText() : JSON.writeValueAsString(result);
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

		/** 收到的呼叫裡屬於 {@link #STEPS} 的；斷線時 JDK 會自己重送，重複的只算一次 */
		private List<String> steps() {
			return calls.stream().map(call -> call.get("path")).filter(STEPS::contains).distinct().toList();
		}

		/** 當作現在存的都套用過了 */
		private void markApplied() {
			HaSyncService.CATEGORIES.forEach(category -> settings.set("ha.applied." + category, sync.fingerprint(category)));
		}

		private void admin(String id, String name) {
			Admin admin = new Admin();
			admin.setId(id);
			admin.setName(name);
			admin.setPass(UUID.randomUUID().toString());
			admin.setType(0);
			sql.insertOrUpdate(admin);
		}

		/** 9 類各放一筆，內容帶著 name，兩台用不同的 name 就每一類都不同 */
		private void fill(String name) throws IOException {
			sql.insertOrUpdate(new Basic("worker_processes", name, 1L));
			Http http = new Http("gzip", name, 1L);
			http.setConfigMode("legacy");
			sql.insertOrUpdate(http);
			Server server = new Server();
			server.setServerName(name + ".test");
			server.setListen("80");
			server.setProxyType(0);
			sql.insertOrUpdate(server);
			Location location = new Location();
			location.setServerId(server.getId());
			location.setPath("/" + name);
			sql.insertOrUpdate(location);
			Password password = new Password();
			password.setName(name);
			password.setPass(UUID.randomUUID().toString());
			password.setPath(ha.homeConfig.home + "password/" + name);
			sql.insertOrUpdate(password);
			Upstream upstream = new Upstream();
			upstream.setName(name);
			upstream.setProxyType(0);
			upstream.setConfigMode("legacy");
			sql.insertOrUpdate(upstream);
			UpstreamServer upstreamServer = new UpstreamServer();
			upstreamServer.setUpstreamId(upstream.getId());
			upstreamServer.setServer(name + ".test");
			upstreamServer.setPort(80);
			sql.insertOrUpdate(upstreamServer);
			Stream stream = new Stream();
			stream.setName("tcp_nodelay");
			stream.setValue(name);
			stream.setConfigMode("legacy");
			sql.insertOrUpdate(stream);
			Template template = new Template();
			template.setName(name);
			sql.insertOrUpdate(template);
			Param param = new Param();
			param.setTemplateId(template.getId());
			param.setName("client_max_body_size");
			param.setValue(name);
			sql.insertOrUpdate(param);
			Cert cert = new Cert();
			cert.setDomain(name + ".test");
			sql.insertOrUpdate(cert);
			CertCode code = new CertCode();
			code.setCertId(cert.getId());
			code.setDomain(name + ".test");
			sql.insertOrUpdate(code);
			DenyAllow denyAllow = new DenyAllow();
			denyAllow.setName(name);
			denyAllow.setIp("192.0.2.1");
			sql.insertOrUpdate(denyAllow);
			Files.writeString(certFile(), name);
		}

		private Path certFile() {
			return home.resolve(ip).resolve("cert/uploaded.pem");
		}
	}

	@BeforeEach
	void setUp() throws IOException {
		first = new Node(PRIMARY);
		second = new Node(STANDBY);
		first.admin("1", "primary-admin");
		second.admin("7", "standby-admin");
		first.markApplied();
		listenOnSamePort();
	}

	/** 第二台取得的隨機埠，在第一台的位址上可能已被別的行程占用：關掉第二台、換一個埠再試 */
	private void listenOnSamePort() throws IOException {
		for (int left = 20;; left--) {
			second.listen(0);
			try {
				first.listen(port());
				return;
			} catch (BindException e) {
				second.server.stop(0);
				if (left == 1) {
					throw e;
				}
			}
		}
	}

	@AfterEach
	void tearDown() {
		System.clearProperty(ConfWriteLock.TIMEOUT_PROPERTY);
		// setUp 中途失敗時可能還沒有節點或伺服器，不可以再丟 NPE 蓋掉原因
		for (Node node : Arrays.asList(first, second)) {
			if (node != null) {
				node.answerProbe.countDown();
			}
		}
		for (Node node : Arrays.asList(first, second)) {
			if (node != null && node.server != null) {
				node.server.stop(0);
			}
		}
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
		assertEquals(List.of(), first.probes, "便宜的檢查先做，不必等探測");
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
		assertEquals(Set.of("ha.request"),
				first.rows().keySet().stream().filter(key -> !key.startsWith("ha.applied.")).collect(Collectors.toSet()));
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
	void cancel_atTheDeadline_readsTheClockOnce() {
		request(PRIMARY, STANDBY, VIP);
		long deadline = now.get() + TimeUnit.MINUTES.toMillis(30);
		// 每讀一次時鐘就前進：第一次還沒過期，第二次已經過期
		AtomicLong ticking = new AtomicLong(deadline - 1);
		first.requests.clock = ticking::getAndIncrement;
		assertEquals(new Result(null, null, Map.of()), first.requests.cancel());
		assertEquals("cancelled", first.status(true).path("lastResult").path("type").textValue());
		assertEquals(1, second.received(WITHDRAW).size());
	}

	@Test
	void cancel_afterTheDeadline_staysExpired() {
		request(PRIMARY, STANDBY, VIP);
		now.addAndGet(TimeUnit.MINUTES.toMillis(30));
		assertNull(first.requests.cancel().key());
		assertEquals("expired", first.status(true).path("lastResult").path("type").textValue());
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

	// ---- 第二台確認 ----

	@Test
	void confirm_sameValues_startsEnabling() {
		requested();
		assertEquals(new Result(null, null, Map.of()), confirm(PRIMARY, STANDBY, VIP));

		assertEquals("enabling", first.requests.phase());
		assertEquals("confirmed", second.requests.phase());
		HaRequest mine = first.requests.enablingRequest();
		HaRequest theirs = second.requests.confirmedRequest();
		assertTrue(mine.key().matches("[0-9a-f]{64}"));
		assertTrue(mine.key().equals(theirs.key()), "兩台存的是同一把");
		assertTrue(theirs.matches(PRIMARY, STANDBY, VIP), "第二台自己輸入的值要留著，寫入設定時再比一次");
		assertTrue(mine.peerId().matches("[0-9a-f-]{36}"));
		assertEquals(List.of(mine.id()), first.started.stream().map(HaRequest::id).toList());
		assertNull(second.requests.enablingRequest());
		assertNull(first.requests.confirmedRequest());

		Map<String, String> sent = first.received(ACCEPT).get(0);
		assertEquals(Set.of("path", "method", "id", "primaryIp", "standbyIp", "vip", "key"), sent.keySet());
		// 授權不出現在回應、畫面與印出來的內容
		for (String shown : List.of(first.acceptReplies.toString(), first.status(true).toString(), second.status(true).toString(),
				mine.toString(), theirs.toString(), first.started.toString())) {
			assertFalse(shown.contains(mine.key()));
		}
		for (Node node : List.of(first, second)) {
			assertFalse(Files.exists(node.ha.haDir().resolve("keepalived.conf")));
		}
	}

	@Test
	void oneWrongValue_pointsAtThatFieldOnly() throws IOException {
		second.host(System.currentTimeMillis(), nic("eth0", STANDBY, 8), nic("eth1", "127.0.0.9", 8));
		requested();
		String incoming = second.settings.get("ha.incoming");
		String request = first.settings.get("ha.request");
		String different = second.text("haMismatchField", null);

		assertMismatch(Map.of("primaryIp", different), confirm("127.0.0.77", STANDBY, VIP));
		assertEquals(0, first.received(ACCEPT).size(), "主 IP 不是要求的來源，不必問第一台");
		assertMismatch(Map.of("standbyIp", different), confirm(PRIMARY, "127.0.0.9", VIP));
		assertMismatch(Map.of("vip", different), confirm(PRIMARY, STANDBY, "127.0.0.101"));
		assertMismatch(Map.of("standbyIp", different, "vip", different), confirm(PRIMARY, "127.0.0.9", "127.0.0.101"));
		assertEquals(3, first.received(ACCEPT).size());

		assertTrue(incoming.equals(second.settings.get("ha.incoming")), "要求保留，期限也不變");
		assertTrue(request.equals(first.settings.get("ha.request")));
		assertEquals(List.of(), first.started);
		assertEquals("incoming", second.requests.phase());
		assertNull(confirm(PRIMARY, STANDBY, VIP).key(), "改對就能啟用");
	}

	private void assertMismatch(Map<String, String> fields, Result result) {
		assertEquals(new Result("remoteStr.haMismatchSummary", null, fields), result);
		assertNull(second.requests.confirmedRequest());
	}

	@Test
	void confirm_standbyIpNotOnThisNode_isNotSent() throws IOException {
		requested();
		assertEquals(new Result("remoteStr.haStandbyIpInvalid", null, Map.of("standbyIp", second.text("haStandbyIpInvalid", null))),
				confirm(PRIMARY, "127.0.0.77", VIP));
		String format = second.text("haFormat", null);
		assertEquals(new Result("remoteStr.haFormat", null, Map.of("primaryIp", format, "standbyIp", format, "vip", format)),
				confirm(null, "", " " + VIP));
		String local = second.messages.get("remoteStr.local");
		second.host(System.currentTimeMillis() - 60_000, nic("eth0", STANDBY, 8));
		assertEquals(new Result("remoteStr.haStale", local, Map.of()), confirm(PRIMARY, STANDBY, VIP));
		Files.delete(second.ha.haDir().resolve("host.json"));
		assertEquals(new Result("remoteStr.haMissing", local, Map.of()), confirm(PRIMARY, STANDBY, VIP));
		assertEquals(0, first.received(ACCEPT).size());
		assertEquals("incoming", second.requests.phase());
	}

	@Test
	void confirm_cancelledRequest_saysSoOnce() {
		requested();
		first.requests.cancel();
		assertEquals(new Result("remoteStr.haRequestCancelled", null, Map.of()), confirm(PRIMARY, STANDBY, VIP));
		assertNull(second.settings.get("ha.incoming"), "說明過就清掉");
		assertEquals(0, first.received(ACCEPT).size());

		// 撤回沒有送到第二台
		requested();
		first.settings.remove("ha.request");
		first.settings.remove("ha.lastResult");
		assertEquals("incoming", second.requests.phase());
		assertEquals(new Result("remoteStr.haRequestCancelled", null, Map.of()), confirm(PRIMARY, STANDBY, VIP));
		assertNull(second.settings.get("ha.incoming"));
		assertEquals(List.of(), first.started);
	}

	@Test
	void confirm_expiredRequest_saysSoOnce() {
		requested();
		now.addAndGet(TimeUnit.MINUTES.toMillis(30) + 1_000);
		assertEquals(new Result("remoteStr.haRequestExpired", null, Map.of()), confirm(PRIMARY, STANDBY, VIP));
		assertNull(second.settings.get("ha.incoming"));
		assertEquals(0, first.received(ACCEPT).size());

		// 第一台的時鐘比較快
		requested();
		first.requests.clock = () -> now.get() + TimeUnit.MINUTES.toMillis(31);
		assertEquals(new Result("remoteStr.haRequestExpired", null, Map.of()), confirm(PRIMARY, STANDBY, VIP));
		assertNull(second.settings.get("ha.incoming"));
		assertEquals("off", first.requests.phase());
		assertEquals(List.of(), first.started);
		assertEquals("remoteStr.haRequestExpired", confirm(PRIMARY, STANDBY, VIP).key(), "沒有要求可以確認");
	}

	@Test
	void confirm_primaryDown_keepsTheRequest() {
		requested();
		String before = second.settings.get("ha.incoming");
		first.server.stop(0);
		assertEquals(new Result("remoteStr.haUnreachable", PRIMARY + ":" + port(), Map.of()), confirm(PRIMARY, STANDBY, VIP));
		assertTrue(before.equals(second.settings.get("ha.incoming")), "授權作廢，要求保留");
		assertNull(second.requests.confirmedRequest());
	}

	@Test
	void confirm_unknownReply_isNeverShown() {
		requested();
		String before = second.settings.get("ha.incoming");
		Map<String, String> replies = Map.of("", "haVersion", "<html>", "haVersion", "{\"success\":\"true\"}", "haVersion",
				"{\"success\":false,\"msg\":\"evil\",\"obj\":{\"reason\":\"evil\"}}", "haFailed",
				"{\"success\":false,\"obj\":{\"reason\":\"remoteStr.haMismatchSummary\",\"fields\":[\"evil\"]}}", "haFailed",
				"{\"success\":false,\"obj\":{\"reason\":\"remoteStr.haStandbyIpSeen\",\"seenIp\":\"<b>\"}}", "haFailed");
		replies.forEach((body, key) -> {
			first.cannedAccept = body;
			assertEquals(new Result("remoteStr." + key, null, Map.of()), confirm(PRIMARY, STANDBY, VIP), body);
			assertTrue(before.equals(second.settings.get("ha.incoming")), body);
		});
	}

	@Test
	void lostAcceptReply_sendsTheSameKeyAgain() {
		requested();
		// JDK 自己會重送一次，所以要斷兩次才會輪到我們重送
		first.dropAccepts.set(2);
		assertNull(confirm(PRIMARY, STANDBY, VIP).key());
		List<Map<String, String>> sent = first.received(ACCEPT);
		assertTrue(sent.size() >= 2);
		assertEquals(1, sent.stream().map(call -> call.get("key")).distinct().count());
		assertEquals(1, first.started.size(), "只啟用一次");
		assertEquals("enabling", first.requests.phase());
		assertEquals("confirmed", second.requests.phase());
	}

	@Test
	void accept_onlyFromTheStandbyOfThisRequest() {
		requested();
		String id = id();
		String before = first.settings.get("ha.request");
		assertEquals("remoteStr.haRequestCancelled", accept(OTHER_ID, KEY, STANDBY).key());
		for (String source : Arrays.asList("127.0.0.77", PRIMARY, "::1")) {
			assertEquals(new Result("remoteStr.haStandbyIpSeen", source,
					Map.of("standbyIp", first.text("haStandbyIpSeen", source))), accept(id, KEY, source));
		}
		assertEquals("remoteStr.haStandbyIpSeen", accept(id, KEY, null).key());
		for (String bad : Arrays.asList(null, "", "x", KEY.toUpperCase(), KEY + "00", KEY.substring(2))) {
			assertEquals("remoteStr.haFormat", accept(id, bad, STANDBY).key());
		}
		assertEquals("remoteStr.haFormat", accept(null, KEY, STANDBY).key());
		assertTrue(before.equals(first.settings.get("ha.request")));
		assertEquals(List.of(), first.started);

		pair(first);
		assertEquals("remoteStr.haPeerActive", accept(id, KEY, STANDBY).key(), "這時已經在另一組主備中");
		first.ha.clear();
		assertEquals("off", first.requests.phase(), "解除時要求一起清掉");
	}

	@Test
	void accept_sameKeyAgain_succeedsWithoutStartingTwice() {
		requested();
		String id = id();
		assertNull(accept(id, KEY, "::ffff:" + STANDBY).key());
		String before = first.settings.get("ha.request");
		assertNull(accept(id, KEY, STANDBY).key());
		assertEquals("remoteStr.haChecking", accept(id, KEY.replace('0', '1'), STANDBY).key());
		assertEquals("remoteStr.haStandbyIpSeen", accept(id, KEY, "127.0.0.77").key());
		assertTrue(before.equals(first.settings.get("ha.request")));
		assertEquals(1, first.started.size());
	}

	@Test
	void accept_afterCancelOrExpiry_isRejected() {
		requested();
		String id = id();
		first.requests.cancel();
		assertEquals("remoteStr.haRequestCancelled", accept(id, KEY, STANDBY).key());

		requested();
		id = id();
		now.addAndGet(TimeUnit.MINUTES.toMillis(30));
		assertEquals("remoteStr.haRequestExpired", accept(id, KEY, STANDBY).key());
		assertEquals(List.of(), first.started);
		assertEquals("off", first.requests.phase());
	}

	@Test
	void confirmedKey_diesWithTheRequest() {
		requested();
		confirm(PRIMARY, STANDBY, VIP);
		String key = second.requests.confirmedRequest().key();
		assertEquals("remoteStr.haChecking", confirm(PRIMARY, STANDBY, VIP).key(), "已經確認過");
		second.requests.withdraw(id(), PRIMARY);
		assertNull(second.requests.confirmedRequest());
		assertEquals("off", second.requests.phase());
		assertFalse(second.settings.get("ha.incoming").contains(key));

		second.settings.set("ha.incoming", first.settings.get("ha.request").replace("\"enabling\"", "\"confirmed\""));
		assertNotNull(second.requests.confirmedRequest());
		now.addAndGet(TimeUnit.MINUTES.toMillis(15));
		assertNull(second.requests.confirmedRequest());
		assertNull(second.settings.get("ha.incoming"), "過期的授權不留在資料庫");
	}

	// ---- 背景啟用 ----

	@Test
	void confirmed_enablesTheStandbyBeforeThePrimary() throws Exception {
		useBackground(new CountDownLatch(0));
		CountDownLatch written = new CountDownLatch(1);
		CountDownLatch reply = new CountDownLatch(1);
		second.beforeReply.put(APPLY, () -> {
			written.countDown();
			await(reply);
		});
		requested();
		assertNull(confirm(PRIMARY, STANDBY, VIP).key(), "不等啟用完成就回覆");

		await(written);
		assertEquals("enabled", second.requests.phase());
		assertTrue(Files.exists(conf(second)));
		assertEquals("enabling", first.requests.phase());
		assertFalse(Files.exists(conf(first)), "備機先寫");
		assertEquals(new Result("remoteStr.haCancelError", null, Map.of()), first.requests.cancel());
		assertEquals("remoteStr.haChecking", request(PRIMARY, STANDBY, VIP).key());
		assertEquals("enabling", first.requests.phase());
		reply.countDown();
		finishBackground();

		assertPaired();
		assertTrue(first.status(true).path("lastResult").isNull());
		// 不比對設定，直接同步過去；第二個 VERSION 是送封包之前問的
		assertEquals(List.of(INVITE, VERSION, HOST, PROBE, VERSION, SET_PACK, APPLY_CONF, SYNC_ACCOUNTS, SYNC_MAIL, APPLY),
				second.calls.stream().map(call -> call.get("path")).toList());
		String nodeId = first.sync.nodeId();
		assertNotNull(nodeId);
		assertEquals(nodeId, second.settings.get("ha.peerNodeId"));
		// 啟用完才到的重送
		assertNull(accept(id(), lastKey(), STANDBY).key());
	}

	@Test
	void twoAddressesOnTheSameSubnet_useTheEnteredOnes() throws Exception {
		first.host(System.currentTimeMillis(), nic("eth0", "127.0.0.8", 8), nic("eth1", PRIMARY, 8));
		second.host(System.currentTimeMillis(), nic("eth0", "127.0.0.9", 8), nic("eth1", STANDBY, 8));
		useBackground(new CountDownLatch(0));
		requested();
		first.probes.clear();
		assertNull(confirm(PRIMARY, STANDBY, VIP).key());
		finishBackground();
		assertPaired();
		assertEquals(List.of(VIP + " eth1"), first.probes, "重做檢查時也用輸入的位址那張網卡");
		for (Node node : List.of(first, second)) {
			assertEquals("eth1", node.settings.get("ha.interface"));
		}
	}

	@Test
	void anyStepFails_bothStayOffAndTheKeyDies() throws Exception {
		useBackground(new CountDownLatch(0));
		requested();
		second.inUse = true;
		assertEndsAsFailed("haUsed", null, false);
		second.inUse = false;

		requested();
		second.applied = new HaApplyResult(false, "check", false, "nginx check failed");
		assertEndsAsFailed("haPreflight", "nginx check failed", true);
		second.applied = new HaApplyResult(true, null, false, null);

		// 設定檔的位置被資料夾佔住就寫不進去；還原時會刪掉。主備設定沒有寫，但同步過去的已經寫了
		requested();
		Files.createDirectories(conf(second));
		assertEndsAsFailed("haApply", null, true);

		requested();
		Files.createDirectories(conf(first));
		assertEndsAsFailed("haRollback", null, true);

		requested();
		assertNull(confirm(PRIMARY, STANDBY, VIP).key());
		finishBackground();
		assertPaired();
	}

	// ---- 啟用時先同步（E-1010） ----

	@Test
	void enabling_makesTheStandbyTheSame() throws Exception {
		useBackground(new CountDownLatch(0));
		first.fill("primary");
		second.fill("standby");
		first.markApplied();
		first.settings.set("mail", "ops@example.test");
		first.settings.set("mail_pass", UUID.randomUUID().toString());
		second.settings.set("mail_user", "standby-only");
		for (String category : HaSyncService.CATEGORIES) {
			assertNotEquals(first.sync.fingerprint(category), second.sync.fingerprint(category), category);
		}

		requested();
		assertNull(confirm(PRIMARY, STANDBY, VIP).key());
		finishBackground();
		assertPaired();
		assertEquals(STEPS, second.steps());
		for (String category : HaSyncService.CATEGORIES) {
			// 密碼檔的路徑由收的那一台照自己的目錄重算，兩台的目錄不同
			if (!"password".equals(category)) {
				assertEquals(first.sync.fingerprint(category), second.sync.fingerprint(category), category);
			}
		}
		List<Password> mine = first.sql.findAll(Password.class);
		List<Password> theirs = second.sql.findAll(Password.class);
		assertEquals(List.of("primary"), theirs.stream().map(Password::getName).toList());
		assertTrue(mine.get(0).getPass().equals(theirs.get(0).getPass()), "密碼相同");
		assertEquals("primary", Files.readString(second.certFile()));

		List<Admin> admins = second.sql.findAll(Admin.class);
		assertEquals(List.of("primary-admin"), admins.stream().map(Admin::getName).toList());
		assertTrue(first.sql.findAll(Admin.class).get(0).getPass().equals(admins.get(0).getPass()), "帳號的密碼相同");
		for (String key : HaEnableService.MAIL_KEYS) {
			assertTrue(Objects.equals(first.settings.get(key), second.settings.get(key)), key);
		}

		// 直接就是一致：兩台的基準對得上、沒有待套用的，帳號與郵件也記成已送達，不必再送一輪
		Map<String, Object> state = new LinkedHashMap<>();
		state.put("state", "same");
		state.put("reason", null);
		state.put("mailPending", false);
		assertEquals(state, first.auto.state());
		HaSyncService.PairState pair = first.sync.pairState(first.peers.peer());
		assertEquals("same", pair.baseline());
		assertEquals(Map.of(), pair.localPending());
		assertEquals(Map.of(), pair.peerPending());
	}

	@Test
	void enabling_packNotSentOrNotConfirmed_stops() throws Exception {
		useBackground(new CountDownLatch(0));
		first.zipLost = true;
		assertStops(List.of(), "haFiles", null, false);
		first.zipLost = false;

		String step = first.messages.get("remoteStr.asycData");
		second.changeReply.put(SET_PACK, reply -> "{\"success\":false,\"msg\":\"denied\"}");
		assertStops(List.of(SET_PACK), "haPreflight", step + ": denied", true);
		for (String unreadable : List.of("<html>", "{}")) {
			second.changeReply.put(SET_PACK, reply -> unreadable);
			assertStops(List.of(SET_PACK), "haPreflight", step, true);
		}
		second.changeReply.put(SET_PACK, reply -> null);
		assertStops(List.of(SET_PACK), "haPreflight", step, true);

		// 收下了，但不是這一次的，或少了一類
		String unknown = step + ": " + first.messages.get("remoteStr.haUnknown");
		second.changeReply.put(SET_PACK, reply -> reply.replaceFirst("\"syncId\":\"[^\"]+\"", "\"syncId\":\"other\""));
		assertStops(List.of(SET_PACK), "haPreflight", unknown, true);
		second.changeReply.put(SET_PACK, reply -> reply.replace("\"basic\",", ""));
		assertStops(List.of(SET_PACK), "haPreflight", unknown, true);
		second.changeReply.put(SET_PACK, reply -> reply.replace("\"filesOk\":true", "\"filesOk\":false"));
		assertStops(List.of(SET_PACK), "haFiles", null, true);
		assertFalse(hasBaseline(), "套用成功之前不記同步基準");

		second.changeReply.clear();
		assertEnables();
	}

	/** 備機一直不回：等到上限就停，不會一直等 */
	@Test
	void enabling_standbyNeverReplies_stopsInTime() throws Exception {
		useBackground(new CountDownLatch(0));
		CountDownLatch release = new CountDownLatch(1);
		first.enable.syncWaitMs = 1_000;
		second.beforeReply.put(SET_PACK, () -> await(release));
		assertStops(List.of(SET_PACK), "haPreflight", first.messages.get("remoteStr.asycData"), true);
		release.countDown();
	}

	@Test
	void enabling_standbyDoesNotApply_stops() throws Exception {
		useBackground(new CountDownLatch(0));
		for (String step : List.of("check", "replace", "reload")) {
			for (boolean unknown : List.of(false, true)) {
				second.applied = new HaApplyResult(false, step, unknown, step + " failed");
				assertStops(List.of(SET_PACK, APPLY_CONF), "haPreflight", step + " failed", true);
			}
		}
		second.applied = new HaApplyResult(true, null, false, null);
		// 沒有明確的答案，不可以當成套用了
		second.changeReply.put(APPLY_CONF, reply -> "<html>");
		assertStops(List.of(SET_PACK, APPLY_CONF), "haReloadUnknown", "-", true);
		second.changeReply.put(APPLY_CONF, reply -> null);
		assertStops(List.of(SET_PACK, APPLY_CONF), "haReloadUnknown", "-", true);
		assertFalse(hasBaseline(), "套用成功之前不記同步基準");

		second.changeReply.clear();
		assertEnables();
	}

	@Test
	void enabling_accountsOrMailNotSaved_stops() throws Exception {
		useBackground(new CountDownLatch(0));
		List<String> reached = List.of(SET_PACK, APPLY_CONF, SYNC_ACCOUNTS);
		second.changeReply.put(SYNC_ACCOUNTS, reply -> "{\"success\":false,\"msg\":\"denied\"}");
		assertStops(reached, "haPreflight", first.messages.get("remoteStr.haStepAccounts"), true);
		second.changeReply.clear();

		second.changeReply.put(SYNC_MAIL, reply -> null);
		assertStops(List.of(SET_PACK, APPLY_CONF, SYNC_ACCOUNTS, SYNC_MAIL), "haPreflight", first.messages.get("remoteStr.haStepMail"),
				true);
		second.changeReply.clear();
		assertEnables();
	}

	@Test
	void request_withUnappliedChange_isNotSent() {
		first.sql.insertOrUpdate(new Basic("worker_processes", "3", 1L));
		assertFailed("haSyncPendingApply", null, request(PRIMARY, STANDBY, VIP));
		assertEquals(List.of(), second.calls);
		first.markApplied();
		assertNull(request(PRIMARY, STANDBY, VIP).key(), "套用之後就能送出");
	}

	/** 從來沒有套用過，也看不出線上檔案是不是這一份 */
	@Test
	void request_withoutAppliedRecord_isNotSent() {
		first.settings.remove("ha.applied.basic");
		assertFailed("haSyncPendingApply", null, request(PRIMARY, STANDBY, VIP));
		assertEquals(List.of(), second.calls);
	}

	/** 正在套用時不知道有沒有套用完，不可以當成已套用 */
	@Test
	void request_whileApplying_isNotSent() throws Exception {
		CountDownLatch release = holdConfLock();
		try {
			assertEquals(new Result("confStr.busyRetry", null, Map.of()), request(PRIMARY, STANDBY, VIP));
		} finally {
			release.countDown();
		}
		assertNoRequest();
		assertEquals(List.of(), second.calls);
	}

	/** 送出之後才存的修改沒有套用，不送給備機 */
	@Test
	void changedAfterTheRequest_isNotSynced() throws Exception {
		CountDownLatch go = new CountDownLatch(1);
		useBackground(go);
		requested();
		second.calls.clear();
		assertNull(confirm(PRIMARY, STANDBY, VIP).key());
		first.sql.insertOrUpdate(new Basic("worker_processes", "3", 1L));
		go.countDown();
		finishBackground();
		assertBothOff();
		assertLastResult("enable", "haSyncPendingApply", null, false);
		assertEquals(List.of(), second.steps());

		first.markApplied();
		assertEnables();
	}

	@Test
	void enabling_whileApplying_isNotSynced() throws Exception {
		useBackground(new CountDownLatch(0));
		requested();
		second.calls.clear();
		CountDownLatch release = holdConfLock();
		try {
			assertNull(confirm(PRIMARY, STANDBY, VIP).key());
			finishBackground();
		} finally {
			release.countDown();
		}
		assertBothOff();
		JsonNode last = first.status(true).path("lastResult");
		assertEquals(first.messages.get("confStr.busyRetry"), last.path("reason").textValue());
		assertFalse(last.path("standbyWritten").booleanValue());
		assertEquals(List.of(), second.steps());
	}

	/** 在另一個執行緒拿住 ConfWriteLock，到回傳的 latch 放開為止；等鎖的上限縮短成 1 秒，tearDown 會還原 */
	private CountDownLatch holdConfLock() {
		System.setProperty(ConfWriteLock.TIMEOUT_PROPERTY, "1");
		CountDownLatch held = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		executor.submit(() -> {
			ConfWriteLock.lock();
			try {
				held.countDown();
				await(release);
			} finally {
				ConfWriteLock.unlock();
			}
		});
		await(held);
		return release;
	}

	/** 送出並確認，啟用停在 reached 的最後一步：之後的一次都沒有呼叫，兩台都沒有啟用 */
	private void assertStops(List<String> reached, String key, String arg, boolean standbyWritten) throws Exception {
		refreshHosts();
		second.calls.clear();
		requested();
		assertEndsAsFailed(key, arg, standbyWritten);
		assertEquals(reached, second.steps());
	}

	private void assertEnables() throws Exception {
		refreshHosts();
		requested();
		assertNull(confirm(PRIMARY, STANDBY, VIP).key());
		finishBackground();
		assertPaired();
	}

	/** 網卡清單超過 30 秒就算過期，跑很多輪時要更新 */
	private void refreshHosts() throws IOException {
		for (Node node : List.of(first, second)) {
			node.host(System.currentTimeMillis(), nic("eth0", node.ip, 8));
		}
	}

	private boolean hasBaseline() {
		return first.rows().keySet().stream().anyMatch(key -> key.startsWith("ha.sync."));
	}

	private void assertEndsAsFailed(String key, String arg, boolean standbyWritten) throws Exception {
		assertNull(confirm(PRIMARY, STANDBY, VIP).key(), key);
		finishBackground();
		assertBothOff();
		assertLastResult("enable", key, arg, standbyWritten);
	}

	@Test
	void unexpectedError_endsAsFailed() throws Exception {
		useBackground(new CountDownLatch(0));
		HaEnableService real = first.requests.haEnableService;
		for (boolean error : List.of(false, true)) {
			requested();
			first.requests.haEnableService = new HaEnableService() {
				@Override
				public Failure enablePair(HaRequest request) {
					if (error) {
						throw new StackOverflowError("forced error");
					}
					throw new IllegalStateException("forced failure");
				}
			};
			assertEndsAsFailed("haFailed", null, true);
			first.requests.haEnableService = real;
		}
	}

	/** 請備機解除時出錯也要撤回，否則備機會帶著授權停在「已確認」 */
	@Test
	void releaseFails_standbyStillGetsTheWithdraw() throws Exception {
		useBackground(new CountDownLatch(0));
		HaEnableService real = first.requests.haEnableService;
		int withdrawn = 0;
		for (boolean error : List.of(false, true)) {
			AtomicInteger releases = new AtomicInteger();
			requested();
			first.requests.haEnableService = new HaEnableService() {
				@Override
				public Failure enablePair(HaRequest request) {
					return new Failure("remoteStr.haUsed", null);
				}

				@Override
				boolean releaseStandby(Remote b) {
					releases.incrementAndGet();
					if (error) {
						throw new StackOverflowError("forced error");
					}
					throw new IllegalStateException("forced failure");
				}
			};
			assertEndsAsFailed("haUsed", null, false);
			first.requests.haEnableService = real;
			assertEquals(1, releases.get(), "有請備機解除");
			assertEquals(++withdrawn, second.received(WITHDRAW).size());
			assertEquals(0, second.received(RELEASE).size());
		}
	}

	/** 撤回時出錯也要記下結果，否則第一台會停在「啟用中」；備機的授權會自己過期 */
	@Test
	void withdrawFails_primaryStillEndsAsFailed() throws Exception {
		useBackground(new CountDownLatch(0));
		HaEnableService real = first.requests.haEnableService;
		for (boolean error : List.of(false, true)) {
			List<String> posts = new CopyOnWriteArrayList<>();
			requested();
			first.requests.haEnableService = new HaEnableService() {
				@Override
				public Failure enablePair(HaRequest request) {
					return new Failure("remoteStr.haUsed", null);
				}

				@Override
				boolean releaseStandby(Remote b) {
					return true;
				}

				@Override
				JsonNode post(String base, String path, Map<String, Object> form, int readTimeoutMs) {
					posts.add(path);
					if (error) {
						throw new StackOverflowError("forced error");
					}
					throw new IllegalStateException("forced failure");
				}
			};
			assertNull(confirm(PRIMARY, STANDBY, VIP).key());
			finishBackground();
			first.requests.haEnableService = real;
			assertEquals(List.of(WITHDRAW), posts);
			assertEquals("off", first.requests.phase());
			assertLastResult("enable", "haUsed", null, false);
			assertEquals("confirmed", second.requests.phase());

			now.addAndGet(TimeUnit.MINUTES.toMillis(15));
			assertBothOff();
		}
	}

	@Test
	void startFails_endsAsFailedWithoutCallingOut() throws Exception {
		CountDownLatch go = new CountDownLatch(1);
		useBackground(go);
		first.requests.starter = request -> {
			throw new IllegalStateException("cannot start");
		};
		requested();
		assertNull(confirm(PRIMARY, STANDBY, VIP).key());
		assertEquals("off", first.requests.phase(), "不可以停在啟用中");
		assertLastResult("enable", "haFailed", null, false);
		assertEquals(0, second.received(WITHDRAW).size(), "回覆確認的執行緒不對外連線");
		assertEquals("confirmed", second.requests.phase());

		go.countDown();
		finishBackground();
		assertEquals(1, second.received(WITHDRAW).size());
		assertBothOff();
	}

	/** 第二台兩次都收不到回應而作廢授權，第一台其實已經開始啟用 */
	@Test
	void everyAcceptReplyLost_endsAsFailedOnBoth() throws Exception {
		CountDownLatch go = new CountDownLatch(1);
		useBackground(go);
		requested();
		first.dropAccepts.set(100);
		assertEquals(new Result("remoteStr.haUnreachable", PRIMARY + ":" + port(), Map.of()), confirm(PRIMARY, STANDBY, VIP));
		assertEquals("enabling", first.requests.phase());
		assertEquals(1, background.size(), "只啟用一次");
		assertNull(second.requests.confirmedRequest());

		go.countDown();
		finishBackground();
		assertEquals(0, second.received(APPLY).size());
		assertBothOff();
		assertLastResult("enable", "haUnreachable", peer(), false);
	}

	@Test
	void notFinishedIn15Minutes_standbyGoesOff() throws Exception {
		CountDownLatch go = new CountDownLatch(1);
		useBackground(go);
		requested();
		assertNull(confirm(PRIMARY, STANDBY, VIP).key());
		now.addAndGet(TimeUnit.MINUTES.toMillis(15) - 1);
		assertEquals("confirmed", second.requests.phase());
		now.addAndGet(1);
		assertEquals("off", second.requests.phase());
		assertNull(second.settings.get("ha.incoming"));
		assertEquals("enabling", first.requests.phase());

		go.countDown();
		finishBackground();
		assertBothOff();
		assertLastResult("enable", "haUnreachable", peer(), false);
	}

	@Test
	void restartWhileEnablingEndsAsFailed() {
		requested();
		assertNull(confirm(PRIMARY, STANDBY, VIP).key());
		first.requests.endInterrupted();
		assertEquals("enabling", first.requests.phase(), "這一次執行自己開始的不算");

		HaRequestService restarted = new HaRequestService();
		restarted.settingService = first.settings;
		restarted.haService = first.ha;
		restarted.haEnableService = first.requests.haEnableService;
		restarted.versionConfig = first.ha.versionConfig;
		restarted.m = first.messages;
		restarted.clock = now::get;
		restarted.background = Runnable::run;
		restarted.endInterrupted();
		assertBothOff();
		assertLastResult("restart", "haFailed", null, true);

		requested();
		assertNull(confirm(PRIMARY, STANDBY, VIP).key());
		restarted.endInterrupted();
		assertEquals("enabling", first.requests.phase(), "只在啟動之後看一次");
	}

	/** 接上真的背景啟用；go 放開之前不會開始 */
	private void useBackground(CountDownLatch go) {
		Executor held = task -> background.add(executor.submit(() -> {
			await(go);
			task.run();
		}));
		first.requests.background = held;
		first.requests.starter = first.enableInBackground;
	}

	private void finishBackground() throws Exception {
		for (Future<?> task : background) {
			task.get(20, TimeUnit.SECONDS);
		}
	}

	private static Path conf(Node node) {
		return node.ha.haDir().resolve(CONF);
	}

	/** 最近一次確認時第二台產生的授權 */
	private String lastKey() {
		List<Map<String, String>> sent = first.received(ACCEPT);
		return sent.get(sent.size() - 1).get("key");
	}

	private void assertPaired() {
		String key = lastKey();
		for (Node node : List.of(first, second)) {
			assertEquals("enabled", node.requests.phase());
			assertEquals(node == first ? "master" : "backup", node.settings.get("ha.role"));
			assertEquals(VIP, node.settings.get("ha.vip"));
			assertEquals(node.ip, node.settings.get("ha.selfIp"));
			assertEquals(node == first ? STANDBY : PRIMARY, node.settings.get("ha.peerIp"));
			assertTrue(key.equals(node.settings.get("ha.pairKey")), "兩台存的是同一把");
			assertNull(node.settings.get("ha.request"));
			assertNull(node.settings.get("ha.incoming"));
			assertTrue(Files.isRegularFile(conf(node)));
		}
	}

	/** 兩台都沒有啟用，授權不留在資料庫 */
	private void assertBothOff() {
		String key = lastKey();
		for (Node node : List.of(first, second)) {
			assertEquals("off", node.requests.phase());
			assertNull(node.settings.get("ha.enabled"));
			assertNull(node.settings.get("ha.pairKey"));
			assertFalse(Files.exists(conf(node)));
			assertFalse(node.rows().values().stream().anyMatch(value -> value.contains(key)));
		}
		assertNull(second.requests.confirmedRequest());
	}

	private void assertLastResult(String cause, String key, String arg, boolean standbyWritten) {
		JsonNode last = first.status(true).path("lastResult");
		assertEquals("failed", last.path("type").textValue());
		assertEquals(cause, last.path("cause").textValue());
		assertEquals(first.text(key, arg), last.path("reason").textValue());
		assertEquals(standbyWritten, last.path("standbyWritten").booleanValue(), key);
	}

	@Test
	void cancelAndAcceptCannotBothWin() throws Exception {
		requested();
		String request = first.settings.get("ha.request");
		String id = id();
		for (int i = 0; i < 60; i++) {
			first.started.clear();
			first.settings.set("ha.request", request);
			CountDownLatch go = new CountDownLatch(1);
			Future<Result> cancel = executor.submit(() -> {
				await(go);
				return first.requests.cancel();
			});
			Future<Result> accept = executor.submit(() -> {
				await(go);
				return accept(id, KEY, STANDBY);
			});
			go.countDown();
			boolean cancelWon = cancel.get(10, TimeUnit.SECONDS).key() == null;
			boolean acceptWon = accept.get(10, TimeUnit.SECONDS).key() == null;
			assertNotEquals(cancelWon, acceptWon, "一定只有一個成功");
			assertEquals(acceptWon ? "enabling" : "off", first.requests.phase());
			assertEquals(acceptWon ? 1 : 0, first.started.size());
		}
	}

	private void requested() {
		first.source = null;
		assertNull(request(PRIMARY, STANDBY, VIP).key());
		// 兩台都在本機位址上，第二台連過來時系統選的來源是 127.0.0.1
		first.source = STANDBY;
	}

	private Result confirm(String primaryIp, String standbyIp, String vip) {
		return second.requests.confirm(primaryIp, standbyIp, vip);
	}

	private Result accept(String id, String key, String source) {
		return first.requests.accept(id, PRIMARY, STANDBY, VIP, key, source);
	}

	/** 最近一次送出的要求編號 */
	private String id() {
		List<Map<String, String>> sent = second.received(INVITE);
		return sent.get(sent.size() - 1).get("id");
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
		second.markApplied();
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
