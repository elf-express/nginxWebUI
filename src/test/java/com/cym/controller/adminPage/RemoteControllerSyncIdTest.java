package com.cym.controller.adminPage;

import static com.cym.utils.MessageArgs.fillArgs;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.lang.reflect.Constructor;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.snack4.ONode;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.ext.AsycPack;
import com.cym.ext.AsycPushResult;
import com.cym.ext.HaApplyResult;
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
import com.cym.service.AsycPackWriteException;
import com.cym.service.CertService;
import com.cym.service.ConfService;
import com.cym.service.HaService;
import com.cym.service.HaSyncService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.SqliteSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.crypto.digest.DigestUtil;
import cn.hutool.http.HtmlUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** E-959：每個同步對象各一個編號，核對相符才記基準。資料庫、ConfService 都用真的，對方節點用 HttpServer 代替 */
class RemoteControllerSyncIdTest {
	private static final List<String> NINE = List.of("basic", "http", "server", "password", "upstream", "stream", "param",
			"cert", "denyAllow");
	private static final Set<String> PLAIN_FIELDS = Set.of("creditKey", "adminName", "json");
	private static final String CREDIT_KEY = "credit-key-1";
	private static final String SYNC_ID = "11111111-2222-3333-4444-555555555555";
	private static final String SOURCE_ID = "99999999-8888-7777-6666-555555555555";
	/** 配對以外的另一個來源 */
	private static final String OTHER_ID = "77777777-6666-5555-4444-333333333333";
	private static final String AUTH_PASS = "Ha959Xyz";
	private static final String PENDING = "ha.applyPending.";
	private static final String APPLY_OK = "{\"ok\":true,\"step\":null,\"unknown\":false,\"reason\":null}";

	/** 記下收到的表單，回應由 reply 決定；預設照收到的編號與類別回 */
	private final class Node {
		final HttpServer server;
		final Remote remote = new Remote();
		final List<Map<String, String>> forms = new CopyOnWriteArrayList<>();
		volatile String pack = "";
		volatile Function<Map<String, String>, String> reply = form -> echo(form.get("syncId"), categories(form));

		Node() throws IOException {
			server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
			server.createContext("/", exchange -> {
				try (exchange) {
					Map<String, String> form = form(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
					String body = switch (exchange.getRequestURI().getPath()) {
						case "/adminPage/remote/version" -> "{\"version\":\"stub\"}";
						case "/adminPage/remote/getAsycPack" -> pack;
						default -> {
							forms.add(form);
							yield reply.apply(form);
						}
					};
					byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
					exchange.sendResponseHeaders(200, bytes.length);
					exchange.getResponseBody().write(bytes);
				}
			});
			server.start();
			nodes.add(this);
			remote.setProtocol("http");
			remote.setIp("127.0.0.1");
			remote.setPort(server.getAddress().getPort());
			remote.setCreditKey(CREDIT_KEY);
			sql.insertOrUpdate(remote);
		}

		String id() {
			return remote.getId();
		}

		Map<String, String> last() {
			return forms.get(forms.size() - 1);
		}
	}

	/** 備機套用的三步：記下順序，預設都成功 */
	private final class Conf extends ConfController {
		@Override
		public JsonResult checkBase() {
			steps.add("check");
			atCheck.run();
			return checkOk ? renderSuccess(messages.get("confStr.verifySuccess"))
					: renderError(messages.get("confStr.verifyFail") + "<br>[emerg] &lt;x&gt;");
		}

		@Override
		public String getReplaceJson() {
			return "{}";
		}

		@Override
		public JsonResult replace(String json, String adminName) {
			steps.add("replace");
			return renderSuccess(messages.get("confStr.replaceSuccess"));
		}

		@Override
		public JsonResult reload(String nginxPath, String nginxExe, String nginxDir) {
			steps.add("reload");
			atReload.run();
			return renderSuccess(messages.get("confStr.reloadSuccess") + "<br>");
		}
	}

	@TempDir
	Path home;

	private final List<Node> nodes = new ArrayList<>();
	private final RemoteController controller = new RemoteController();
	private final Admin admin = new Admin();
	private SqliteSqlHelper sql;
	private HaSyncService sync;
	private Node b;
	private SettingService store;
	private MessageUtils messages;
	private final List<String> steps = Collections.synchronizedList(new ArrayList<>());
	private Runnable atCheck = () -> {
	};
	private Runnable atReload = () -> {
	};
	/** 封包寫入完成後執行，用來模擬憑證檔沒有換掉 */
	private Runnable afterWrite = () -> {
	};
	private boolean checkOk = true;
	/** 憑證目錄打包失敗：CertService 只記 log 並回 null */
	private boolean zipLost;
	private int packs;
	private boolean baselineFails;
	private boolean fingerprintFails;
	/** 算不出本機資料庫現在的指紋 */
	private boolean ownFingerprintFails;
	private boolean nodeIdFails;

