package com.cym.controller.adminPage;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.HaConfig;
import com.cym.model.Cert;
import com.cym.model.DenyAllow;
import com.cym.model.Remote;
import com.cym.service.HaAppliedConf;
import com.cym.service.HaService;
import com.cym.service.HaSyncService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.TimeExeUtils;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

/** E-964：主機首次申請憑證成功後設 ha.firstCertPending，憑證同步給配對的備機後清掉。備機的 syncState 用本機 HttpServer 代替 */
@EnabledOnOs(OS.LINUX)
class CertControllerFirstCertTest {
	private static final List<String> ALL = HaSyncService.CATEGORIES;
	private static final String FIRST_CERT_PENDING = "ha.firstCertPending";
	private static final String AUTH_PASS = "Fake964X";
	private static final String ISSUED = "Your cert is in: /fixture/cert.pem\nYour cert key is in: /fixture/cert.key\n"
			+ "And the full-chain cert is in: /fixture/fullchain.pem\n";

	/** 一次 applyChanges 的內容 */
	private record Change(Map<String, String> set, Set<String> remove) {
	}

	@TempDir
	Path home;

	/** 備機各類最後收到的同步編號；備機自己都沒改過 */
	private final Map<String, String> peerIds = new ConcurrentHashMap<>();
	private HttpServer server;

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final List<Change> changes = new ArrayList<>();
	private boolean flagWriteFails;
	private final SettingService settings = new SettingService() {
		@Override
		public void set(String key, String value) {
			if (flagWriteFails && FIRST_CERT_PENDING.equals(key)) {
				throw new IllegalStateException("cannot write " + AUTH_PASS);
			}
			super.set(key, value);
		}

		@Override
		public void applyChanges(Map<String, String> set, Set<String> remove) {
			changes.add(new Change(set, remove));
			super.applyChanges(set, remove);
		}
	};
	private final HaService haService = new HaService();
	private final HaSyncService syncService = new HaSyncService();
	private final Remote peer = new Remote();
	private final CertController controller = new CertController();
	private String output = ISSUED;
	private int reloads;

