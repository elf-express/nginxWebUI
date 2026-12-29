package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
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
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Function;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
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
import com.cym.service.CertService;
import com.cym.service.ConfService;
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

	@TempDir
	Path home;

	private final List<Node> nodes = new ArrayList<>();
	private final RemoteController controller = new RemoteController();
	private final Admin admin = new Admin();
	private SqliteSqlHelper sql;
	private HaSyncService sync;
	private Node b;
	private int packs;
	private boolean baselineFails;

	@BeforeEach
	void setUp() throws Exception {
		Files.createDirectories(home.resolve("temp"));
		sql = new SqliteSqlHelper(Setting.class, Remote.class, Basic.class, Http.class, Server.class, Location.class,
				Password.class, Upstream.class, UpstreamServer.class, Stream.class, Template.class, Param.class, Cert.class,
				CertCode.class, DenyAllow.class);

		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home.toString().replace('\\', '/') + "/";
		SettingService settings = new SettingService() {
			@Override
			public void applyChanges(Map<String, String> set, Set<String> remove) {
				if (baselineFails) {
					throw new IllegalStateException("detail " + set);
				}
				super.applyChanges(set, remove);
			}
		};
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(settings, "jdbcTemplate", ReflectUtil.getFieldValue(sql, "jdbcTemplate"));
		MessageUtils messages = TestMessages.load();
		messages.setSettingService(settings);
		CertService certService = new CertService();
		ReflectUtil.setFieldValue(certService, "homeConfig", homeConfig);
		ConfService confService = new ConfService() {
			@Override
			public AsycPack getAsycPack(String[] asycData) {
				packs++;
				return super.getAsycPack(asycData);
			}
		};
		ReflectUtil.setFieldValue(confService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(confService, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(confService, "certService", certService);
		RemoteService remoteService = new RemoteService();
		ReflectUtil.setFieldValue(remoteService, "sqlHelper", sql);
		sync = new HaSyncService();
		ReflectUtil.setFieldValue(sync, "sqlHelper", sql);
		ReflectUtil.setFieldValue(sync, "settingService", settings);

		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "settingService", settings);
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
		expected.put("filesOk", null);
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

	private static String echo(String syncId, List<String> categories) {
		return "{\"success\":true,\"status\":\"200\",\"obj\":{\"syncId\":\"" + syncId + "\",\"categories\":[\""
				+ String.join("\",\"", categories) + "\"],\"apply\":null,\"filesOk\":null}}";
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