	@BeforeEach
	void setUp() throws Exception {
		Files.createDirectories(home.resolve("temp"));
		sql = new SqliteSqlHelper(Setting.class, Remote.class, Basic.class, Http.class, Server.class, Location.class,
				Password.class, Upstream.class, UpstreamServer.class, Stream.class, Template.class, Param.class, Cert.class,
				CertCode.class, DenyAllow.class);

		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home.toString().replace('\\', '/') + "/";
		store = new SettingService() {
			@Override
			public void applyChanges(Map<String, String> set, Set<String> remove) {
				if (baselineFails) {
					throw new IllegalStateException("detail " + set);
				}
				super.applyChanges(set, remove);
			}
		};
		ReflectUtil.setFieldValue(store, "sqlHelper", sql);
		ReflectUtil.setFieldValue(store, "jdbcTemplate", ReflectUtil.getFieldValue(sql, "jdbcTemplate"));
		messages = TestMessages.load();
		messages.setSettingService(store);
		CertService certService = new CertService();
		ReflectUtil.setFieldValue(certService, "homeConfig", homeConfig);
		ConfService confService = new ConfService() {
			@Override
			public AsycPack getAsycPack(String[] asycData) {
				packs++;
				AsycPack pack = super.getAsycPack(asycData);
				if (zipLost) {
					pack.setAcmeZip(null);
					pack.setCertZip(null);
				}
				return pack;
			}

			@Override
			public void setAsycPack(AsycPack pack) {
				super.setAsycPack(pack);
				afterWrite.run();
			}
		};
		ReflectUtil.setFieldValue(confService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(confService, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(confService, "certService", certService);
		RemoteService remoteService = new RemoteService();
		ReflectUtil.setFieldValue(remoteService, "sqlHelper", sql);
		sync = new HaSyncService() {
			@Override
			public Map<String, String> fingerprints(AsycPack pack, List<String> categories) {
				if (fingerprintFails) {
					throw new IllegalStateException("detail " + pack.getBasicList());
				}
				return super.fingerprints(pack, categories);
			}

			@Override
			public String fingerprint(String category) {
				if (ownFingerprintFails) {
					throw new IllegalStateException("detail");
				}
				return super.fingerprint(category);
			}

			@Override
			public synchronized String ensureNodeId() {
				if (nodeIdFails) {
					throw new IllegalArgumentException("detail");
				}
				return super.ensureNodeId();
			}
		};
		ReflectUtil.setFieldValue(sync, "sqlHelper", sql);
		ReflectUtil.setFieldValue(sync, "settingService", store);
		HaService haService = new HaService();
		ReflectUtil.setFieldValue(haService, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(haService, "settingService", store);
		ReflectUtil.setFieldValue(sync, "haService", haService);
		ReflectUtil.setFieldValue(sync, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(sync, "confController", new Conf());
		ReflectUtil.setFieldValue(sync, "m", messages);

		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "settingService", store);
		ReflectUtil.setFieldValue(controller, "confService", confService);
		ReflectUtil.setFieldValue(controller, "remoteService", remoteService);
		ReflectUtil.setFieldValue(controller, "haSyncService", sync);

		admin.setName("admin");
		admin.setType(0);
		request(Map.of());
		seed();
		b = new Node();
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		nodes.forEach(node -> node.server.stop(0));
		sql.close();
	}

	@Test
	void asyc_toB_commitsNine() throws Exception {
		for (String dir : List.of(".acme.sh", "cert")) {
			Files.createDirectories(home.resolve(dir));
			Files.writeString(home.resolve(dir).resolve("a.txt"), dir);
		}

		assertSuccess(asyc("all", b));

		assertEquals(1, packs, "指紋和送出的內容要來自同一次打包");
		Map<String, String> form = b.last();
		assertEquals(Set.of("creditKey", "adminName", "json", "syncId", "syncCategories", "sourceId"), form.keySet());
		assertEquals(CREDIT_KEY, form.get("creditKey"));
		assertEquals("admin", form.get("adminName"));
		assertEquals(NINE, categories(form));
		for (String name : List.of("syncId", "sourceId")) {
			assertEquals(form.get(name), UUID.fromString(form.get(name)).toString(), name);
		}
		assertEquals(sync.nodeId(), form.get("sourceId"));
		JSONObject pack = JSONUtil.parseObj(form.get("json"));
		assertEquals("2", pack.getJSONArray("basicList").getJSONObject(0).getStr("value"));
		assertFalse(pack.getStr("certZip").isEmpty());
		Map<String, String> committed = baselines(form.get("syncId"), NINE);
		assertEquals(committed, settings("ha.sync." + b.id() + "."));
		assertEquals(9, settings("ha.sync.").size(), "只記這個對象，不記本機自己的");

		// 對方已經寫入，記不下基準也要回成功；log 不帶內容
		baselineFails = true;
		try (LogCapture log = LogCapture.attach(RemoteController.class)) {
			assertSuccess(asyc("all", b));
			assertEquals(List.of("Sync baseline of node " + b.id() + " not saved (IllegalStateException)"), log.messages());
		}
		assertEquals(committed, settings("ha.sync." + b.id() + "."));

		// 算不出指紋或拿不到本機的識別時照樣同步，只是不記基準
		baselineFails = false;
		b.reply = plain -> "{\"success\":true}";
		for (boolean fingerprint : List.of(true, false)) {
			fingerprintFails = fingerprint;
			nodeIdFails = !fingerprint;
			try (LogCapture log = LogCapture.attach(RemoteController.class)) {
				assertSuccess(asyc("all", b));
				assertEquals(List.of("Sync baseline not prepared (" + (fingerprint ? "IllegalStateException" : "IllegalArgumentException") + ")"),
						log.messages());
			}
			assertEquals(PLAIN_FIELDS, b.last().keySet());
			assertEquals(pack.getStr("basicList"), JSONUtil.parseObj(b.last().get("json")).getStr("basicList"), "封包照常送出");
			assertEquals(committed, settings("ha.sync." + b.id() + "."));
		}
	}

	@Test
	void asyc_thenToC_keepsBaselinesOfB() throws Exception {
		Node c = new Node();
		assertSuccess(asyc("all", b));
		Map<String, String> ofB = settings("ha.sync." + b.id() + ".");
		assertEquals(9, ofB.size());

		setBasic("4");
		assertSuccess(asyc("all", c));

		assertEquals(ofB, settings("ha.sync." + b.id() + "."));
		assertEquals(baselines(c.last().get("syncId"), NINE), settings("ha.sync." + c.id() + "."));
		assertNotEquals(b.last().get("syncId"), c.last().get("syncId"));
		assertEquals(b.last().get("sourceId"), c.last().get("sourceId"), "本機的識別固定不變");

		// 同一次推給兩台也各有各的編號
		assertSuccess(asyc("basic", b, c));
		assertNotEquals(b.last().get("syncId"), c.last().get("syncId"));
		for (Node node : List.of(b, c)) {
			assertEquals(baselines(node.last().get("syncId"), List.of("basic")).get("basic"),
					settings("ha.sync." + node.id() + ".").get("basic"));
		}
		ofB.remove("basic");
		Map<String, String> others = settings("ha.sync." + b.id() + ".");
		others.remove("basic");
		assertEquals(ofB, others, "沒有同步的類別不動");
	}

	@Test
	void asyc_noEcho_commitsNothing() {
		String good = "\"syncId\":\"%s\",\"categories\":[\"basic\"]";
		for (String obj : List.of("", ",\"obj\":null", ",\"obj\":\"ok\"", ",\"obj\":[]", ",\"obj\":{}",
				",\"obj\":{\"syncId\":5,\"categories\":[\"basic\"]}", ",\"obj\":{\"syncId\":\"%s\",\"categories\":\"basic\"}",
				",\"obj\":{\"syncId\":\"%s\"}", ",\"obj\":{\"syncId\":\"%s\",\"categories\":null}")) {
			b.reply = form -> "{\"success\":true" + obj.replace("%s", form.get("syncId")) + "}";
			assertSuccess(asyc("basic", b));
			assertEquals(Map.of(), settings("ha.sync."), obj);
		}

		// 對方說失敗，回了編號也不算
		b.reply = form -> "{\"success\":false,\"msg\":\"why\",\"obj\":{" + good.replace("%s", form.get("syncId")) + "}}";
		JsonResult<?> failed = asyc("basic", b);
		assertFalse(failed.isSuccess());
		assertTrue(failed.getMsg().contains("(why)"), failed.getMsg());
		assertEquals(Map.of(), settings("ha.sync."));

		// 型別不對的欄位各自當成沒有，不影響成功
		b.reply = form -> "{\"success\":true,\"obj\":{" + good.replace("%s", SYNC_ID)
				+ ",\"apply\":{\"ok\":\"true\",\"unknown\":false},\"filesOk\":\"true\"}}";
		assertEquals(new AsycPushResult(true, null, SYNC_ID, List.of("basic"), null, null), push());
		b.reply = form -> "{\"success\":true,\"obj\":{\"syncId\":[],\"categories\":[1],\"apply\":[],\"filesOk\":true}}";
		assertEquals(new AsycPushResult(true, null, null, null, null, true), push());
		b.reply = form -> "{\"success\":false,\"msg\":\"why\",\"obj\":{\"apply\":{\"ok\":false,\"step\":\"check\",\"unknown\":true,"
				+ "\"reason\":\"because\"}}}";
		AsycPushResult applied = push();
		assertEquals(new AsycPushResult(false, "why", null, null, new HaApplyResult(false, "check", true, "because"), null), applied);
		assertFalse(applied.toString().contains("because"), "原因是對方給的文字，不進 log");
	}

	@Test
	void asyc_echoMismatch_commitsNothing() {
		assertSuccess(asyc("basic", b));
		Map<String, String> before = settings("ha.sync.");
		assertEquals(Set.of(b.id() + ".basic"), before.keySet());

		setBasic("4");
		b.reply = form -> echo(SYNC_ID, categories(form));
		assertSuccess(asyc("basic", b));

		assertNotEquals(SYNC_ID, b.last().get("syncId"));
		assertEquals(before, settings("ha.sync."), "上一次的基準要留著");
	}

	@Test
	void asyc_echoReversedOrder_commits() {
		b.reply = form -> {
			List<String> reversed = categories(form);
			Collections.reverse(reversed);
			return echo(form.get("syncId"), reversed);
		};

		assertSuccess(asyc("all", b));

		assertEquals(baselines(b.last().get("syncId"), NINE), settings("ha.sync." + b.id() + "."));
	}

	@Test
	void asyc_echoMissingCategory_commitsNothing() {
		b.reply = form -> echo(form.get("syncId"), categories(form).subList(0, 8));
		assertSuccess(asyc("all", b));
		assertEquals(Map.of(), settings("ha.sync."));

		// 用重複的一項或不是字串的一項補滿 9 個
		b.reply = form -> {
			List<String> doubled = categories(form);
			doubled.set(8, "basic");
			return echo(form.get("syncId"), doubled);
		};
		assertSuccess(asyc("all", b));
		assertEquals(Map.of(), settings("ha.sync."));
		b.reply = form -> echo(form.get("syncId"), categories(form)).replace("\"denyAllow\"", "null");
		assertSuccess(asyc("all", b));
		assertEquals(Map.of(), settings("ha.sync."));
	}

	@Test
	void asyc_echoExtraCategory_commitsNothing() {
		for (String extra : List.of("http", "nope", "basic")) {
			b.reply = form -> {
				List<String> more = categories(form);
				more.add(extra);
				return echo(form.get("syncId"), more);
			};
			assertSuccess(asyc("basic", b));
			assertEquals(Map.of(), settings("ha.sync."), extra);
		}
		b.reply = form -> echo(form.get("syncId"), categories(form)).replace("[\"basic\"]", "[\"basic\",null]");
		assertSuccess(asyc("basic", b));
		assertEquals(Map.of(), settings("ha.sync."));
	}

	@Test
	void asyc_changedAfterPack_commitsSnapshot() {
		String packed = sync.fingerprint("basic");
		b.reply = form -> {
			setBasic("4");
			return echo(form.get("syncId"), categories(form));
		};

		assertSuccess(asyc("basic", b));

		assertEquals("2", JSONUtil.parseObj(b.last().get("json")).getJSONArray("basicList").getJSONObject(0).getStr("value"));
		assertEquals(Map.of("basic", b.last().get("syncId") + ":" + packed), settings("ha.sync." + b.id() + "."));
		assertNotEquals(packed, sync.fingerprint("basic"), "現在的資料和基準不同，下次判斷仍有差異");
	}

	@Test
	void asyc_remoteSource_commitsNothing() throws Exception {
		Node source = new Node();
		source.pack = "{\"basicList\":[{\"id\":\"1\",\"name\":\"worker_processes\",\"value\":\"8\"}]}";
		b.reply = form -> "{\"success\":true}";

		assertSuccess(controller.asyc(source.id(), new String[] { b.id(), "local" }, new String[] { "basic" }));

		assertEquals(PLAIN_FIELDS, b.last().keySet());
		assertEquals("8", sql.findAll(Basic.class).get(0).getValue());
		assertEquals(Map.of(), settings("ha."), "不建立本機的識別");

		// 以本機為來源但沒有認得的類別，同樣沒有東西可記
		assertSuccess(asyc("nope", b));
		assertEquals(PLAIN_FIELDS, b.last().keySet());
		assertEquals(Map.of(), settings("ha."));
	}

	@Test
	void setAsycPack_syncId_echoes() {
		String json = controller.getAsycPack(new String[] { "all" });
		String sent = sync.fingerprint("password");
		request(Map.of("syncId", SYNC_ID, "syncCategories", "nope," + String.join(",", NINE), "sourceId", SOURCE_ID));

		JsonResult<?> result = controller.setAsycPack(json, "admin");

		assertSuccess(result);
		Map<String, Object> expected = new LinkedHashMap<>();
		expected.put("syncId", SYNC_ID);
		expected.put("categories", NINE);
		expected.put("apply", null);
		// 封包沒有兩個壓縮檔，沒有要比的
		expected.put("filesOk", true);
		assertEquals(expected, result.getObj());
		assertNotEquals(sent, sync.fingerprint("password"), "匯入會改寫密碼檔路徑");
		assertEquals(baselines(SYNC_ID, NINE), settings("ha.sync.self."), "指紋取自寫入後的資料庫");
		assertEquals(9, settings("ha.").size(), "接收端不建立自己的識別，也不記在別的對象名下");

		// 只收到一類時，其他類的基準不動
		String next = "66666666-7777-8888-9999-000000000000";
		request(Map.of("syncId", next, "syncCategories", "basic", "sourceId", SOURCE_ID));
		assertSuccess(controller.setAsycPack("{\"basicList\":[]}", "admin"));
		Map<String, String> self = baselines(SYNC_ID, NINE);
		self.putAll(baselines(next, List.of("basic")));
		assertEquals(self, settings("ha.sync.self."));

		// 說有、封包卻沒有清單的類別沒有寫入，不記也不回；cert 有兩張表，少一張也不算
		request(Map.of("syncId", SOURCE_ID, "syncCategories", "basic,http,cert", "sourceId", SOURCE_ID));
		result = controller.setAsycPack("{\"basicList\":[],\"certList\":[]}", "admin");
		assertSuccess(result);
		assertEquals(List.of("basic"), ((Map<?, ?>) result.getObj()).get("categories"));
		assertNull(((Map<?, ?>) result.getObj()).get("filesOk"));
		self.putAll(baselines(SOURCE_ID, List.of("basic")));
		assertEquals(self, settings("ha.sync.self."));
		request(Map.of("syncId", SYNC_ID, "syncCategories", "http", "sourceId", SOURCE_ID));
		assertPlain(controller.setAsycPack("{\"basicList\":[]}", "admin"), "一類都不剩");
		assertEquals(self, settings("ha.sync.self."));

		// 兩端接起來：假節點用真的接收端處理收到的表單，回應是它實際回的內容（框架預設丟掉 null 的鍵）
		b.reply = form -> {
			request(form);
			try {
				return ONode.serialize(controller.setAsycPack(form.get("json"), form.get("adminName")));
			} finally {
				ContextHolder.currentRemove();
			}
		};
		request(Map.of());
		assertSuccess(asyc("all", b));
		String id = b.last().get("syncId");
		for (String owner : List.of(b.id(), "self")) {
			Map<String, String> recorded = settings("ha.sync." + owner + ".");
			assertEquals(Set.copyOf(NINE), recorded.keySet(), owner);
			recorded.forEach((category, value) -> assertTrue(value.startsWith(id + ":"), owner + " " + category));
		}

		// 配對的備機：兩端共用一個資料庫，收的時候換成備機的角色
		Function<Map<String, String>, String> receiver = b.reply;
		pairAsMaster(b);
		store.set(PENDING + b.id(), "basic=failed");
		b.reply = form -> {
			pairAsBackup();
			store.set("ha.peerNodeId", form.get("sourceId"));
			return receiver.apply(form);
		};
		assertSuccess(asyc("basic", b));
		assertEquals(List.of("check", "replace", "reload"), steps);
		assertEquals(Map.of(), settings(PENDING));
		assertTrue(settings("ha.sync." + b.id() + ".").get("basic").startsWith(b.last().get("syncId") + ":"));
	}

	@Test
	void setAsycPack_withoutSyncId_plainSuccess() {
		Map<String, String> valid = Map.of("syncId", SYNC_ID, "syncCategories", "basic", "sourceId", SOURCE_ID);
		List<Map<String, String>> requests = new ArrayList<>();
		requests.add(Map.of());
		valid.keySet().forEach(name -> requests.add(with(valid, name, null)));
		for (String bad : List.of("", "a b", "a:b", "a.b", "a_b", "a\n", "編號", "a".repeat(65))) {
			requests.add(with(valid, "syncId", bad));
			requests.add(with(valid, "sourceId", bad));
		}
		requests.add(with(valid, "syncCategories", ""));
		requests.add(with(valid, "syncCategories", "nope"));
		int value = 10;
		for (Map<String, String> params : requests) {
			request(params);
			assertPlain(controller.setAsycPack(basicPack(++value), "admin"), params.toString());
			assertEquals(String.valueOf(value), sql.findAll(Basic.class).get(0).getValue(), "照常寫入");
			assertEquals(Map.of(), settings("ha."), params.toString());
		}

		// asyc 自己寫本機時，請求帶的同名參數不是同步欄位
		request(valid);
		assertPlain(controller.asyc("local", new String[] { "local" }, new String[] { "basic" }), "local");
		assertEquals(Map.of(), settings("ha."));

		// 被拒絕的封包不記
		assertFalse(controller.setAsycPack(" ", "admin").isSuccess());
		assertEquals(Map.of(), settings("ha."));

		// 記不下基準時不回編號，來源就不會提交
		baselineFails = true;
		try (LogCapture log = LogCapture.attach(RemoteController.class)) {
			assertPlain(controller.setAsycPack(basicPack(99), "admin"), "baselineFails");
			assertEquals(List.of("Sync baseline from node " + SOURCE_ID + " not saved (IllegalStateException)"), log.messages());
		}
		assertEquals("99", sql.findAll(Basic.class).get(0).getValue());
		assertEquals(Map.of(), settings("ha."));

		// 長度 64 剛好可以
		baselineFails = false;
		String longest = "a".repeat(64);
		request(with(valid, "syncId", longest));
		assertSuccess(controller.setAsycPack(basicPack(100), "admin"));
		assertEquals(baselines(longest, List.of("basic")), settings("ha.sync.self."));
	}

	@Test
	void nodeId_readOnly_createsNothing() {
		Setting other = new Setting();
		other.setKey("lang");
		other.setValue("en_US");
		sql.insertOrUpdate(other);
		String before = JSONUtil.toJsonStr(sql.findAll(Setting.class));

		assertNull(sync.nodeId());
		assertEquals(before, JSONUtil.toJsonStr(sql.findAll(Setting.class)));

		String id = sync.ensureNodeId();
		String created = JSONUtil.toJsonStr(sql.findAll(Setting.class));
		assertEquals(id, UUID.fromString(id).toString());
		assertEquals(Map.of("nodeId", id), settings("ha."));
		assertEquals(id, sync.nodeId());
		assertEquals(id, sync.ensureNodeId());
		assertEquals(created, JSONUtil.toJsonStr(sql.findAll(Setting.class)), "已經有識別就不再寫");
	}

	@Test
	void asyc_missingCertDirs_commitsNine() {
		assertNoCertDirs();

		assertSuccess(asyc("all", b));

		JSONObject pack = JSONUtil.parseObj(b.last().get("json"));
		assertNull(pack.get("acmeZip"));
		assertNull(pack.get("certZip"));
		assertEquals(1, pack.getJSONArray("certList").size());
		assertEquals(baselines(b.last().get("syncId"), NINE), settings("ha.sync." + b.id() + "."));
		assertNoCertDirs();
	}

	@Test
	void haApply_onBackup_appliesAndEchoes() {
		pairAsBackup();
		List<String> written = new ArrayList<>();
		atCheck = () -> written.addAll(sql.findAll(Basic.class).stream().map(Basic::getValue).toList());
		String json = controller.getAsycPack(new String[] { "all" });
		setBasic("old");
		request(haParams(SOURCE_ID, NINE.toArray(String[]::new)));

		JsonResult<?> result = controller.setAsycPack(json, "admin");

		assertSuccess(result);
		assertEquals(List.of("check", "replace", "reload"), steps);
		assertEquals(List.of("2"), written, "先寫入再檢查");
		Map<?, ?> obj = (Map<?, ?>) result.getObj();
		assertEquals(SYNC_ID, obj.get("syncId"));
		assertEquals(NINE, obj.get("categories"));
		assertEquals(receipt(true, null, null), obj.get("apply"));
		assertEquals(true, obj.get("filesOk"));
		assertEquals(baselines(SYNC_ID, NINE), settings("ha.sync.self."));
		assertEquals(Map.of(), settings(PENDING));

		// 套用途中有人改了備機的資料：基準是寫入當下的，之後會判斷成有差異
		for (boolean atFirstStep : List.of(true, false)) {
			String imported = sync.fingerprint("basic");
			Runnable edit = () -> setBasic(atFirstStep ? "5" : "6");
			atCheck = atFirstStep ? edit : () -> {
			};
			atReload = atFirstStep ? () -> {
			} : edit;
			assertEquals(SYNC_ID, receive(haParams(SOURCE_ID, "basic")).get("syncId"));
			assertEquals(SYNC_ID + ":" + imported, settings("ha.sync.self.").get("basic"));
			assertNotEquals(imported, sync.fingerprint("basic"));
		}
		atReload = () -> {
		};

		// 算不出指紋也要套用，結果照回，只是不帶編號
		Map<String, String> before = settings("ha.sync.");
		ownFingerprintFails = true;
		for (boolean ok : List.of(true, false)) {
			checkOk = ok;
			steps.clear();
			obj = receive(haParams(SOURCE_ID, "basic"));
			assertNotNull(obj);
			assertFalse(obj.containsKey("syncId"));
			assertEquals(ok, ((Map<?, ?>) obj.get("apply")).get("ok"));
			assertEquals(ok ? List.of("check", "replace", "reload") : List.of("check"), steps);
			assertEquals(before, settings("ha.sync."));
		}
		assertEquals(Map.of(SOURCE_ID, "basic=failed"), settings(PENDING));
		ownFingerprintFails = false;
		checkOk = true;

		// 套用成功但記不下基準：結果照回，不帶編號，主機就不會提交
		baselineFails = true;
		obj = receive(haParams(SOURCE_ID, "basic", "cert"));
		assertNotNull(obj);
		assertFalse(obj.containsKey("syncId"));
		assertEquals(receipt(true, null, null), obj.get("apply"));
		assertEquals(true, obj.get("filesOk"));
	}

	@Test
	void haApply_checkFails_marksFailed() throws Exception {
		pairAsBackup();
		receive(syncParams(SOURCE_ID, "basic"));
		Map<String, String> before = settings("ha.sync.");
		store.set(PENDING + SOURCE_ID, "basic=resynced,stream=resynced");
		checkOk = false;

		try (LogCapture log = LogCapture.attach(HaSyncService.class); LogCapture controllerLog = LogCapture.attach(RemoteController.class)) {
			Map<?, ?> obj = receive(haParams(SOURCE_ID, "http", "basic"));
			assertEquals(receipt(false, "check", fill("haCheck", messages.get("confStr.verifyFail") + " [emerg] <x>")), obj.get("apply"));
			assertEquals(SYNC_ID, obj.get("syncId"));
			assertEquals(List.of("basic", "http"), obj.get("categories"));
			assertNull(obj.get("filesOk"));
			String logged = log.messages() + " " + controllerLog.messages();
			assertFalse(logged.contains(AUTH_PASS) || logged.contains(token(SYNC_ID)), logged);
		}

		assertEquals(List.of("check"), steps);
		assertEquals(before, settings("ha.sync."), "基準維持上一次的");
		assertEquals(Map.of(SOURCE_ID, "basic=failed,http=failed,stream=resynced"), settings(PENDING));

		// 標不了待套用時，失敗的原因仍要回給主機
		store.set(PENDING + SOURCE_ID, "basic=resynced,stream=failed");
		baselineFails = true;
		Map<?, ?> unsaved = receive(haParams(SOURCE_ID, "basic"));
		assertNotNull(unsaved);
		assertFalse(unsaved.containsKey("syncId"));
		assertEquals(receipt(false, "check", fill("haCheck", messages.get("confStr.verifyFail") + " [emerg] <x>")), unsaved.get("apply"));

		// 寫入中途失敗：錯誤回應不變；驗過是配對的主機才標，標不了也不蓋掉錯誤
		afterWrite = () -> {
			throw new AsycPackWriteException("certZip", new IllegalStateException("detail"));
		};
		assertWriteFails(haParams(SOURCE_ID, "basic"));
		baselineFails = false;
		for (Map<String, String> params : List.of(with(haParams(SOURCE_ID, "basic"), "haToken", "bad"), haParams(OTHER_ID, "basic"),
				syncParams(SOURCE_ID, "basic"), Map.<String, String>of())) {
			assertWriteFails(params);
			assertEquals(Map.of(SOURCE_ID, "basic=resynced,stream=failed"), settings(PENDING), params.toString());
		}
		// 封包只有 basic，沒帶的 http 不標
		assertWriteFails(haParams(SOURCE_ID, "basic", "http"));
		assertEquals(Map.of(SOURCE_ID, "basic=failed,stream=failed"), settings(PENDING));
	}

	private void assertWriteFails(Map<String, String> params) {
		request(params);
		JsonResult<?> result = controller.setAsycPack(basicPack(7), "admin");
		assertFalse(result.isSuccess());
		assertEquals(fillArgs(messages.get("exportStr.packWriteFail"), "certZip"), result.getMsg());
		assertNull(result.getObj());
	}

	/** applyConf 重新載入途中送來的同步要等它做完，後來的失敗標記才不會被它清掉 */
	private void applyConfThenReceiveFailure() throws Exception {
		CountDownLatch reloading = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		CountDownLatch receiving = new CountDownLatch(1);
		CountDownLatch written = new CountDownLatch(1);
		store.set(PENDING + SOURCE_ID, "basic=failed,http=failed");
		steps.clear();
		atReload = () -> {
			reloading.countDown();
			await(release);
			steps.add("reloaded");
		};
		afterWrite = () -> {
			steps.add("write");
			written.countDown();
		};
		HaController haController = new HaController();
		haController.haSyncService = sync;
		ReflectUtil.setFieldValue(haController, "m", messages);
		ExecutorService threads = Executors.newFixedThreadPool(2);
		try {
			Future<JsonResult<?>> applying = threads.submit(() -> {
				request(Map.of());
				return haController.applyConf(SOURCE_ID, "all");
			});
			assertTrue(await(reloading));
			checkOk = false;
			Future<JsonResult<?>> received = threads.submit(() -> {
				request(haParams(SOURCE_ID, "basic"));
				receiving.countDown();
				return controller.setAsycPack(basicPack(8), "admin");
			});
			assertTrue(await(receiving));
			assertFalse(written.await(1, TimeUnit.SECONDS), "applyConf 還沒做完就寫入了");
			release.countDown();
			assertSuccess(applying.get(10, TimeUnit.SECONDS));
			assertSuccess(received.get(10, TimeUnit.SECONDS));
		} finally {
			release.countDown();
			threads.shutdown();
			threads.awaitTermination(10, TimeUnit.SECONDS);
		}
		assertEquals(List.of("check", "replace", "reload", "reloaded", "write", "check"), steps);
		assertEquals("basic=failed", store.get(PENDING + SOURCE_ID), "applyConf 先清完，後來的失敗要留著");
	}

	/** 最多等 10 秒，等不到回 false */
	private static boolean await(CountDownLatch latch) {
		try {
			return latch.await(10, TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			return false;
		}
	}

	@Test
	void haApply_ok_clearsThoseOnly() throws Exception {
		pairAsBackup();
		store.set(PENDING + SOURCE_ID, "basic=failed,http=resynced,server=failed");
		store.set(PENDING + OTHER_ID, "basic=failed");

		receive(haParams(SOURCE_ID, "basic", "http"));
		assertEquals(Map.of(SOURCE_ID, "server=failed", OTHER_ID, "basic=failed"), settings(PENDING));
		assertEquals(Set.of("basic", "http"), settings("ha.sync.self.").keySet());

		// 封包沒有帶的類別不清，套用失敗時也不標
		store.set(PENDING + SOURCE_ID, "http=failed,server=failed");
		assertEquals(List.of("server"), receive(controller.getAsycPack(new String[] { "server" }), haParams(SOURCE_ID, "server", "http", "stream"))
				.get("categories"));
		assertEquals("http=failed", store.get(PENDING + SOURCE_ID));
		checkOk = false;
		receive(controller.getAsycPack(new String[] { "server" }), haParams(SOURCE_ID, "server", "stream"));
		assertEquals("http=failed,server=failed", store.get(PENDING + SOURCE_ID));
		checkOk = true;

		receive(haParams(SOURCE_ID, "server", "http"));
		assertEquals(Map.of(OTHER_ID, "basic=failed"), settings(PENDING), "一類都不剩時連鍵也刪掉");

		applyConfThenReceiveFailure();
	}

	@Test
	void haApply_notBackup_skips() {
		pairAsBackup();
		store.set(PENDING + SOURCE_ID, "basic=failed");
		for (Map<String, String> changed : List.of(Map.of("ha.role", "master"), Map.of("ha.enabled", "false"))) {
			pairAsBackup();
			changed.forEach(store::set);
			Map<?, ?> obj = receive(haParams(SOURCE_ID, "basic"));
			assertNull(obj.get("apply"));
			assertEquals(SYNC_ID, obj.get("syncId"));
			assertEquals(List.of(), steps, changed.toString());
			assertEquals(baselines(SYNC_ID, List.of("basic")), settings("ha.sync.self."), "當成普通同步");
			assertEquals(Map.of(SOURCE_ID, "basic=failed"), settings(PENDING), changed.toString());
		}

		// 沒有要求套用時，配對的備機也不套用
		pairAsBackup();
		for (String value : new String[] { null, "", "false", "1" }) {
			assertNull(receive(with(haParams(SOURCE_ID, "http"), "haApply", value)).get("apply"));
		}
		assertEquals(List.of(), steps);
	}

	@Test
	void haApply_wrongToken_notApplied() throws Exception {
		pairAsBackup();
		store.set(PENDING + SOURCE_ID, "basic=failed,http=resynced");
		Map<String, String> pairing = settings("ha.");
		for (String bad : new String[] { null, "", "null", AUTH_PASS, token(SOURCE_ID), token(SYNC_ID) + "0", DigestUtil.sha256Hex(SYNC_ID + ":") }) {
			assertNull(receive(with(haParams(SOURCE_ID, "basic"), "haToken", bad)).get("apply"), bad);
			assertEquals(baselines(SYNC_ID, List.of("basic")), settings("ha.sync.self."));
			Map<String, String> now = settings("ha.");
			now.remove("sync.self.basic");
			assertEquals(pairing, now, "配對與待套用都不變");
		}

		// 沒有密碼就沒有相符的權杖
		store.set("ha.authPass", "");
		assertNull(sync.haToken(SYNC_ID));
		for (String bad : new String[] { null, "", DigestUtil.sha256Hex(SYNC_ID + ":"), DigestUtil.sha256Hex(SYNC_ID + ":null") }) {
			assertNull(receive(with(haParams(SOURCE_ID, "basic"), "haToken", bad)).get("apply"), bad);
		}
		assertEquals(List.of(), steps);
		assertEquals(Map.of(SOURCE_ID, "basic=failed,http=resynced"), settings(PENDING));

		// 收到的同步欄位就算被寫進 log，也不帶出權杖
		Class<?> type = Arrays.stream(RemoteController.class.getDeclaredClasses()).filter(each -> "SyncRequest".equals(each.getSimpleName()))
				.findFirst().orElseThrow();
		Constructor<?> constructor = type.getDeclaredConstructors()[0];
		constructor.setAccessible(true);
		String printed = constructor.newInstance(SYNC_ID, SOURCE_ID, List.of("basic"), true, token(SYNC_ID)).toString();
		assertTrue(printed.contains(SYNC_ID));
		assertFalse(printed.contains(token(SYNC_ID)));
	}

	@Test
	void haApply_certFileKept_reloadOk_fails() {
		pairAsBackup();
		certFiles("new");
		store.set(PENDING + SOURCE_ID, "cert=resynced");
		afterWrite = () -> certFiles("old");

		Map<?, ?> obj = receive(haParams(SOURCE_ID, "cert", "basic"));

		assertEquals(receipt(false, "files", messages.get("remoteStr.haFiles")), obj.get("apply"));
		assertEquals(false, obj.get("filesOk"));
		assertEquals(List.of(), steps, "三步都會成功，但不可以做");
		assertEquals(Map.of(SOURCE_ID, "basic=failed,cert=failed"), settings(PENDING));
		assertEquals(Map.of(), settings("ha.sync."));
		for (Properties file : List.of(messages.getProperties(), messages.getPropertiesTW(), messages.getPropertiesEN())) {
			assertNotNull(file.getProperty("remoteStr.haFiles"));
		}
		assertEquals("Standby node certificate files do not match the synced package", messages.getPropertiesEN().getProperty("remoteStr.haFiles"));
		assertEquals("備節點憑證檔與同步封包不一致", messages.getPropertiesTW().getProperty("remoteStr.haFiles"));
		assertEquals("备节点证书文件与同步包不一致", messages.getProperties().getProperty("remoteStr.haFiles"));

		// 換好檔案重送才套用
		afterWrite = () -> {
		};
		certFiles("new");
		obj = receive(haParams(SOURCE_ID, "cert", "basic"));
		assertEquals(receipt(true, null, null), obj.get("apply"));
		assertEquals(true, obj.get("filesOk"));
		assertEquals(Map.of(), settings(PENDING));
		assertEquals(baselines(SYNC_ID, List.of("basic", "cert")), settings("ha.sync.self."));
	}

	@Test
	void setAsycPack_fromC_keepsPendingOfA() {
		pairAsBackup();
		store.set(PENDING + SOURCE_ID, "basic=failed");
		store.set(PENDING + OTHER_ID, "basic=failed,http=failed");

		assertNull(receive(syncParams(OTHER_ID, "basic", "stream")).get("apply"));
		assertEquals(Map.of(SOURCE_ID, "basic=failed", OTHER_ID, "basic=resynced,http=failed"), settings(PENDING));
		assertEquals(Set.of("basic", "stream"), settings("ha.sync.self.").keySet());

		// 原來的來源普通同步進來，只標成已重新同步
		receive(syncParams(SOURCE_ID, "basic", "http"));
		assertEquals(Map.of(SOURCE_ID, "basic=resynced", OTHER_ID, "basic=resynced,http=failed"), settings(PENDING));
		assertEquals(List.of(), steps);
	}

	@Test
	void asyc_ordinary_filesNotOk_certStaysFailed() throws Exception {
		String pending = "basic=failed,cert=failed";
		for (String filesOk : List.of("false", "null", "\"true\"")) {
			store.set(PENDING + b.id(), pending);
			b.reply = form -> echo(form.get("syncId"), categories(form), "null", filesOk);
			assertSuccess(controller.asyc("local", new String[] { b.id() }, new String[] { "basic", "cert" }));
			assertEquals(baselines(b.last().get("syncId"), List.of("basic")), settings("ha.sync." + b.id() + "."), filesOk);
			assertEquals(Map.of(b.id(), "basic=resynced,cert=failed"), settings(PENDING), filesOk);
		}

		// 來源有憑證目錄卻打包失敗：對方沒有東西可比，回相符也不算
		zipLost = true;
		b.reply = form -> echo(form.get("syncId"), categories(form));
		for (String dir : List.of("cert", ".acme.sh")) {
			Files.createDirectories(home.resolve(dir));
			store.set(PENDING + b.id(), pending);
			assertSuccess(controller.asyc("local", new String[] { b.id() }, new String[] { "basic", "cert" }));
			assertEquals(baselines(b.last().get("syncId"), List.of("basic")), settings("ha.sync." + b.id() + "."), dir);
			assertEquals(Map.of(b.id(), "basic=resynced,cert=failed"), settings(PENDING), dir);
			Files.delete(home.resolve(dir));
		}
		zipLost = false;
		store.remove(PENDING + b.id());

		// 接收端也一樣
		certFiles("new");
		store.set(PENDING + SOURCE_ID, pending);
		afterWrite = () -> certFiles("old");
		// 上次的 cert 基準也不能留：資料列沒變的話，之後會誤判成一致
		store.set("ha.sync.self.cert", "old:" + sync.fingerprint("cert"));
		Map<?, ?> obj = receive(syncParams(SOURCE_ID, "basic", "cert"));
		assertEquals(false, obj.get("filesOk"));
		assertNull(obj.get("apply"));
		assertEquals(List.of("basic", "cert"), obj.get("categories"));
		assertEquals(baselines(SYNC_ID, List.of("basic")), settings("ha.sync.self."));
		assertEquals(Map.of(SOURCE_ID, "basic=resynced,cert=failed"), settings(PENDING));
	}

	@Test
	void asyc_nonCertSync_commitsWithoutFilesOk() {
		b.reply = form -> echo(form.get("syncId"), categories(form), "null", "null");
		assertSuccess(asyc("basic", b));
		assertEquals(baselines(b.last().get("syncId"), List.of("basic")), settings("ha.sync." + b.id() + "."));

		pairAsMaster(b);
		b.reply = form -> echo(form.get("syncId"), categories(form), APPLY_OK, "null");
		assertSuccess(asyc("http", b));
		assertEquals(Set.of("basic", "http"), settings("ha.sync." + b.id() + ".").keySet());
		assertEquals(Map.of(), settings(PENDING));

		// 接收端沒有收到 cert 就不核對
		assertNull(receive(syncParams(SOURCE_ID, "basic")).get("filesOk"));
		assertEquals(Set.of("basic"), settings("ha.sync.self.").keySet());
	}

	@Test
	void haApply_otherSourceId_ordinaryKeepsPendingOfA() {
		pairAsBackup();
		store.set(PENDING + SOURCE_ID, "basic=failed");
		store.set(PENDING + OTHER_ID, "basic=failed");
		Map<String, String> before = settings("ha.");

		// 權杖正確，但來源不是登記的主機
		assertNull(receive(haParams(OTHER_ID, "basic")).get("apply"));

		assertEquals(List.of(), steps);
		assertEquals(baselines(SYNC_ID, List.of("basic")), settings("ha.sync.self."));
		before.put("sync.self.basic", settings("ha.sync.self.").get("basic"));
		before.put("applyPending." + OTHER_ID, "basic=resynced");
		assertEquals(before, settings("ha."));

		// 沒有登記過主機時，任何來源都不算
		store.remove("ha.peerNodeId");
		assertNull(receive(haParams(SOURCE_ID, "basic")).get("apply"));
		assertEquals(List.of(), steps);
	}

	@Test
	void asyc_haApplyOkButNoFilesOk_certFailedNoCommit() throws Exception {
		pairAsMaster(b);
		for (String filesOk : List.of("null", "false", "\"true\"", "missing")) {
			sql.findAll(Setting.class).stream().map(Setting::getKey).filter(key -> key.startsWith("ha.sync.")).forEach(store::remove);
			store.set(PENDING + b.id(), "basic=failed,http=failed,cert=resynced");
			b.reply = form -> echo(form.get("syncId"), categories(form), APPLY_OK, filesOk).replace(",\"filesOk\":missing", "");

			JsonResult<?> result = controller.asyc("local", new String[] { b.id() }, new String[] { "basic", "cert" });

			assertNodeFailed(result, b, fill("haSyncReason", messages.get("remoteStr.haFiles")));
			assertEquals(baselines(b.last().get("syncId"), List.of("basic")), settings("ha.sync." + b.id() + "."), filesOk);
			assertEquals(Map.of(b.id(), "http=failed,cert=failed"), settings(PENDING), filesOk);
		}

		// 來源的憑證目錄打包失敗：備機回相符也一樣
		zipLost = true;
		Files.createDirectories(home.resolve("cert"));
		store.set(PENDING + b.id(), "basic=failed,cert=resynced");
		b.reply = RemoteControllerSyncIdTest::applied;
		assertNodeFailed(controller.asyc("local", new String[] { b.id() }, new String[] { "basic", "cert" }), b,
				fill("haSyncReason", messages.get("remoteStr.haFiles")));
		assertEquals(baselines(b.last().get("syncId"), List.of("basic")), settings("ha.sync." + b.id() + "."));
		assertEquals(Map.of(b.id(), "cert=failed"), settings(PENDING));
	}

	@Test
	void asyc_toPairedBackup_sendsHaApplyAndToken() {
		pairAsMaster(b);
		b.reply = RemoteControllerSyncIdTest::applied;
		try (LogCapture log = LogCapture.attach(RemoteController.class)) {
			assertSuccess(asyc("basic", b));
			assertEquals(List.of(), log.messages());
		}
		Map<String, String> form = b.last();
		assertEquals(Set.of("creditKey", "adminName", "json", "syncId", "syncCategories", "sourceId", "haApply", "haToken"), form.keySet());
		assertEquals("true", form.get("haApply"));
		assertEquals(token(form.get("syncId")), form.get("haToken"));
		assertFalse(form.toString().contains(AUTH_PASS));

		// 任何一項不符都是普通同步
		for (Map<String, String> changed : List.of(Map.of("ha.role", "backup"), Map.of("ha.enabled", "false"), Map.of("ha.authPass", ""),
				Map.of("ha.peerId", "another"), Map.of("ha.peerId", ""))) {
			pairAsMaster(b);
			changed.forEach(store::set);
			b.reply = plain -> echo(plain.get("syncId"), categories(plain));
			assertSuccess(asyc("basic", b));
			assertFalse(b.last().containsKey("haApply") || b.last().containsKey("haToken"), changed.toString());
		}
	}

	@Test
	void asyc_backupFails_marksFailed() {
		assertSuccess(asyc("basic", b));
		Map<String, String> before = settings("ha.sync.");
		pairAsMaster(b);
		store.set(PENDING + b.id(), "basic=resynced");
		b.reply = form -> echo(form.get("syncId"), categories(form),
				"{\"ok\":false,\"step\":\"check\",\"unknown\":false,\"reason\":\"check <x> failed\"}", "null");

		JsonResult<?> result = controller.asyc("local", new String[] { b.id() }, new String[] { "basic", "http" });

		assertNodeFailed(result, b, fill("haSyncReason", "check <x> failed"));
		assertFalse(result.getMsg().contains("<x>"));
		assertEquals(b.id(), ((List<Map<?, ?>>) ((Map<?, ?>) result.getObj()).get("failed")).get(0).get("id"));
		assertEquals(before, settings("ha.sync."));
		assertEquals(Map.of(b.id(), "basic=failed,http=failed"), settings(PENDING));

		// 沒有原因時寫尚未確認，不留空括號
		for (String reason : List.of("null", "\"\"", "\" \"")) {
			b.reply = form -> echo(form.get("syncId"), categories(form), "{\"ok\":false,\"unknown\":true,\"reason\":" + reason + "}", "null");
			assertNodeFailed(asyc("basic", b), b, unconfirmed());
		}
	}

	@Test
	void asyc_otherCategoryOk_keepsOriginal() {
		pairAsMaster(b);
		store.set(PENDING + b.id(), "basic=failed");
		b.reply = RemoteControllerSyncIdTest::applied;

		assertSuccess(asyc("http", b));

		assertEquals(Map.of(b.id(), "basic=failed"), settings(PENDING));
		assertEquals(Set.of("http"), settings("ha.sync." + b.id() + ".").keySet());
	}

	@Test
	void asyc_backupOk_clearsThoseOnly() {
		pairAsMaster(b);
		store.set(PENDING + b.id(), "basic=failed,http=resynced,cert=failed");
		store.set(PENDING + SOURCE_ID, "basic=failed");
		b.reply = RemoteControllerSyncIdTest::applied;

		assertSuccess(controller.asyc("local", new String[] { b.id() }, new String[] { "basic", "http" }));
		assertEquals(Map.of(b.id(), "cert=failed", SOURCE_ID, "basic=failed"), settings(PENDING));
		assertEquals(baselines(b.last().get("syncId"), List.of("basic", "http")), settings("ha.sync." + b.id() + "."));

		assertSuccess(asyc("all", b));
		assertEquals(Map.of(SOURCE_ID, "basic=failed"), settings(PENDING));
		assertEquals(baselines(b.last().get("syncId"), NINE), settings("ha.sync." + b.id() + "."));
	}

	@Test
	void asyc_ordinarySync_marksResynced() {
		store.set(PENDING + b.id(), "basic=failed,stream=failed");
		assertSuccess(controller.asyc("local", new String[] { b.id() }, new String[] { "basic", "http" }));
		assertEquals(Map.of(b.id(), "basic=resynced,stream=failed"), settings(PENDING));
		assertEquals(Set.of("basic", "http"), settings("ha.sync." + b.id() + ".").keySet());

		// 核對不符就不標
		b.reply = form -> echo(SYNC_ID, categories(form));
		assertSuccess(asyc("stream", b));
		assertEquals(Map.of(b.id(), "basic=resynced,stream=failed"), settings(PENDING));
	}

	@Test
	void asyc_toOtherNode_keepsPendingOfB() throws Exception {
		Node c = new Node();
		pairAsMaster(b);
		store.set(PENDING + b.id(), "basic=failed");
		store.set(PENDING + c.id(), "basic=failed");

		assertSuccess(asyc("basic", c));

		assertFalse(c.last().containsKey("haApply"));
		assertEquals(Map.of(b.id(), "basic=failed", c.id(), "basic=resynced"), settings(PENDING));
		assertEquals(List.of(), b.forms);
	}

	@Test
	void asyc_oldReceiverNoEcho_keepsPending() {
		store.set(PENDING + b.id(), "basic=failed");
		b.reply = form -> "{\"success\":true}";
		assertSuccess(asyc("basic", b));
		assertEquals(Map.of(b.id(), "basic=failed"), settings(PENDING));
		assertEquals(Map.of(), settings("ha.sync."));
	}

	@Test
	void asyc_haApplyReplyLost_marksFailedNoCommit() {
		assertSuccess(asyc("basic", b));
		Map<String, String> before = settings("ha.sync.");
		pairAsMaster(b);
		Map<String, String> replies = Map.of("", "", "{\"success\":false}", "", "{\"success\":false,\"msg\":\"why\"}", "why");
		replies.forEach((body, reason) -> {
			store.remove(PENDING + b.id());
			b.reply = form -> body;
			assertNodeFailed(asyc("basic", b), b, reason);
			assertEquals(Map.of(b.id(), "basic=failed"), settings(PENDING), body);
			assertEquals(before, settings("ha.sync."), body);
		});

		// 備機其實已經套用，仍要重送並確認才清
		b.reply = RemoteControllerSyncIdTest::applied;
		assertSuccess(asyc("basic", b));
		assertEquals(Map.of(), settings(PENDING));
		assertEquals(baselines(b.last().get("syncId"), List.of("basic")), settings("ha.sync." + b.id() + "."));
	}

	@Test
	void asyc_haApplyButApplyNull_marksFailedNoCommit() {
		pairAsMaster(b);
		List<Function<Map<String, String>, String>> replies = List.of(form -> "{\"success\":true}",
				form -> echo(form.get("syncId"), categories(form)),
				form -> echo(form.get("syncId"), categories(form), "{\"ok\":\"true\",\"unknown\":false}", "null"),
				form -> echo(SYNC_ID, categories(form), APPLY_OK, "null"),
				form -> echo(form.get("syncId"), List.of("basic", "http"), APPLY_OK, "null"),
				// 套用成功，但備機記不下基準
				form -> "{\"success\":true,\"obj\":{\"categories\":[\"basic\"],\"apply\":" + APPLY_OK + "}}");
		for (int i = 0; i < replies.size(); i++) {
			store.remove(PENDING + b.id());
			b.reply = replies.get(i);
			assertNodeFailed(asyc("basic", b), b, unconfirmed());
			assertEquals(Map.of(b.id(), "basic=failed"), settings(PENDING), "回應 " + i);
			assertEquals(Map.of(), settings("ha.sync."), "回應 " + i);
		}

		// 算不出指紋時退回普通推送，備機不會套用，不可顯示成功
		store.remove(PENDING + b.id());
		fingerprintFails = true;
		b.reply = form -> "{\"success\":true}";
		assertNodeFailed(asyc("basic", b), b, unconfirmed());
		assertEquals(PLAIN_FIELDS, b.last().keySet());
		assertEquals(Map.of(b.id(), "basic=failed"), settings(PENDING));
		assertEquals(Map.of(), settings("ha.sync."));

		// 備機套用成功，但主機自己記不下基準：待套用還在，不可顯示成功
		fingerprintFails = false;
		baselineFails = true;
		b.reply = RemoteControllerSyncIdTest::applied;
		assertNodeFailed(asyc("basic", b), b, unconfirmed());
		assertEquals(Map.of(b.id(), "basic=failed"), settings(PENDING));
		assertEquals(Map.of(), settings("ha.sync."));
	}

	private void assertNoCertDirs() {
		assertFalse(Files.exists(home.resolve(".acme.sh")));
		assertFalse(Files.exists(home.resolve("cert")));
	}

	private JsonResult<?> asyc(String category, Node... targets) {
		return controller.asyc("local", Arrays.stream(targets).map(Node::id).toArray(String[]::new), new String[] { category });
	}

	private AsycPushResult push() {
		return controller.pushAsycPackResult(b.remote, "{}", "admin", Map.of());
	}

	private static void assertSuccess(JsonResult<?> result) {
		assertTrue(result.isSuccess(), result.getMsg());
	}

	private static void assertPlain(JsonResult<?> result, String message) {
		assertTrue(result.isSuccess(), message);
		assertNull(result.getObj(), message);
	}

	private void request(Map<String, String> params) {
		FakeContext context = new FakeContext("/adminPage/remote").session("admin", admin);
		params.forEach(context::param);
		ContextHolder.currentSet(context);
	}

	private static Map<String, String> with(Map<String, String> params, String name, String value) {
		Map<String, String> changed = new HashMap<>(params);
		if (value == null) {
			changed.remove(name);
		} else {
			changed.put(name, value);
		}
		return changed;
	}

	private static String basicPack(int value) {
		return "{\"basicList\":[{\"id\":\"1\",\"name\":\"worker_processes\",\"value\":\"" + value + "\"}]}";
	}

	private static Map<String, String> form(String body) {
		Map<String, String> form = new HashMap<>();
		for (String pair : body.split("&")) {
			String[] parts = pair.split("=", 2);
			if (parts.length == 2) {
				form.put(URLDecoder.decode(parts[0], StandardCharsets.UTF_8), URLDecoder.decode(parts[1], StandardCharsets.UTF_8));
			}
		}
		return form;
	}

	private static List<String> categories(Map<String, String> form) {
		return new ArrayList<>(List.of(form.get("syncCategories").split(",")));
	}

	/** 沒有套用的回執；有 cert 時實檔相符 */
	private static String echo(String syncId, List<String> categories) {
		return echo(syncId, categories, "null", categories.contains("cert") ? "true" : "null");
	}

	private static String echo(String syncId, List<String> categories, String apply, String filesOk) {
		return "{\"success\":true,\"status\":\"200\",\"obj\":{\"syncId\":\"" + syncId + "\",\"categories\":[\""
				+ String.join("\",\"", categories) + "\"],\"apply\":" + apply + ",\"filesOk\":" + filesOk + "}}";
	}

	/** 備機套用成功的回執 */
	private static String applied(Map<String, String> form) {
		List<String> categories = categories(form);
		return echo(form.get("syncId"), categories, APPLY_OK, categories.contains("cert") ? "true" : "null");
	}

	/** 這一台設成配對的主機，備機是 peer */
	private void pairAsMaster(Node peer) {
		store.set("ha.enabled", "true");
		store.set("ha.role", "master");
		store.set("ha.peerId", peer.id());
		store.set("ha.authPass", AUTH_PASS);
	}

	/** 這一台設成配對的備機，主機是 SOURCE_ID */
	private void pairAsBackup() {
		store.set("ha.enabled", "true");
		store.set("ha.role", "backup");
		store.set("ha.peerId", "");
		store.set("ha.peerNodeId", SOURCE_ID);
		store.set("ha.authPass", AUTH_PASS);
	}

	private static String token(String syncId) {
		return DigestUtil.sha256Hex(syncId + ":" + AUTH_PASS);
	}

	private static Map<String, String> syncParams(String sourceId, String... categories) {
		return Map.of("syncId", SYNC_ID, "syncCategories", String.join(",", categories), "sourceId", sourceId);
	}

	private static Map<String, String> haParams(String sourceId, String... categories) {
		return with(with(syncParams(sourceId, categories), "haApply", "true"), "haToken", token(SYNC_ID));
	}

	/** 收下帶 params 的封包；資料寫入一定成功，回 obj */
	private Map<?, ?> receive(Map<String, String> params) {
		return receive(controller.getAsycPack(params.get("syncCategories").split(",")), params);
	}

	private Map<?, ?> receive(String json, Map<String, String> params) {
		request(params);
		JsonResult<?> result = controller.setAsycPack(json, "admin");
		assertSuccess(result);
		assertFalse(String.valueOf(result.getObj()).contains(AUTH_PASS));
		return (Map<?, ?>) result.getObj();
	}

	private static Map<String, Object> receipt(boolean ok, String step, String reason) {
		Map<String, Object> apply = new HashMap<>();
		apply.put("ok", ok);
		apply.put("step", step);
		apply.put("unknown", false);
		apply.put("reason", reason);
		return apply;
	}

	private String fill(String key, String detail) {
		return fillArgs(messages.get("remoteStr." + key), detail);
	}

	/** 備機沒有給原因時顯示的內容 */
	private String unconfirmed() {
		return fill("haSyncReason", messages.get("remoteStr.haUnknown"));
	}

	/** 這一台失敗，而且只有這個原因；原因是空的時候只列位址 */
	private void assertNodeFailed(JsonResult<?> result, Node node, String reason) {
		assertFalse(result.isSuccess());
		String address = "127.0.0.1:" + node.remote.getPort();
		String shown = reason.isEmpty() ? address : address + " (" + reason + ")";
		assertEquals(fill("asycPartialFail", HtmlUtil.escape(shown)), result.getMsg());
	}

	private void certFiles(String content) {
		try {
			Files.createDirectories(home.resolve("cert"));
			Files.writeString(home.resolve("cert/a.pem"), content);
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}

	/** 資料庫現在的內容對應的基準：類別 → 編號:指紋 */
	private Map<String, String> baselines(String syncId, List<String> categories) {
		Map<String, String> values = new TreeMap<>();
		categories.forEach(category -> values.put(category, syncId + ":" + sync.fingerprint(category)));
		return values;
	}

	/** 這個開頭的設定，鍵去掉開頭 */
	private Map<String, String> settings(String prefix) {
		Map<String, String> values = new TreeMap<>();
		for (Setting setting : sql.findAll(Setting.class)) {
			if (setting.getKey().startsWith(prefix)) {
				assertNull(values.put(setting.getKey().substring(prefix.length()), setting.getValue()), "同一個鍵只能有一列");
			}
		}
		return values;
	}

	private void setBasic(String value) {
		Basic basic = sql.findAll(Basic.class).get(0);
		basic.setValue(value);
		sql.updateById(basic);
	}

	/** 9 類各有資料，而且匯入時檢查得過 */
	private void seed() {
		sql.insertOrUpdate(new Basic("worker_processes", "2", 1L));
		sql.insertOrUpdate(new Http("gzip", "on", 1L));
		Server server = new Server();
		server.setServerName("a.test");
		server.setListen("80");
		sql.insertOrUpdate(server);
		Location location = new Location();
		location.setServerId(server.getId());
		location.setPath("/");
		location.setValue("http://10.0.0.1:80");
		sql.insertOrUpdate(location);
		Password password = new Password();
		password.setName("u1");
		password.setPath(home.resolve("elsewhere/u1").toString());
		sql.insertOrUpdate(password);
		Upstream upstream = new Upstream();
		upstream.setName("api");
		sql.insertOrUpdate(upstream);
		UpstreamServer upstreamServer = new UpstreamServer();
		upstreamServer.setUpstreamId(upstream.getId());
		upstreamServer.setServer("10.0.0.1");
		upstreamServer.setPort(80);
		sql.insertOrUpdate(upstreamServer);
		Stream stream = new Stream();
		stream.setName("tcp_nodelay");
		stream.setValue("on");
		sql.insertOrUpdate(stream);
		Template template = new Template();
		template.setName("t1");
		sql.insertOrUpdate(template);
		Param param = new Param();
		param.setTemplateId(template.getId());
		param.setName("client_max_body_size");
		param.setValue("1m");
		sql.insertOrUpdate(param);
		Cert cert = new Cert();
		cert.setDomain("a.test");
		sql.insertOrUpdate(cert);
		CertCode code = new CertCode();
		code.setCertId(cert.getId());
		code.setDomain("a.test");
		sql.insertOrUpdate(code);
		DenyAllow denyAllow = new DenyAllow();
		denyAllow.setName("d1");
		denyAllow.setIp("192.0.2.1");
		sql.insertOrUpdate(denyAllow);
	}
}
