package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.List;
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
import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.HaService;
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

	@TempDir
	Path home;

	private final ExecutorService executor = Executors.newCachedThreadPool();
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final SettingService settings = new SettingService();
	private final CreditService credits = new CreditService();
	private final MessageUtils messages = TestMessages.load();
	private final HaService service = new HaService();
	private final HaController controller = new HaController();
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
		controller.haService = service;

		superAdmin.setType(0);
		limitedAdmin.setType(1);
		sql.insertOrUpdate(superAdmin);
		sql.insertOrUpdate(limitedAdmin);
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
