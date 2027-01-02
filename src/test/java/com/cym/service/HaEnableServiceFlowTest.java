package com.cym.service;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.URLDecoder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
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
import com.cym.ext.HaConfig;
import com.cym.model.Admin;
import com.cym.model.Credit;
import com.cym.model.Remote;
import com.cym.model.Setting;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.classic.spi.ThrowableProxyUtil;
import ch.qos.logback.core.read.ListAppender;
import cn.hutool.core.exceptions.ExceptionUtil;
import cn.hutool.core.util.ReflectUtil;

/**
 * E-958：啟用與重新啟用。兩台都是真的控制器與服務，各有自己的資料庫與 home，備機的端點經本機 HttpServer 呼叫，
 * 所以它的位址是 127.0.0.1；只代替 keepalived 服務（探測、釋放回執）與 nginx 的三步。
 */
class HaEnableServiceFlowTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String VIP = "127.0.0.100";
	private static final String PRIMARY_IP = "127.0.0.2";
	private static final String STANDBY_IP = "127.0.0.1";
	private static final String CREDIT_KEY = "credit-secret-958";
	/** 表單編碼會動到的字元都要原樣送到 */
	private static final String MAIL_PASS = "p+w d%20&=;\"密碼";
	private static final String VERSION = "/adminPage/remote/version";
	private static final String HOST = "/adminPage/remote/ha/host";
	private static final String PROBE = "/adminPage/remote/ha/probe";
	private static final String SYNC = "/adminPage/remote/ha/syncState";
	private static final String APPLY_CONF = "/adminPage/remote/ha/applyConf";
	private static final String APPLY = "/adminPage/remote/ha/apply";
	private static final String RELEASE = "/adminPage/remote/ha/release";
	private static final String PENDING = "ha.releasePending";
	private static final String CONF = "keepalived.conf";
	private static final String REQUEST = "release.req";
	private static final List<String> ALL = HaSyncService.CATEGORIES;
	private static final String KEY = "0123456789abcdef".repeat(4);
	private static final List<String> PAIR_KEYS = List.of("ha.pairKey", "ha.peerProtocol", "ha.peerPort", "ha.request", "ha.incoming");
	private static final String OTHER = "11111111-2222-3333-4444-555555555555";

	private record Call(String path, Map<String, String> form) {
	}

	/** 一台完整的 nginxWebUI，不含 HTTP */
	private static final class Node {
		final Path ha;
		private final String nic;
		private final String ip;
		final InMemorySqlHelper sql = new InMemorySqlHelper();
		/** 寫這個鍵就失敗，例外訊息帶著要寫的值 */
		volatile String failKey;
		/** 開著時設定檔一刪掉就回執 VIP 已放掉 */
		volatile boolean keepalivedUp = true;
		volatile Boolean inUse = false;
		/** 存好設定之後、寫設定檔之前要做的事 */
		volatile Runnable beforeWriteConf = () -> {
		};
		volatile HaApplyResult applied = new HaApplyResult(true, null, false, null);
		final Admin admin = new Admin();
		final MessageUtils messages = TestMessages.load();
		final SettingService settings = new SettingService() {
			@Override
			public void set(String key, String value) {
				if (key.equals(failKey)) {
					throw new IllegalStateException("cannot store " + value);
				}
				super.set(key, value);
			}
		};
		final HaService service = new HaService() {
			@Override
			public Boolean probe(String ip, String iface) {
				return inUse;
			}

			@Override
			public void writeConf(HaConfig config) throws IOException {
				beforeWriteConf.run();
				super.writeConf(config);
			}

			@Override
			public void removeConf() throws IOException {
				super.removeConf();
				if (keepalivedUp && Files.exists(haDir().resolve(REQUEST))) {
					answer();
				}
			}
		};
		final HaSyncService sync = new HaSyncService() {
			@Override
			public HaApplyResult applyLocal() {
				return applied;
			}

			@Override
			public HaApplyResult applyLocal(String operator) {
				operators.add(operator);
				return applied;
			}
		};
		/** 主備呼叫套用時用的操作人 */
		final List<String> operators = new CopyOnWriteArrayList<>();
		final HaPeerService peers = new HaPeerService();
		final HaEnableService enabler = new HaEnableService();
		final HaController controller = new HaController();

		Node(Path home, String nic, String ip) throws IOException {
			ha = Files.createDirectories(home.resolve("ha"));
			this.nic = nic;
			this.ip = ip;
			writeHost(System.currentTimeMillis(), false);
			settings.sqlHelper = sql;
			messages.setSettingService(settings);
			VersionConfig version = new VersionConfig();
			version.currentVersion = "9.9.9";
			service.homeConfig = new HomeConfig();
			service.homeConfig.home = home + "/";
			service.settingService = settings;
			service.versionConfig = version;
			sync.sqlHelper = sql;
			sync.settingService = settings;
			sync.haService = service;
			HaRequestService requests = new HaRequestService();
			requests.settingService = settings;
			requests.haService = service;
			peers.sqlHelper = sql;
			peers.settingService = settings;
			peers.haRequestService = requests;
			sync.haPeerService = peers;
			enabler.sqlHelper = sql;
			enabler.settingService = settings;
			enabler.haService = service;
			enabler.haSyncService = sync;
			// 這裡不看同步的傳送：9 類、帳號與郵件設定都當作已經送到
			enabler.haAutoSyncService = new HaAutoSyncService() {
				@Override
				AppliedPack packApplied() {
					return new AppliedPack(PackStatus.READY, "{}", sync.fingerprints(ALL));
				}

				@Override
				Problem deliver(Remote peer, AppliedPack pack, String syncId, Map<String, String> apply, long waitMs) {
					return null;
				}
			};
			enabler.haAccountSync = new HaAccountSync() {
				@Override
				public HaAutoSyncService.SyncResult push(Remote peer) {
					return new HaAutoSyncService.SyncResult(true, null, null);
				}
			};
			enabler.versionConfig = version;
			enabler.m = messages;
			enabler.hostWaitMs = 2_000;
			enabler.hostPollMs = 20;

			admin.setType(0);
			sql.insertOrUpdate(admin);
			Credit credit = new Credit();
			credit.setKey(CREDIT_KEY);
			credit.setAdminId(admin.getId());
			credit.setExpireTime(Long.MAX_VALUE);
			sql.insertOrUpdate(credit);
			CreditService credits = new CreditService();
			credits.sqlHelper = sql;
			AdminService admins = new AdminService();
			admins.sqlHelper = sql;
			admins.creditService = credits;
			ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
			ReflectUtil.setFieldValue(controller, "adminService", admins);
			ReflectUtil.setFieldValue(controller, "m", messages);
			ReflectUtil.setFieldValue(controller, "haService", service);
			ReflectUtil.setFieldValue(controller, "haSyncService", sync);
			ReflectUtil.setFieldValue(controller, "haEnableService", enabler);
			ReflectUtil.setFieldValue(controller, "haRequestService", requests);
			ReflectUtil.setFieldValue(controller, "haPeerService", peers);
			ReflectUtil.setFieldValue(controller, "settingService", settings);
			ReflectUtil.setFieldValue(controller, "versionConfig", version);
		}

		/** keepalived 服務每 10 秒寫一次的網卡清單；用 rename 換檔 */
		void writeHost(long time, boolean vipHere) throws IOException {
			String own = "{\"name\":\"" + nic + "\",\"address\":\"" + ip + "\",\"prefix\":8}";
			String vip = ",{\"name\":\"" + nic + "\",\"address\":\"" + VIP + "\",\"prefix\":8}";
			Path next = ha.resolveSibling("host.json.next");
			Files.writeString(next, "{\"time\":" + time + ",\"interfaces\":[" + own + (vipHere ? vip : "") + "]}");
			Files.move(next, ha.resolve("host.json"), StandardCopyOption.ATOMIC_MOVE);
		}

		/** 依現在的請求寫回執：VIP 已不在網卡上 */
		void answer() throws IOException {
			ObjectNode receipt = (ObjectNode) JSON.readTree(Files.readString(ha.resolve(REQUEST)));
			receipt.put("held", false);
			Files.writeString(ha.resolve("released.json"), receipt.toString());
		}

		/** 有人請這一台解除，還沒做到收尾 */
		void release(boolean clear) {
			try {
				service.releaseVip();
			} catch (IOException e) {
				throw new UncheckedIOException(e);
			}
			if (clear) {
				service.clear();
			}
		}

		void serviceDown() {
			keepalivedUp = false;
			service.releaseWaitMs = 50;
		}

		String get(String key) {
			return settings.get(key);
		}

		/** 整張 setting 表；轉成字串，之後改了資料列也不會跟著變。還原會換順序，所以排序 */
		List<String> rows() {
			return sql.findAll(Setting.class).stream().map(row -> row.getKey() + "=" + row.getValue()).sorted().toList();
		}

		/** home/ha/ 裡的檔名與內容 */
		Map<String, String> files() throws IOException {
			Map<String, String> contents = new TreeMap<>();
			try (Stream<Path> files = Files.list(ha)) {
				for (Path file : files.toList()) {
					contents.put(file.getFileName().toString(), Files.isDirectory(file) ? "(directory)" : Files.readString(file));
				}
			}
			return contents;
		}

		String conf() throws IOException {
			return Files.readString(ha.resolve(CONF));
		}

		/** 設定檔的位置被資料夾佔住就寫不進去；空的可以刪掉，有內容的連還原也會失敗 */
		void blockConf(boolean removable) throws IOException {
			Files.createDirectories(removable ? ha.resolve(CONF) : ha.resolve(CONF).resolve("child"));
		}
	}

	@TempDir
	Path temp;

	private final List<Call> calls = new CopyOnWriteArrayList<>();
	/** 備機回過的內容，包含沒送到的 */
	private final List<String> replied = new CopyOnWriteArrayList<>();
	private final List<Throwable> thrown = new CopyOnWriteArrayList<>();
	/** 備機照常做完事情，只換掉送回的狀態碼或內容 */
	private final Map<String, Integer> statuses = new ConcurrentHashMap<>();
	private final Map<String, String> bodies = new ConcurrentHashMap<>();
	/** 做完事情後斷線、不回應的次數；JDK 會自動重送一次 POST */
	private final Map<String, Integer> drops = new ConcurrentHashMap<>();
	/** 備機做完事情、還沒回應時要做的事 */
	private final Map<String, Runnable> beforeReply = new ConcurrentHashMap<>();
	/** 這個端點做完事情後要等 4 秒才回，超過測試縮短後的逾時；tearDown 會提早放開 */
	private volatile String slowPath;
	private final CountDownLatch replyNow = new CountDownLatch(1);
	private final ExecutorService executor = Executors.newCachedThreadPool();
	private HttpServer server;
	private Node primary;
	private Node standby;
	private String masterId;
	private final Remote remote = new Remote();
	/** 備機看到的連線來源 */
	private volatile String source = PRIMARY_IP;

	@BeforeEach
	void setUp() throws IOException {
		primary = new Node(temp.resolve("primary"), "eth1", PRIMARY_IP);
		standby = new Node(temp.resolve("standby"), "eth0", STANDBY_IP);
		server = HttpServer.create(new InetSocketAddress(STANDBY_IP, 0), 0);
		server.createContext("/", exchange -> {
			try (exchange) {
				String path = exchange.getRequestURI().getPath();
				Map<String, String> form = form(new String(exchange.getRequestBody().readAllBytes(), UTF_8));
				calls.add(new Call(path, form));
				int status = 200;
				String body;
				try {
					body = standbyReply(path, form);
				} catch (RuntimeException e) {
					thrown.add(e);
					status = 500;
					body = "error";
				}
				replied.add(body);
				beforeReply.getOrDefault(path, () -> {
				}).run();
				int left = drops.getOrDefault(path, 0);
				if (left > 0) {
					drops.put(path, left - 1);
					return;
				}
				if (path.equals(slowPath)) {
					awaitReplyNow();
				}
				byte[] bytes = bodies.getOrDefault(path, body).getBytes(UTF_8);
				// 長度 0 在 HttpServer 代表分塊傳送，沒有內容要給 -1
				exchange.sendResponseHeaders(statuses.getOrDefault(path, status), bytes.length == 0 ? -1 : bytes.length);
				if (bytes.length > 0) {
					exchange.getResponseBody().write(bytes);
				}
			}
		});
		server.setExecutor(executor);
		server.start();

		remote.setId("7");
		remote.setProtocol("http");
		remote.setIp(STANDBY_IP);
		remote.setPort(server.getAddress().getPort());
		remote.setCreditKey(CREDIT_KEY);
		primary.sql.insertOrUpdate(remote);
		masterId = primary.sync.ensureNodeId();
		syncToStandby(ALL);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		replyNow.countDown();
		server.stop(0);
		executor.shutdownNow();
	}

	@Test
	void enable_success_writesBoth() throws IOException {
		assertEnabled();
		assertEquals(List.of(VERSION, HOST, PROBE, SYNC, APPLY_CONF, APPLY), calls.stream().map(Call::path).toList());
		assertPaired();

		assertEquals("master", primary.get("ha.role"));
		assertEquals(VIP, primary.get("ha.vip"));
		assertEquals(remote.getId(), primary.get("ha.peerId"));
		assertEquals(STANDBY_IP, primary.get("ha.peerIp"));
		assertEquals(PRIMARY_IP, primary.get("ha.selfIp"));
		assertEquals("eth1", primary.get("ha.interface"));
		assertNull(primary.get("ha.peerNodeId"));

		assertEquals("backup", standby.get("ha.role"));
		assertEquals(VIP, standby.get("ha.vip"));
		assertEquals("", standby.get("ha.peerId"));
		assertEquals(PRIMARY_IP, standby.get("ha.peerIp"));
		assertEquals(STANDBY_IP, standby.get("ha.selfIp"));
		assertEquals("eth0", standby.get("ha.interface"));
		assertEquals(masterId, standby.get("ha.peerNodeId"));

		assertEquals("priority 150", line(primary, "priority"));
		assertEquals("priority 100", line(standby, "priority"));
		assertEquals("unicast_src_ip " + PRIMARY_IP, line(primary, "unicast_src_ip"));
		assertEquals("unicast_src_ip " + STANDBY_IP, line(standby, "unicast_src_ip"));
	}

	@Test
	void enable_clearsStaleConfigCheck() throws IOException {
		for (Node node : List.of(primary, standby)) {
			node.settings.set("ha.configSame", "same");
			node.settings.set("ha.configCheckTime", "1");
		}
		assertEnabled();
		for (Node node : List.of(primary, standby)) {
			assertNull(node.get("ha.configSame"));
			assertNull(node.get("ha.configCheckTime"));
		}
	}

	@Test
	void enable_freshPair_orderStandbyFirst() throws IOException {
		List<String> before = primary.rows();
		List<List<String>> seen = new CopyOnWriteArrayList<>();
		List<Boolean> state = new CopyOnWriteArrayList<>();
		beforeReply.put(APPLY, () -> {
			seen.add(primary.rows());
			state.add(Files.exists(primary.ha.resolve(CONF)));
			state.add(Files.exists(standby.ha.resolve(CONF)));
			state.add(standby.service.load() != null);
		});
		assertEnabled();
		assertEquals(List.of(before), seen);
		assertEquals(List.of(false, true, true), state);
	}

	@Test
	void reenable_item10ClearsPairThenStandbyFirst() throws IOException {
		assertEnabled();
		markBothFailed(List.of("server"));
		assertDisabled();
		syncToStandby(List.of("server"));
		primary.sync.markFailed(OTHER, List.of("http"));
		List<String> expected = new ArrayList<>(primary.rows());
		assertTrue(expected.remove("ha.applyPending." + remote.getId() + "=server=resynced"));

		List<List<String>> seen = new CopyOnWriteArrayList<>();
		beforeReply.put(APPLY, () -> seen.add(primary.rows()));
		assertEnabled();
		assertEquals(List.of(expected), seen);
	}

	@Test
	void enable_standbyFails_primaryUntouched() throws IOException {
		standby.settings.set("mail", "old@example.test");
		standby.settings.set("mail_user", "old");
		standby.settings.set("ha.configSame", "same");
		primary.settings.set("mail", "ops@example.test");
		primary.settings.set("mail_pass", MAIL_PASS);
		List<String> primaryRows = primary.rows();
		List<String> standbyRows = standby.rows();
		Map<String, String> primaryFiles = primary.files();
		Map<String, String> standbyFiles = standby.files();
		// 寫設定檔失敗，以及兩個交易各停在中間
		for (String failKey : new String[] { null, "mail_pass", "ha.peerNodeId", "ha.vip", "ha.authPass" }) {
			standby.failKey = failKey;
			if (failKey == null) {
				standby.blockConf(true);
			}
			assertFailed("haApply");
			assertEquals(primaryRows, primary.rows(), failKey);
			assertEquals(primaryFiles, primary.files(), failKey);
			assertEquals(standbyRows, standby.rows(), failKey);
			assertEquals(standbyFiles, standby.files(), failKey);
		}
		assertEquals(0, count(RELEASE), "備機明確說沒有寫，不必解除");

		standby.failKey = null;
		assertEnabled(false);
	}

	/** 備機連還原都失敗：不知道它的狀態 */
	@Test
	void enable_standbyCannotRestore_unconfirmed() throws IOException {
		standby.blockConf(false);
		List<String> before = primary.rows();
		List<String> standbyRows = standby.rows();
		assertFailed("haFailed");
		assertEquals(1, thrown.size());
		assertEquals(1, count(RELEASE));
		assertEquals(before, primary.rows());
		assertEquals(standbyRows, standby.rows(), "設定檔刪不掉也要還原設定");
	}

	@Test
	void enable_applyReplyLost_unconfirmed() throws IOException {
		assertEquals(15_000, primary.enabler.pairReadTimeoutMs);
		List<String> before = primary.rows();
		Map<String, String> files = primary.files();
		List<Boolean> written = new CopyOnWriteArrayList<>();
		beforeReply.put(APPLY, () -> written.add(standby.service.load() != null));
		int releases = 0;
		for (boolean dropped : new boolean[] { true, false }) {
			written.clear();
			if (dropped) {
				// 重送的那次也斷線
				drops.put(APPLY, 2);
			} else {
				primary.enabler.pairReadTimeoutMs = 1_500;
				slowPath = APPLY;
			}
			assertFailed("haFailed");
			assertFalse(written.isEmpty());
			assertFalse(written.contains(false), "備機其實寫了");
			assertEquals(++releases, count(RELEASE));
			assertEquals(before, primary.rows());
			assertEquals(files, primary.files());
			assertReleased(standby);
			drops.clear();
		}
	}

	/** JDK 自動重送的那次得到回應：備機不可以說已在一組主備中，否則主機會以為它沒有寫 */
	@Test
	void enable_applyResentAfterDrop_enables() throws IOException {
		drops.put(APPLY, 1);
		assertEnabled();
		assertEquals(2, count(APPLY));
		assertEquals(0, count(RELEASE));
		assertPaired();
	}

	@Test
	void enable_applyUnreadableReply_unconfirmed() throws IOException {
		List<String> before = primary.rows();
		String ok = "{\"success\":true,\"status\":\"200\",\"obj\":{\"applied\":true}}";
		int releases = 0;
		for (String body : List.of("", "<html>login</html>", "[]", "null", "{}", ok.substring(0, ok.length() - 4), ok + "x",
				"{\"success\":true}", ok.replace("\"applied\":true", "\"applied\":false"),
				ok.replace("\"applied\":true", "\"applied\":\"true\""), ok.replace("\"applied\":true", "\"applied\":1"),
				ok.replace("\"success\":true", "\"success\":\"true\""), ok.replace("\"success\":true", "\"success\":\"false\""))) {
			bodies.put(APPLY, body);
			assertFailed("haFailed");
			assertEquals(++releases, count(RELEASE), body);
			assertEquals(before, primary.rows(), body);
			assertReleased(standby);
		}
		// 內容是成功的，只有狀態碼不對
		bodies.put(APPLY, ok);
		for (int status : new int[] { 302, 404, 500 }) {
			statuses.put(APPLY, status);
			assertFailed("haFailed");
			assertEquals(++releases, count(RELEASE), "HTTP " + status);
			assertEquals(before, primary.rows(), "HTTP " + status);
			assertReleased(standby);
		}
		statuses.clear();
		assertEnabled();
	}

	@Test
	void enable_primaryWriteFails_releasesStandby() throws IOException {
		List<String> before = primary.rows();
		Map<String, String> files = primary.files();
		primary.blockConf(true);
		assertFailed("haRollback");
		assertEquals(1, count(RELEASE));
		assertEquals(before, primary.rows());
		assertEquals(files, primary.files());
		assertReleased(standby);
	}

	@Test
	void enable_primaryPartialWrite_restored() throws IOException {
		primary.settings.set("ha.configSame", "same");
		primary.settings.set("ha.configCheckTime", "1");
		List<String> before = primary.rows();
		Map<String, String> files = primary.files();
		for (String failKey : List.of("ha.enabled", "ha.role", "ha.peerId", "ha.authPass")) {
			primary.failKey = failKey;
			assertFailed("haRollback");
			assertEquals(before, primary.rows(), failKey);
			assertEquals(files, primary.files(), failKey);
			assertReleased(standby);
		}
		primary.failKey = null;
		assertEnabled();
	}

	/** 備機放掉了，但主機自己還原不了，不可以說已復原 */
	@Test
	void enable_primaryCannotRestore_unconfirmed() throws IOException {
		List<String> before = primary.rows();
		primary.blockConf(false);
		assertFailed("haFailed");
		assertEquals(1, count(RELEASE));
		assertEquals(before, primary.rows());
		assertReleased(standby);
	}

	@Test
	void enable_rollbackLost_unconfirmed() throws IOException {
		assertTrue(primary.enabler.releaseReadTimeoutMs > standby.service.releaseWaitMs);
		List<String> before = primary.rows();
		String released = "{\"success\":true,\"status\":\"200\",\"obj\":{\"released\":true}}";
		List<Runnable> failures = List.of(() -> drops.put(RELEASE, 2), () -> statuses.put(RELEASE, 500),
				() -> bodies.put(RELEASE, released.replace("\"released\":true", "\"released\":\"true\"")),
				() -> bodies.put(RELEASE, released.replace("\"success\":true", "\"success\":false")),
				// 服務停了，備機回沒放掉
				() -> standby.serviceDown());
		for (Runnable failure : failures) {
			primary.blockConf(true);
			failure.run();
			assertFailed("haFailed");
			assertEquals(before, primary.rows());
			drops.clear();
			statuses.clear();
			bodies.clear();
		}
		assertNotNull(standby.get(PENDING));
	}

	/** 等備機回應時，這一台被別人設成備機：等待時沒有持鎖，寫入前也要再核對一次 */
	@Test
	void enable_pairedMeanwhile_notOverwritten() throws IOException {
		List<HaEnableService.Failure> failures = new ArrayList<>();
		List<List<String>> paired = new CopyOnWriteArrayList<>();
		beforeReply.put(APPLY, () -> {
			HaEnableService.Failure failure = primary.enabler.apply("backup", "127.0.0.200", "127.0.0.3", PRIMARY_IP, OTHER, "9",
					"Other958", Map.of());
			if (failure != null) {
				failures.add(failure);
			}
			paired.add(primary.rows());
		});
		assertFailed("haRollback");
		assertEquals(List.of(), failures);
		assertEquals("backup", primary.get("ha.role"));
		assertEquals(paired, List.of(primary.rows()));
		assertEquals("auth_pass Other958", line(primary, "auth_pass"));
		assertEquals(1, count(RELEASE));
		assertReleased(standby);
	}

	@Test
	void enable_checkFails_nothingWritten() throws IOException {
		List<String> primaryRows = primary.rows();
		List<String> standbyRows = standby.rows();
		Map<String, String> primaryFiles = primary.files();
		Map<String, String> standbyFiles = standby.files();
		standby.inUse = true;
		assertFailed("haUsed");
		assertEquals(List.of(VERSION, HOST, PROBE), calls.stream().map(Call::path).toList());
		assertEquals(primaryRows, primary.rows());
		assertEquals(standbyRows, standby.rows());
		assertEquals(primaryFiles, primary.files());
		assertEquals(standbyFiles, standby.files());
	}

	/** 對方的原因是純文字，前端也當純文字顯示：不跳脫，{0}、$1、反斜線也不可以再被代換 */
	@Test
	void enable_standbyReason_shownAsIs() throws IOException {
		String reason = "unknown \"<b>\" & $1 \\d {0}";
		standby.applied = new HaApplyResult(false, "check", false, reason);
		assertEquals(primary.messages.get("remoteStr.haPreflight").replace("{0}", reason), failureMessage());
		assertEquals(0, count(APPLY));
	}

	@Test
	void enable_whileEnabling_refused() throws IOException {
		List<HaEnableService.Failure> second = new CopyOnWriteArrayList<>();
		beforeReply.put(APPLY_CONF, () -> second.add(primary.enabler.enable(primary.admin, remote.getId(), VIP)));
		assertEnabled();
		assertEquals(List.of(new HaEnableService.Failure("remoteStr.haChecking", null)), second);
		assertNotNull(primary.messages.get("remoteStr.haChecking"));
	}

	@Test
	void enable_nodeDeletedDuringChecks_nothingWritten() throws IOException {
		List<String> before = primary.rows();
		beforeReply.put(APPLY_CONF, () -> primary.sql.deleteById(remote.getId(), Remote.class));
		assertFailed("haFailed");
		assertEquals(0, count(APPLY));
		assertEquals(before, primary.rows());
	}

	@Test
	void enable_nodeDeletedWhileStandbyApplies_rollsBack() throws IOException {
		List<String> before = primary.rows();
		Map<String, String> files = primary.files();
		beforeReply.put(APPLY, () -> primary.sql.deleteById(remote.getId(), Remote.class));
		assertFailed("haRollback");
		assertEquals(1, count(RELEASE));
		assertEquals(before, primary.rows());
		assertEquals(files, primary.files());
		assertReleased(standby);

		// 備機沒確認放掉
		primary.sql.insertOrUpdate(remote);
		statuses.put(RELEASE, 500);
		assertFailed("haFailed");
		assertEquals(before, primary.rows());
		assertEquals(files, primary.files());
	}

	/** 解除不拿寫入的鎖：存好設定之後才來的請求會看到啟用中，之後寫的設定檔沒有人會刪 */
	@Test
	void enable_releasedWhileWriting_noConfLeft() throws IOException {
		for (Node node : List.of(primary, standby)) {
			// 已清設定；已確認、還沒清設定；還在等回執
			for (String step : List.of("cleared", "confirmed", "waiting")) {
				if ("waiting".equals(step)) {
					node.serviceDown();
				}
				node.beforeWriteConf = () -> node.release("cleared".equals(step));
				assertFailed(node == primary ? "haRollback" : "haApply");
				assertFalse(Files.exists(node.ha.resolve(CONF)), step);
				assertNull(node.get("ha.enabled"), step);
				String id = node.get(PENDING);
				assertNotNull(id, step);
				assertEquals(id, JSON.readTree(node.files().get(REQUEST)).path("id").textValue(), step);
				assertEquals(!"waiting".equals(step), node.service.releaseConfirmed(), step);

				node.beforeWriteConf = () -> {
				};
				node.answer();
				assertFalse(node.service.recheckRelease(), step);
			}
			node.keepalivedUp = true;
		}
		assertEnabled();
	}

	@Test
	void enable_hostStaleAfterChecks_refused() throws IOException {
		String local = primary.messages.get("remoteStr.local");
		List<String> before = primary.rows();
		Path host = primary.ha.resolve("host.json");
		String stale = Files.readString(host).replaceFirst("\"time\":\\d+", "\"time\":" + (System.currentTimeMillis() - 60_000));
		beforeReply.put(APPLY_CONF, () -> {
			try {
				Files.writeString(host, stale);
			} catch (IOException e) {
				throw new UncheckedIOException(e);
			}
		});
		assertFailed("haStale", local);

		Files.writeString(host, stale.replaceFirst("\"time\":\\d+", "\"time\":" + System.currentTimeMillis()));
		beforeReply.put(APPLY_CONF, () -> {
			try {
				Files.delete(host);
			} catch (IOException e) {
				throw new UncheckedIOException(e);
			}
		});
		assertFailed("haMissing", local);
		assertEquals(0, count(APPLY));
		assertEquals(before, primary.rows());
	}

	@Test
	void enable_carriesMailSettings() throws IOException {
		Map<String, String> mail = Map.of("mail", "ops@example.test", "mail_host", "smtp.example.test", "mail_port", "465",
				"mail_from", "Ops <ops@example.test>", "mail_user", "ops+1", "mail_pass", MAIL_PASS, "mail_ssl", "true");
		assertEquals(7, HaEnableService.MAIL_KEYS.size());
		assertTrue(HaEnableService.MAIL_KEYS.containsAll(mail.keySet()));
		mail.forEach(primary.settings::set);
		standby.settings.set("mail", "old@example.test");
		assertEnabled(false);
		mail.forEach((key, value) -> assertEquals(value, standby.get(key), key));

		// 主機沒有的也要從備機移除，空字串照樣帶過去
		assertDisabled();
		primary.settings.remove("mail_user");
		primary.settings.remove("mail_pass");
		primary.settings.set("mail_ssl", "");
		assertEnabled(false);
		for (String key : HaEnableService.MAIL_KEYS) {
			assertEquals(primary.get(key), standby.get(key), key);
		}
		assertNull(standby.get("mail_pass"));
	}

	@Test
	void enable_noMail_mailMissingTrue() throws IOException {
		assertEnabled(true);
		assertDisabled();
		primary.settings.set("mail", " ");
		assertEnabled(true);
	}

	@Test
	void enable_releasePending_blocked() throws IOException {
		for (Node node : List.of(primary, standby)) {
			node.settings.set(PENDING, OTHER);
			Files.writeString(node.ha.resolve(REQUEST), "{\"id\":\"" + OTHER + "\",\"vip\":\"127.0.0.200\",\"time\":1790000000500}");
			assertEquals(true, node.service.localStatus().get("releasePending"));
			if (node == primary) {
				assertFailed("haExists");
			} else {
				assertFailed("haPeerActive", peer());
			}
			assertEquals(OTHER, node.get(PENDING));
			assertEquals(0, count(APPLY));

			// 回執到了就能啟用
			node.answer();
			assertFalse(node.service.recheckRelease());
		}
		assertEnabled();
	}

	@Test
	void reenable_rightAfterDisable_vipLeftOnPrimary() throws Exception {
		assertReenabledWhileVipLeft(primary);
	}

	@Test
	void reenable_rightAfterDisable_vipLeftOnStandby() throws Exception {
		assertReenabledWhileVipLeft(standby);
	}

	/** 停用一完成就用同一個 VIP 再啟用：這一台的 host.json 還是放掉 VIP 之前寫的，稍後才重寫 */
	private void assertReenabledWhileVipLeft(Node holder) throws Exception {
		primary.enabler.hostWaitMs = 10_000;
		assertEnabled();
		holder.writeHost(System.currentTimeMillis() - 5_000, true);
		assertDisabled();
		assertReleased(holder);
		Future<?> rewritten = executor.submit(() -> {
			TimeUnit.MILLISECONDS.sleep(500);
			holder.writeHost(System.currentTimeMillis(), false);
			return null;
		});
		assertEnabled();
		rewritten.get(10, TimeUnit.SECONDS);
		assertPaired();
	}

	/** 停用後 VIP 還在網卡上（別人加的）就不能再啟用 */
	@Test
	void reenable_vipStillOnNode_refused() throws Exception {
		for (Node holder : List.of(primary, standby)) {
			assertEnabled();
			assertDisabled();
			long applied = count(APPLY);
			holder.writeHost(System.currentTimeMillis() - 5_000, true);
			Future<?> rewritten = executor.submit(() -> {
				TimeUnit.MILLISECONDS.sleep(500);
				holder.writeHost(System.currentTimeMillis(), true);
				return null;
			});
			assertFailed(holder == primary ? "haSamePrimary" : "haSameStandby");
			rewritten.get(10, TimeUnit.SECONDS);
			assertEquals(applied, count(APPLY));
			assertReleased(primary);
			assertReleased(standby);
			holder.writeHost(System.currentTimeMillis(), false);
		}
	}

	/** 新的釋放請求不可以被當成已確認的舊請求收掉 */
	@Test
	void reenable_thenDisable_newRequestKept() throws IOException {
		assertEnabled();
		assertDisabled();
		assertEnabled();
		primary.serviceDown();
		JsonNode result = disable();
		assertFalse(result.path("success").booleanValue());
		assertEquals(primary.messages.get("remoteStr.haDisableError"), result.path("msg").textValue());

		String id = primary.get(PENDING);
		assertNotNull(id);
		for (int i = 0; i < 2; i++) {
			assertTrue(primary.service.recheckRelease());
			assertEquals(id, primary.get(PENDING));
			assertEquals(id, JSON.readTree(primary.files().get(REQUEST)).path("id").textValue());
		}
		primary.answer();
		assertDisabled();
		assertReleased(primary);
	}

	@Test
	void reenable_whileStandbyUnreachable_item5() throws IOException {
		assertEnabled();
		int open = disableWithStandbyUnreachable();
		assertFailed("haUnreachable", peer());
		remote.setPort(open);
	}

	@Test
	void reenable_standbyStillPaired_item5() throws IOException {
		assertEnabled();
		remote.setPort(disableWithStandbyUnreachable());
		assertNotNull(standby.service.load());
		List<String> standbyRows = standby.rows();
		assertFailed("haPeerActive", peer());
		assertEquals(standbyRows, standby.rows());
	}

	@Test
	void reenable_afterFailDisableResync_enables() throws IOException {
		assertEnabled();
		String firstPass = primary.get("ha.authPass");
		markBothFailed(List.of("server"));
		assertDisabled();
		assertFailed("haSyncFirst");

		syncToStandby(List.of("server"));
		assertEnabled();
		assertEquals(Map.of(), primary.sync.pending(remote.getId()));
		assertEquals(Map.of(), standby.sync.pending(masterId));
		assertPaired();
		assertNotEquals(firstPass, primary.get("ha.authPass"), "每次啟用都重新產生");
	}

	@Test
	void reenable_resyncedToOtherNode_item9() throws IOException {
		assertEnabled();
		markBothFailed(List.of("server"));
		assertDisabled();
		primary.sync.commitSource("8", UUID.randomUUID().toString(), primary.sync.fingerprints(ALL));
		primary.sync.markResynced("8", ALL);
		assertFailed("haSyncFirst");
		assertEquals(Map.of("server", "failed"), primary.sync.pending(remote.getId()));
	}

	// ---- E-1004：兩台各自輸入 IP 的新配對，沒有節點 ----

	@Test
	void newPair_writesTheSameKeyOnBoth() throws IOException {
		Remote peer = confirmPair();
		// 第一次的回應沒送到，JDK 重送的那次也要成功
		drops.put(APPLY, 1);
		assertNull(primary.enabler.pair(peer, VIP));
		assertEquals(List.of(APPLY, APPLY), calls.stream().map(Call::path).toList());
		assertPaired();
		assertEquals(OTHER, primary.get("ha.peerId"));
		assertEquals("", standby.get("ha.peerId"));
		assertEquals(masterId, standby.get("ha.peerNodeId"));
		for (Node node : List.of(primary, standby)) {
			assertTrue(KEY.equals(node.get("ha.pairKey")));
			assertEquals("http", node.get("ha.peerProtocol"));
			assertEquals(String.valueOf(server.getAddress().getPort()), node.get("ha.peerPort"));
			assertNull(node.get("ha.request"));
			assertNull(node.get("ha.incoming"));
		}

		// 啟用後用存下來的授權找對方，停用後兩台都不再接受
		assertTrue(host(KEY).path("success").booleanValue());
		assertFalse(host(KEY.replace('0', '1')).path("success").booleanValue());
		assertDisabled();
		calls.forEach(call -> {
			assertTrue(KEY.equals(call.form().get("haKey")), call.path());
			assertFalse(call.form().containsKey("creditKey"), call.path());
		});
		for (Node node : List.of(primary, standby)) {
			assertReleased(node);
			PAIR_KEYS.forEach(key -> assertNull(node.get(key), key));
			assertNull(node.peers.peer());
		}
		assertFalse(host(KEY).path("success").booleanValue());
		for (String text : replied) {
			assertFalse(text.contains(KEY));
		}
	}

	@Test
	void newPair_primaryWriteFails_bothForgetTheKey() throws IOException {
		Remote peer = confirmPair();
		List<String> before = primary.rows();
		primary.blockConf(true);
		assertEquals(new HaEnableService.Failure("remoteStr.haRollback", null, true), primary.enabler.pair(peer, VIP));
		assertEquals(before, primary.rows());
		assertReleased(standby);
		PAIR_KEYS.forEach(key -> assertNull(standby.get(key), key));
	}

	@Test
	void newPair_standbyWriteFails_keepsTheConfirmation() throws IOException {
		Remote peer = confirmPair();
		List<String> primaryRows = primary.rows();
		List<String> standbyRows = standby.rows();
		standby.blockConf(true);
		assertEquals(new HaEnableService.Failure("remoteStr.haApply", null), primary.enabler.pair(peer, VIP));
		assertEquals(primaryRows, primary.rows());
		assertEquals(standbyRows, standby.rows());
	}

	/** 第二台只接受自己確認過的三個 IP，帶著正確的授權也一樣 */
	@Test
	void newPair_applyMustMatchTheConfirmedValues() throws IOException {
		confirmPair();
		List<String> before = standby.rows();
		Map<String, String> form = applyForm();
		for (String field : List.of("vip", "peerIp", "selfIp")) {
			Map<String, String> changed = new HashMap<>(form);
			changed.put(field, "127.0.0.200");
			assertFalse(JSON.readTree(standbyReply(APPLY, changed)).path("success").booleanValue(), field);
			changed.remove(field);
			assertFalse(JSON.readTree(standbyReply(APPLY, changed)).path("success").booleanValue(), field);
		}
		source = "127.0.0.3";
		assertEquals(standby.messages.get("remoteStr.noPermission"),
				JSON.readTree(standbyReply(APPLY, form)).path("msg").textValue());
		source = PRIMARY_IP;
		assertEquals(before, standby.rows());
		assertNull(standby.service.load());
		for (int i = 0; i < 2; i++) {
			assertTrue(JSON.readTree(standbyReply(APPLY, form)).path("obj").path("applied").booleanValue());
		}
		form.put("vip", "127.0.0.200");
		assertFalse(JSON.readTree(standbyReply(APPLY, form)).path("success").booleanValue(), "已經啟用的不能改");
		assertEquals(VIP, standby.get("ha.vip"));
	}

	/** 授權和確認過的三個 IP 都對，但確認已經失效、還沒啟用 */
	@Test
	void newPair_applyAfterTheConfirmationEnded_isRefused() throws IOException {
		confirmPair();
		HaRequestService.HaRequest confirmed = standby.peers.haRequestService.confirmedRequest();
		assertNotNull(confirmed);
		Map<String, String> form = applyForm();
		long now = System.currentTimeMillis();
		for (HaRequestService.HaRequest ended : List.of(confirmed.withState(HaRequestService.CANCELLED, now),
				confirmed.withState(HaRequestService.INCOMING, now),
				confirmed.withState(HaRequestService.CONFIRMED, now - TimeUnit.MINUTES.toMillis(16)))) {
			standby.settings.set("ha.incoming", JSON.writeValueAsString(ended));
			assertEquals(standby.messages.get("remoteStr.noPermission"),
					JSON.readTree(standbyReply(APPLY, form)).path("msg").textValue(), ended.state());
		}
		// 通過授權檢查之後才失效的
		assertEquals(new HaEnableService.Failure("remoteStr.haMismatchSummary", null), standby.enabler.applyFromPeer("backup", VIP,
				PRIMARY_IP, STANDBY_IP, masterId, form.get("routerId"), form.get("authPass"), Map.of(), null));
		assertReleased(standby);
		PAIR_KEYS.forEach(key -> assertNull(standby.get(key), key));
	}

	/** 等備機寫入時，這一台的要求被清掉了 */
	@Test
	void newPair_requestGone_isNotEnabled() throws IOException {
		Remote peer = confirmPair();
		beforeReply.put(APPLY, () -> primary.settings.remove("ha.request"));
		assertEquals(new HaEnableService.Failure("remoteStr.haRollback", null, true), primary.enabler.pair(peer, VIP));
		assertReleased(primary);
		assertReleased(standby);
		assertNull(primary.get("ha.pairKey"));
	}

	@Test
	void enablePair_doesNotCompareTheConfiguration() throws IOException {
		confirmPair();
		standby.sync.markFailed(masterId, List.of("server"));
		assertNull(primary.enabler.enablePair(primary.peers.haRequestService.enablingRequest()));
		assertEquals(List.of(VERSION, HOST, PROBE, APPLY_CONF, APPLY), calls.stream().map(Call::path).toList());
		assertPaired();
	}

	/** 9 類、帳號與郵件設定的傳送在 HaRequestServiceTest */
	@Test
	void prepareStandby_appliesTheStandbyConfiguration() throws IOException {
		Remote peer = confirmPair();
		assertNull(primary.enabler.prepareStandby(peer));
		assertEquals(List.of(APPLY_CONF), calls.stream().map(Call::path).toList());
		standby.applied = new HaApplyResult(false, "reload", false, "reload failed");
		assertEquals(new HaEnableService.Failure("remoteStr.haPreflight", "reload failed", true), primary.enabler.prepareStandby(peer));
		statuses.put(APPLY_CONF, 500);
		assertEquals(new HaEnableService.Failure("remoteStr.haReloadUnknown", "-", true), primary.enabler.prepareStandby(peer));
		for (Node node : List.of(primary, standby)) {
			assertNull(node.service.load());
		}
	}

	private Map<String, String> applyForm() {
		return new HashMap<>(Map.of("haKey", KEY, "role", "backup", "vip", VIP, "peerIp", PRIMARY_IP, "selfIp", STANDBY_IP,
				"peerNodeId", masterId, "routerId", "9", "authPass", UUID.randomUUID().toString().substring(0, 8)));
	}

	@Test
	void newPair_applyConfIsRecordedAsHa() throws IOException {
		confirmPair();
		Map<String, String> form = Map.of("haKey", KEY, "sourceId", masterId, "clearPending", "all");
		assertTrue(JSON.readTree(standbyReply(APPLY_CONF, form)).path("obj").path("ok").booleanValue());
		assertEquals(List.of("ha"), standby.operators);
		assertTrue(JSON.readTree(standbyReply(APPLY_CONF, Map.of("creditKey", CREDIT_KEY))).path("success").booleanValue());
		assertEquals(List.of("ha"), standby.operators, "節點的呼叫照舊用帳號");
	}

	/** 第二台剛確認、兩台都還沒寫入；回傳第一台要寫入的對方 */
	private Remote confirmPair() throws IOException {
		primary.sql.deleteById(remote.getId(), Remote.class);
		long now = System.currentTimeMillis();
		HaRequestService.HaRequest request = new HaRequestService.HaRequest("ab".repeat(16), HaRequestService.ENABLING, now, PRIMARY_IP,
				STANDBY_IP, VIP, "http", server.getAddress().getPort(), KEY, OTHER);
		primary.settings.set("ha.request", JSON.writeValueAsString(request));
		standby.settings.set("ha.incoming", JSON.writeValueAsString(request.withState(HaRequestService.CONFIRMED, now)));
		return primary.peers.peer();
	}

	private JsonNode host(String key) throws IOException {
		return JSON.readTree(standbyReply(HOST, Map.of("haKey", key)));
	}

	@Test
	void logsAndReplies_haveNoSecrets() throws IOException {
		primary.settings.set("mail_pass", MAIL_PASS);
		List<Logger> loggers = Stream.of(HaEnableService.class, HaService.class, HaController.class)
				.map(type -> (Logger) LoggerFactory.getLogger(type)).toList();
		ListAppender<ILoggingEvent> appender = new ListAppender<>();
		appender.start();
		loggers.forEach(logger -> logger.addAppender(appender));
		try {
			for (String failKey : List.of("mail_pass", "ha.authPass")) {
				standby.failKey = failKey;
				assertFailed("haApply");
			}
			standby.failKey = null;
			primary.failKey = "ha.authPass";
			assertFailed("haRollback");
			primary.failKey = null;
			drops.put(APPLY, 2);
			assertFailed("haFailed");
			statuses.put(APPLY, 500);
			assertFailed("haFailed");
			statuses.clear();
			primary.blockConf(false);
			assertFailed("haFailed");
			Files.delete(primary.ha.resolve(CONF).resolve("child"));
			Files.delete(primary.ha.resolve(CONF));
			standby.blockConf(false);
			assertFailed("haFailed");
			Files.delete(standby.ha.resolve(CONF).resolve("child"));
			Files.delete(standby.ha.resolve(CONF));
			assertEnabled();
		} finally {
			loggers.forEach(logger -> logger.detachAppender(appender));
			appender.stop();
		}

		List<String> secrets = new ArrayList<>(List.of(CREDIT_KEY, MAIL_PASS));
		calls.stream().filter(call -> APPLY.equals(call.path())).forEach(call -> secrets.add(call.form().get("authPass")));
		List<String> texts = new ArrayList<>(replied);
		for (ILoggingEvent event : appender.list) {
			texts.add(event.getFormattedMessage()
					+ (event.getThrowableProxy() == null ? "" : ThrowableProxyUtil.asString(event.getThrowableProxy())));
		}
		thrown.forEach(e -> texts.add(ExceptionUtil.stacktraceToString(e, -1)));
		assertEquals(1, thrown.size());
		assertFalse(appender.list.isEmpty());
		for (String text : texts) {
			for (String secret : secrets) {
				assertFalse(text.contains(secret), text);
			}
			assertFalse(text.contains("routerId"), text);
		}
	}

	/** 兩台都啟用，設定檔的密碼與 virtual_router_id 相同，也和各自的設定相同 */
	private void assertPaired() throws IOException {
		String routerId = primary.get("ha.routerId");
		String authPass = primary.get("ha.authPass");
		assertTrue(Integer.parseInt(routerId) >= 1 && Integer.parseInt(routerId) <= 255, routerId);
		assertTrue(authPass.matches("[A-Za-z0-9]{8}"));
		for (Node node : List.of(primary, standby)) {
			assertEquals("true", node.get("ha.enabled"));
			assertEquals(routerId, node.get("ha.routerId"));
			assertEquals(authPass, node.get("ha.authPass"));
			assertEquals("virtual_router_id " + routerId, line(node, "virtual_router_id"));
			assertEquals("auth_pass " + authPass, line(node, "auth_pass"));
		}
	}

	private static void assertReleased(Node node) throws IOException {
		assertNull(node.service.load());
		assertNull(node.get(PENDING));
		assertEquals(List.of("host.json"), List.copyOf(node.files().keySet()));
	}

	private static String line(Node node, String name) throws IOException {
		return node.conf().lines().map(String::trim).filter(line -> line.startsWith(name + " ")).findFirst().orElseThrow();
	}

	private void assertEnabled() throws IOException {
		assertEnabled(primary.get("mail") == null);
	}

	/** 整份 obj 相符：多出任何欄位都會失敗 */
	private void assertEnabled(boolean mailMissing) throws IOException {
		JsonNode result = enable();
		assertTrue(result.path("success").booleanValue(), result.toString());
		assertEquals(JSON.readTree("{\"mailMissing\":" + mailMissing + "}"), result.path("obj"));
	}

	private void assertFailed(String key) throws IOException {
		assertFailed(key, null);
	}

	private void assertFailed(String key, String arg) throws IOException {
		String message = primary.messages.get("remoteStr." + key);
		assertNotNull(message, key);
		assertEquals(arg == null ? message : message.replace("{0}", arg), failureMessage());
	}

	private String failureMessage() throws IOException {
		JsonNode result = enable();
		assertFalse(result.path("success").booleanValue(), result.toString());
		assertTrue(result.path("obj").isNull());
		return result.path("msg").textValue();
	}

	private JsonNode enable() throws IOException {
		return call(primaryContext(), () -> primary.controller.enable(remote.getId(), VIP));
	}

	private JsonNode disable() throws IOException {
		return call(primaryContext(), () -> primary.controller.disable());
	}

	private void assertDisabled() throws IOException {
		JsonNode result = disable();
		assertTrue(result.path("success").booleanValue(), result.toString());
		assertEquals(JSON.readTree("{\"partial\":false}"), result.path("obj"));
	}

	/** 主機單邊停用；回傳原本的埠，節點還留在連不到的埠 */
	private int disableWithStandbyUnreachable() throws IOException {
		int open = remote.getPort();
		try (ServerSocket closed = new ServerSocket(0)) {
			remote.setPort(closed.getLocalPort());
		}
		JsonNode result = disable();
		assertEquals(JSON.readTree("{\"partial\":true,\"reason\":\"unreachable\"}"), result.path("obj"));
		assertReleased(primary);
		return open;
	}

	private FakeContext primaryContext() {
		return new FakeContext("/adminPage/remote/ha").method("POST").session("admin", primary.admin);
	}

	/** 實際送出的 JSON；控制器沒有自己輸出時由框架序列化回傳值 */
	private static JsonNode call(FakeContext context, Supplier<JsonResult<?>> action) throws IOException {
		ContextHolder.currentSet(context);
		try {
			JsonResult<?> result = action.get();
			return JSON.readTree(context.getRendered() ? context.outputText() : JSON.writeValueAsString(result));
		} finally {
			ContextHolder.currentRemove();
		}
	}

	/** 備機真的端點：creditKey 換成帳號，再照自己的資料庫回答 */
	private String standbyReply(String path, Map<String, String> form) throws IOException {
		FakeContext context = new FakeContext(path) {
			@Override
			public String remoteIp() {
				return source;
			}
		}.method("POST");
		form.forEach((name, value) -> context.param(name, value));
		HaController controller = standby.controller;
		return switch (path) {
			case VERSION -> "{\"version\":\"9.9.9\",\"nginx\":1}";
			case HOST -> call(context, () -> controller.host()).toString();
			case PROBE -> call(context, () -> controller.probe(form.get("ip"))).toString();
			case SYNC -> call(context, () -> controller.syncState(form.get("sourceId"))).toString();
			case APPLY_CONF ->
				call(context, () -> controller.applyConf(form.get("sourceId"), form.get("clearPending"))).toString();
			case APPLY -> call(context, () -> controller.apply(form.get("role"), form.get("vip"), form.get("peerIp"),
					form.get("selfIp"), form.get("peerNodeId"), form.get("routerId"), form.get("authPass"))).toString();
			case RELEASE -> call(context, () -> controller.release()).toString();
			default -> throw new IllegalArgumentException(path);
		};
	}

	private static Map<String, String> form(String body) {
		Map<String, String> form = new HashMap<>();
		for (String pair : body.split("&")) {
			String[] parts = pair.split("=", 2);
			form.put(URLDecoder.decode(parts[0], UTF_8), parts.length < 2 ? "" : URLDecoder.decode(parts[1], UTF_8));
		}
		return form;
	}

	private long count(String path) {
		return calls.stream().filter(call -> path.equals(call.path())).count();
	}

	private String peer() {
		return STANDBY_IP + ":" + remote.getPort();
	}

	/** 沒有啟用時的普通同步成功，在兩端留下的基準與待套用 */
	private void syncToStandby(List<String> categories) {
		String syncId = UUID.randomUUID().toString();
		standby.sync.commitSelf(syncId, categories);
		standby.sync.markResynced(masterId, categories);
		primary.sync.commitSource(remote.getId(), syncId, primary.sync.fingerprints(categories));
		primary.sync.markResynced(remote.getId(), categories);
	}

	/** 啟用期間套用失敗，兩端都會留下 */
	private void markBothFailed(List<String> categories) {
		primary.sync.markFailed(remote.getId(), categories);
		standby.sync.markFailed(masterId, categories);
	}

	private void awaitReplyNow() {
		try {
			replyNow.await(4, TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}
}