	@BeforeEach
	void setUp() throws IOException {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/adminPage/remote/ha/syncState", exchange -> {
			try (exchange) {
				exchange.getRequestBody().readAllBytes();
				byte[] bytes = syncState().getBytes(UTF_8);
				exchange.sendResponseHeaders(200, bytes.length);
				exchange.getResponseBody().write(bytes);
			}
		});
		server.start();

		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home + "/";
		homeConfig.acmeSh = homeConfig.home + ".acme.sh/acme.sh";
		MessageUtils messages = TestMessages.load();
		messages.setSettingService(settings);
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(haService, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(haService, "settingService", settings);
		ReflectUtil.setFieldValue(syncService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(syncService, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(controller, "m", messages);
		controller.settingService = settings;
		controller.haService = haService;
		controller.haAppliedConf = new HaAppliedConf() {
			@Override
			public String certFingerprint() {
				return null;
			}
		};
		controller.timeExeUtils = new TimeExeUtils() {
			@Override
			public String execCMD(List<String> cmd, String[] envs, long timeout) {
				return output;
			}
		};
		controller.confController = new ConfController() {
			@Override
			public JsonResult reload(String nginxPath, String nginxExe, String nginxDir) {
				reloads++;
				return renderSuccess();
			}
		};

		peer.setProtocol("http");
		peer.setIp("127.0.0.1");
		peer.setPort(server.getAddress().getPort());
		peer.setCreditKey("k1");
		sql.insertOrUpdate(peer);
		syncService.ensureNodeId();
	}

	@AfterEach
	void tearDown() {
		server.stop(0);
	}

	@Test
	void apply_firstIssue_setsFirstCertPending() {
		enable("master");
		Cert cert = cert("first.example");
		output = "no certificate issued";
		assertFalse(apply(cert, "issue").isSuccess());
		assertNull(settings.get(FIRST_CERT_PENDING), "申請失敗");

		output = ISSUED;
		assertTrue(apply(cert, "issue").isSuccess());
		assertEquals("true", settings.get(FIRST_CERT_PENDING));

		// 旗標寫不進去：憑證已經拿到，仍是成功；log 不帶例外訊息
		settings.remove(FIRST_CERT_PENDING);
		flagWriteFails = true;
		Cert second = cert("second.example");
		try (LogCapture log = LogCapture.attach(CertController.class)) {
			assertTrue(apply(second, "issue").isSuccess());
			assertEquals(1, log.messages().size());
			assertFalse(log.messages().get(0).contains(AUTH_PASS));
		}
		assertNull(settings.get(FIRST_CERT_PENDING));
		assertEquals("/fixture/fullchain.pem", sql.findById(second.getId(), Cert.class).getPem());
	}

	@Test
	void apply_renewDeleteAutoRenew_noFirstCertPending() {
		enable("master");
		Cert cert = cert("first.example");
		assertTrue(apply(cert, "renew").isSuccess());
		assertEquals(1, reloads);
		assertNull(settings.get(FIRST_CERT_PENDING), "續期");

		Cert edit = new Cert();
		edit.setId(cert.getId());
		edit.setAutoRenew(1);
		assertTrue(controller.setAutoRenew(edit).isSuccess());
		assertEquals(1, sql.findById(cert.getId(), Cert.class).getAutoRenew());
		assertNull(settings.get(FIRST_CERT_PENDING), "改自動續期");

		assertTrue(controller.del(cert.getId()).isSuccess());
		assertNull(sql.findById(cert.getId(), Cert.class));
		assertNull(settings.get(FIRST_CERT_PENDING), "刪憑證");

		assertTrue(apply(cert("second.example"), "issue").isSuccess());
		assertEquals("true", settings.get(FIRST_CERT_PENDING), "同一台首次申請就會設");
	}

	@Test
	void apply_notEnabledOrBackup_noFirstCertPending() {
		Cert cert = cert("first.example");
		assertTrue(apply(cert, "issue").isSuccess());
		assertNull(settings.get(FIRST_CERT_PENDING), "沒有設定過主備");

		enable("backup");
		assertTrue(apply(cert, "issue").isSuccess());
		assertNull(settings.get(FIRST_CERT_PENDING), "備機");

		// 其他欄位都像主機，只有沒啟用
		enable("master");
		settings.set("ha.enabled", "false");
		assertTrue(apply(cert, "issue").isSuccess());
		assertNull(settings.get(FIRST_CERT_PENDING), "沒有啟用");

		settings.set("ha.enabled", "true");
		assertTrue(apply(cert, "issue").isSuccess());
		assertEquals("true", settings.get(FIRST_CERT_PENDING), "啟用中的主機");
	}

	@Test
	void commitCertToPeer_clearsFirstCertPending() {
		enable("master");
		Cert cert = cert("first.example");
		syncToPeer(ALL);
		assertEquals("same", syncService.judge(peer));

		DenyAllow denyAllow = new DenyAllow();
		sql.insertOrUpdate(denyAllow);
		assertTrue(apply(cert, "issue").isSuccess());
		assertEquals("true", settings.get(FIRST_CERT_PENDING));
		assertEquals(List.of("cert", "denyAllow"), syncService.changedSince(peer.getId()));

		changes.clear();
		String syncId = syncToPeer(List.of("cert"));
		assertNull(settings.get(FIRST_CERT_PENDING));
		assertEquals(List.of(new Change(Map.of("ha.sync." + peer.getId() + ".cert", syncId + ":" + syncService.fingerprint("cert")),
				Set.of(FIRST_CERT_PENDING))), changes, "和基準在同一個交易");

		assertEquals("different", syncService.judge(peer), "黑白名單還沒同步");
		sql.deleteById(denyAllow.getId(), DenyAllow.class);
		assertEquals("same", syncService.judge(peer), "只差黑白名單");
	}

	@Test
	void commitOtherCategory_keepsFirstCertPending() {
		enable("master");
		assertTrue(apply(cert("first.example"), "issue").isSuccess());
		assertEquals("true", settings.get(FIRST_CERT_PENDING));

		syncToPeer(ALL.stream().filter(category -> !"cert".equals(category)).toList());
		assertEquals("true", settings.get(FIRST_CERT_PENDING), "沒有同步憑證");
		syncService.commitSource("other-node", "sync-1", syncService.fingerprints(ALL));
		assertEquals("true", settings.get(FIRST_CERT_PENDING), "同步給別的節點");
		syncService.commitSelf("sync-2", ALL);
		assertEquals("true", settings.get(FIRST_CERT_PENDING), "別人同步進來");
	}

	private JsonResult apply(Cert cert, String type) {
		return controller.apply(cert.getId(), type);
	}

	private Cert cert(String domain) {
		Cert cert = new Cert();
		cert.setDomain(domain);
		cert.setType(0);
		cert.setDnsType("cfToken");
		cert.setCfToken("fixture-token");
		sql.insert(cert);
		return cert;
	}

	private void enable(String role) {
		haService.save(new HaConfig(role, "192.0.2.100", peer.getId(), "192.0.2.13", "192.0.2.12", "eth1", 24, 251, AUTH_PASS));
	}

	/** 一次成功的同步：備機記下編號，主機提交基準；回同步編號 */
	private String syncToPeer(List<String> categories) {
		String syncId = UUID.randomUUID().toString();
		categories.forEach(category -> peerIds.put(category, syncId));
		syncService.commitSource(peer.getId(), syncId, syncService.fingerprints(categories));
		return syncId;
	}

	private String syncState() {
		return peerIds.entrySet().stream()
				.map(entry -> "{\"category\":\"" + entry.getKey() + "\",\"syncId\":\"" + entry.getValue() + "\",\"changed\":false}")
				.collect(Collectors.joining(",", "{\"success\":true,\"obj\":{\"categories\":[", "],\"pending\":{}}}"));
	}
}
