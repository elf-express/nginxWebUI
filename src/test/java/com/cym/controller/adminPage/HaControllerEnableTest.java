package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.FileTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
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

import com.cym.config.HomeConfig;
import com.cym.ext.HaConfig;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.model.Setting;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.HaEnableService;
import com.cym.service.HaPeerService;
import com.cym.service.HaService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.core.util.ReflectUtil;

/** E-958：啟用主備用到的端點。斷言看實際送出的 JSON */
class HaControllerEnableTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String VIP = "192.0.2.100";
	/** eth0 的網段不含 VIP */
	private static final String INTERFACES = "[{\"name\":\"eth0\",\"address\":\"192.0.2.11\",\"prefix\":32},"
			+ "{\"name\":\"eth1\",\"address\":\"192.0.2.12\",\"prefix\":24}]";
	private static final String AUTH_PASS = UUID.randomUUID().toString().substring(0, 8);
	/** 主機請這一台當備機時帶的欄位，信箱另外加 */
	private static final Map<String, String> APPLY = Map.of("role", "backup", "vip", VIP, "peerIp", "192.0.2.13", "selfIp",
			"192.0.2.12", "peerNodeId", "11111111-2222-3333-4444-555555555555", "routerId", "251", "authPass", AUTH_PASS);

	@TempDir
	Path home;

	private final ExecutorService executor = Executors.newCachedThreadPool();
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	/** 寫過或刪過的 key；測試沒有 JdbcTemplate，整批寫入也會逐筆走到 set、remove */
	private final List<String> settingWrites = new ArrayList<>();
	private final SettingService settings = new SettingService() {
		@Override
		public void set(String key, String value) {
			settingWrites.add(key);
			super.set(key, value);
		}

		@Override
		public void remove(String key) {
			settingWrites.add(key);
			super.remove(key);
		}
	};
	private final CreditService credits = new CreditService();
	private final MessageUtils messages = TestMessages.load();
	private final HaService service = new HaService();
	private final HaEnableService enabler = new HaEnableService();
	private final HaController controller = new HaController();
	private final RemoteController remotes = new RemoteController();
	private final Remote node = new Remote();
	private final Admin superAdmin = new Admin();
	private final Admin limitedAdmin = new Admin();

	@BeforeEach
	void setUp() throws IOException {
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		messages.setSettingService(settings);
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home + "/";
		ReflectUtil.setFieldValue(service, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(service, "settingService", settings);
		ReflectUtil.setFieldValue(credits, "sqlHelper", sql);
		AdminService adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(adminService, "creditService", credits);
		ReflectUtil.setFieldValue(controller, "adminService", adminService);
		ReflectUtil.setFieldValue(controller, "m", messages);
		controller.haPeerService = new HaPeerService();
		controller.haService = service;
		controller.haEnableService = enabler;
		controller.settingService = settings;
		ReflectUtil.setFieldValue(enabler, "sqlHelper", sql);
		ReflectUtil.setFieldValue(enabler, "settingService", settings);
		ReflectUtil.setFieldValue(enabler, "haService", service);
		ReflectUtil.setFieldValue(enabler, "m", messages);
		ReflectUtil.setFieldValue(remotes, "sqlHelper", sql);
		ReflectUtil.setFieldValue(remotes, "adminService", adminService);
		ReflectUtil.setFieldValue(remotes, "m", messages);
		remotes.remoteService = new RemoteService();
		remotes.haService = service;

		superAdmin.setType(0);
		limitedAdmin.setType(1);
		sql.insertOrUpdate(superAdmin);
		sql.insertOrUpdate(limitedAdmin);
		node.setProtocol("http");
		node.setIp("192.0.2.13");
		node.setPort(8080);
		sql.insertOrUpdate(node);
		putHost(INTERFACES);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		executor.shutdownNow();
	}

	@Test
	void probe_limitedAdmin_denied() {
		// 真的去探測的話不必等滿 10 秒
		probeWait(200);
		for (Admin admin : new Admin[] { limitedAdmin, null }) {
			ContextHolder.currentSet(as(admin));
			JsonResult<?> denied = controller.probe(VIP);
			assertFalse(denied.isSuccess());
			assertEquals(messages.get("remoteStr.noPermission"), denied.getMsg());
		}
		// 探測完會刪掉請求檔，但目錄會留著
		assertFalse(Files.exists(probeDir()));
	}

	/** 主機呼叫這個端點時只帶 creditKey，沒有 session */
	@Test
	void probe_creditKeySuperAdmin_allowed() throws Exception {
		Future<String> request = answerProbe("{\"inUse\":false}");
		assertEquals(JSON.readTree("{\"inUse\":false}"), probe(withKey(credits.make(superAdmin.getId())), VIP));
		request.get(10, TimeUnit.SECONDS);
	}

	@Test
	void probe_creditKeyLimited_denied() {
		probeWait(200);
		for (String creditKey : List.of(credits.make(limitedAdmin.getId()), "unknown")) {
			ContextHolder.currentSet(withKey(creditKey));
			JsonResult<?> denied = controller.probe(VIP);
			assertFalse(denied.isSuccess());
			assertEquals(messages.get("remoteStr.noPermission"), denied.getMsg());
		}
		assertFalse(Files.exists(probeDir()));
	}

	@Test
	void probe_superAdmin_returnsAnswer() throws Exception {
		for (boolean inUse : new boolean[] { true, false }) {
			Future<String> request = answerProbe("{\"inUse\":" + inUse + "}");
			assertEquals(JSON.readTree("{\"inUse\":" + inUse + "}"), probe(VIP));
			assertEquals(JSON.readTree("{\"ip\":\"" + VIP + "\",\"interface\":\"eth1\"}"),
					JSON.readTree(request.get(10, TimeUnit.SECONDS)), "用同網段的網卡");
		}
	}

	@Test
	void probe_noAnswer_null() throws Exception {
		probeWait(200);
		assertEquals(JSON.readTree("{\"inUse\":null}"), probe(VIP), "是 null，不是少了鍵");
		assertTrue(Files.exists(probeDir()), "有送出請求");
	}

	@Test
	void probe_noInterface_nullWithoutRequest() throws Exception {
		probeWait(200);
		JsonNode unknown = JSON.readTree("{\"inUse\":null}");
		for (String ip : new String[] { "198.51.100.1", "abc", " " + VIP, VIP + "/24", "::1", "", null }) {
			assertEquals(unknown, probe(ip), ip);
		}
		putHost("[]");
		assertEquals(unknown, probe(VIP));
		Files.delete(home.resolve("ha/host.json"));
		assertEquals(unknown, probe(VIP), "沒有 host.json");
		assertFalse(Files.exists(probeDir()));
	}

	@Test
	void enable_limitedAdmin_denied() throws IOException {
		for (FakeContext context : deniedContexts()) {
			ContextHolder.currentSet(context);
			assertDenied(controller.enable(node.getId(), VIP), "remoteStr.noPermission", null);
			assertEquals("", context.outputText());
		}
		assertNothingWritten();
	}

	@Test
	void apply_limitedAdmin_denied() throws IOException {
		for (FakeContext context : deniedContexts()) {
			assertDenied(apply(context, APPLY), "remoteStr.noPermission", null);
			assertEquals("", context.outputText());
		}
		assertNothingWritten();
	}

	/** 主機只帶 creditKey，沒有 session；回應不可以帶出密碼 */
	@Test
	void apply_creditKeySuperAdmin_writes() throws IOException {
		FakeContext context = withKey(credits.make(superAdmin.getId())).param("mail", "ops@example.test").param("mail_ssl", "");
		settings.set("mail_user", "old");
		apply(context, APPLY);
		assertEquals(JSON.readTree("{\"applied\":true}"), JSON.readTree(context.outputText()).path("obj"));
		assertFalse(context.outputText().contains(AUTH_PASS));

		HaConfig config = service.load();
		assertEquals("backup", config.role());
		assertEquals("eth1", settings.get("ha.interface"));
		assertEquals(251, config.routerId());
		assertEquals(AUTH_PASS, config.authPass());
		assertEquals(APPLY.get("peerNodeId"), settings.get("ha.peerNodeId"));
		assertEquals("ops@example.test", settings.get("mail"));
		assertEquals("", settings.get("mail_ssl"));
		assertNull(settings.get("mail_user"), "主機沒有的也從這一台移除");
		assertEquals(service.buildConf(config), Files.readString(conf()));
	}

	@Test
	void apply_invalid_nothingWritten() throws IOException {
		for (String role : new String[] { "master", "BACKUP", "", null }) {
			assertRefused("role", role, "haApply", null);
		}
		for (String id : new String[] { "", "a b", "a.b", "x".repeat(65), null }) {
			assertRefused("peerNodeId", id, "haApply", null);
		}
		for (String vip : new String[] { " " + VIP, VIP + "/24", "abc", "", null }) {
			assertRefused("vip", vip, "haFormat", null);
		}
		for (String id : new String[] { "0", "256", "-1", "+5", "5.0", "9999999999", "x", "", null }) {
			assertRefused("routerId", id, "haApply", null);
		}
		for (String pass : new String[] { "short", "Ha958Xyz9", "Ha958X\n}", "", null }) {
			assertRefused("authPass", pass, "haApply", null);
		}
		for (String ip : new String[] { "standby.example.test", VIP, "", null }) {
			assertRefused("peerIp", ip, "haApply", null);
		}
		String local = messages.get("remoteStr.local");
		// 192.0.2.11 在這一台，但不在 VIP 的網段；沒有給時不可以隨便選一張
		for (String ip : new String[] { "192.0.2.99", "192.0.2.11", "", null }) {
			assertRefused("selfIp", ip, "haInterface", local);
		}

		Files.writeString(home.resolve("ha/host.json"),
				"{\"time\":" + (System.currentTimeMillis() - 60_000) + ",\"interfaces\":" + INTERFACES + "}");
		assertRefused("role", "backup", "haStale", local);
		Files.delete(home.resolve("ha/host.json"));
		assertRefused("role", "backup", "haMissing", local);

		putHost(INTERFACES);
		assertTrue(apply(as(superAdmin), APPLY).isSuccess(), "上面不是因為別的原因才被拒");
	}

	@Test
	void apply_alreadyPaired_refused() throws IOException {
		assertTrue(apply(as(superAdmin), APPLY).isSuccess());
		// 只換最後一個字元，一定和 AUTH_PASS 不同
		String otherPass = AUTH_PASS.substring(0, 7) + (AUTH_PASS.endsWith("0") ? "1" : "0");
		// 只差一項也不是同一個請求
		Map<String, String> other = Map.of("role", "master", "vip", "192.0.2.101", "peerIp", "192.0.2.14", "selfIp", "192.0.2.11",
				"peerNodeId", "99999999-2222-3333-4444-555555555555", "routerId", "250", "authPass", otherPass);
		for (String field : APPLY.keySet()) {
			assertRefused(field, other.get(field), "haExists", null);
			assertRefused(field, null, "haExists", null);
		}
		Files.delete(conf());
		assertRefused("role", "backup", "haExists", null);
		service.clear();

		HaConfig master = config("master", node.getId());
		service.save(master);
		service.writeConf(master);
		assertRefused("role", "backup", "haExists", null);
		Files.delete(conf());
		service.clear();

		// 上一次的釋放還沒確認
		settings.set("ha.releasePending", "r1");
		assertRefused("role", "backup", "haExists", null);
	}

	@Test
	void apply_sameRequestAgain_noWrite() throws IOException {
		assertTrue(apply(as(superAdmin), APPLY).isSuccess());
		FileTime old = FileTime.fromMillis(1_790_000_000_000L);
		Files.setLastModifiedTime(conf(), old);
		String content = Files.readString(conf());
		settingWrites.clear();

		FakeContext context = as(superAdmin);
		apply(context, APPLY);
		assertEquals(JSON.readTree("{\"applied\":true}"), JSON.readTree(context.outputText()).path("obj"));
		assertEquals(List.of(), settingWrites);
		assertEquals(old, Files.getLastModifiedTime(conf()));
		assertEquals(content, Files.readString(conf()));
	}

	@Test
	void apply_writeFails_restored() throws IOException {
		settings.set("mail", "old@example.test");
		settings.set("ha.configSame", "same");
		List<String> before = settingRows();
		// 空的資料夾刪得掉，還原成功：明確說沒有寫
		Files.createDirectories(conf());
		assertDenied(apply(as(superAdmin), APPLY), "remoteStr.haApply", null);
		assertEquals(before, settingRows());
		assertFalse(Files.exists(conf()));

		// 有內容的刪不掉：不可以說沒有寫，主機才會當成無法確認
		Files.createDirectories(conf().resolve("child"));
		IllegalStateException e = assertThrows(IllegalStateException.class, () -> apply(as(superAdmin), APPLY));
		assertNull(e.getCause());
		assertEquals(before, settingRows());
	}

	@Test
	void del_pairedStandby_blocked() {
		service.save(config("master", node.getId()));
		List<String> before = settingRows();
		FakeContext context = as(superAdmin).session("localType", "remote").session("remote", node);
		ContextHolder.currentSet(context);
		assertDenied(remotes.del(node.getId()), "remoteStr.haBlocked", null);
		assertSame(node, sql.findById(node.getId(), Remote.class));
		assertEquals(before, settingRows());
		assertEquals("remote", context.session("localType"));
		assertSame(node, context.session("remote"));

		// 停用後就可以刪
		service.clear();
		assertTrue(remotes.del(node.getId()).isSuccess());
		assertNull(sql.findById(node.getId(), Remote.class));
		assertEquals("local", context.session("localType"));
	}

	/** 有些資料庫比對字串時忽略尾端空白：查得到同一台，就不可以因為 id 寫法不同而放行 */
	@Test
	void del_pairedStandby_idWithTrailingSpace_blocked() {
		List<String> lookups = new ArrayList<>();
		ReflectUtil.setFieldValue(remotes, "sqlHelper", new InMemorySqlHelper() {
			@Override
			public <T> T findById(String id, Class<T> type) {
				lookups.add(id);
				return sql.findById(id.stripTrailing(), type);
			}

			@Override
			public void deleteById(String id, Class<?> type) {
				sql.deleteById(id.stripTrailing(), type);
			}
		});
		service.save(config("master", node.getId()));
		ContextHolder.currentSet(as(superAdmin));
		assertDenied(remotes.del(node.getId() + " "), "remoteStr.haBlocked", null);
		assertSame(node, sql.findById(node.getId(), Remote.class));
		assertEquals(1, lookups.size());
	}

	@Test
	void del_otherNode_ok() {
		Remote other = new Remote();
		sql.insertOrUpdate(other);
		service.save(config("master", node.getId()));
		ContextHolder.currentSet(as(superAdmin));
		assertTrue(remotes.del(other.getId()).isSuccess());
		assertNull(sql.findById(other.getId(), Remote.class));
		assertNotNull(sql.findById(node.getId(), Remote.class));

		// 備機的 ha.peerId 是空字串，不擋任何節點
		service.clear();
		service.save(config("backup", null));
		assertEquals("", settings.get("ha.peerId"));
		assertTrue(remotes.del(node.getId()).isSuccess());
		assertNull(sql.findById(node.getId(), Remote.class));
	}

	private static HaConfig config(String role, String peerId) {
		return new HaConfig(role, VIP, peerId, "192.0.2.13", "192.0.2.12", "eth1", 24, 251, AUTH_PASS);
	}

	private List<FakeContext> deniedContexts() {
		return List.of(as(limitedAdmin), as(null), withKey(credits.make(limitedAdmin.getId())), withKey("unknown"));
	}

	private JsonResult<?> apply(FakeContext context, Map<String, String> form) {
		ContextHolder.currentSet(context);
		return controller.apply(form.get("role"), form.get("vip"), form.get("peerIp"), form.get("selfIp"), form.get("peerNodeId"),
				form.get("routerId"), form.get("authPass"));
	}

	/** 只改這一個欄位，其他都是合格的；設定與檔案都不可以變 */
	private void assertRefused(String field, String value, String key, String arg) throws IOException {
		Map<String, String> form = new HashMap<>(APPLY);
		form.put(field, value);
		List<String> before = settingRows();
		String content = Files.exists(conf()) ? Files.readString(conf()) : null;
		settingWrites.clear();
		assertDenied(apply(as(superAdmin), form), "remoteStr." + key, arg);
		assertEquals(List.of(), settingWrites, field + "=" + value);
		assertEquals(before, settingRows());
		assertEquals(content, Files.exists(conf()) ? Files.readString(conf()) : null);
	}

	private void assertDenied(JsonResult<?> result, String key, String arg) {
		String message = messages.get(key);
		assertNotNull(message, key);
		assertFalse(result.isSuccess());
		assertEquals(arg == null ? message : message.replace("{0}", arg), result.getMsg());
		assertNull(result.getObj());
	}

	private void assertNothingWritten() {
		assertEquals(List.of(), settingWrites);
		assertFalse(Files.exists(conf()));
	}

	/** 整張 setting 表；轉成字串，之後改了資料列也不會跟著變。還原會換順序，所以排序 */
	private List<String> settingRows() {
		return sql.findAll(Setting.class).stream().map(row -> row.getKey() + "=" + row.getValue()).sorted().toList();
	}

	private Path conf() {
		return home.resolve("ha/keepalived.conf");
	}

	/** 以超管呼叫，回實際送出的 obj */
	private JsonNode probe(String ip) throws IOException {
		return probe(as(superAdmin), ip);
	}

	private JsonNode probe(FakeContext context, String ip) throws IOException {
		ContextHolder.currentSet(context);
		controller.probe(ip);
		assertTrue(context.getRendered());
		JsonNode json = JSON.readTree(context.outputText());
		assertTrue(json.path("success").booleanValue());
		return json.path("obj");
	}

	private static FakeContext as(Admin admin) {
		return new FakeContext("/adminPage/remote/ha").method("POST").session("admin", admin);
	}

	private static FakeContext withKey(String creditKey) {
		return new FakeContext("/adminPage/remote/ha").method("POST").param("creditKey", creditKey);
	}

	private void probeWait(long millis) {
		ReflectUtil.setFieldValue(service, "probeWaitMs", millis);
	}

	/** 代替 keepalived 服務：等請求出現就收走，再寫下答案；回傳請求的內容 */
	private Future<String> answerProbe(String answer) {
		return executor.submit(() -> {
			Path request = awaitProbeRequest();
			String content = Files.readString(request);
			Files.delete(request);
			String id = request.getFileName().toString().replace(".req", "");
			Path temp = Files.writeString(probeDir().resolve("." + id + ".res.1"), answer);
			Files.move(temp, probeDir().resolve(id + ".res"), StandardCopyOption.ATOMIC_MOVE);
			return content;
		});
	}

	private Path awaitProbeRequest() throws Exception {
		long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
		while (System.nanoTime() < deadline) {
			if (Files.isDirectory(probeDir())) {
				try (Stream<Path> files = Files.list(probeDir())) {
					List<Path> requests = files.filter(file -> file.getFileName().toString().endsWith(".req")).toList();
					if (!requests.isEmpty()) {
						return requests.get(0);
					}
				}
			}
			Thread.sleep(5);
		}
		return fail("等不到請求");
	}

	private Path probeDir() {
		return home.resolve("ha/probe");
	}

	private void putHost(String interfaces) throws IOException {
		Files.createDirectories(home.resolve("ha"));
		Files.writeString(home.resolve("ha/host.json"),
				"{\"time\":" + System.currentTimeMillis() + ",\"interfaces\":" + interfaces + "}\n");
	}
}
