package com.cym.task;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.controller.adminPage.CertController;
import com.cym.controller.adminPage.HaController;
import com.cym.ext.HaConfig;
import com.cym.model.Admin;
import com.cym.model.Cert;
import com.cym.service.HaEnableService;
import com.cym.service.HaService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.crypto.digest.DigestUtil;

/** E-960：備機不自動續期。每個測試開始時都有一張 61 天前簽發、開了自動續期的憑證，而且沒有啟用主備 */
class ScheduleTaskCertHaTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String VIP = "192.0.2.100";
	private static final String SELF_IP = "192.0.2.12";
	private static final String PEER_IP = "192.0.2.13";
	/** keepalived 只收 8 個英數字，fixturePass 的值不合格，所以取它的雜湊 */
	private static final String AUTH_PASS = DigestUtil.sha256Hex(TestEnv.fixturePass("ha-auth")).substring(0, 8).toUpperCase();
	/** 主機啟用時帶給備機的信箱設定 */
	private static final Map<String, String> MAIL = Map.of("mail", "ops@example.test", "mail_host", "smtp.example.test",
			"mail_port", "465", "mail_from", "nginx@example.test", "mail_user", "Mailer", "mail_pass", TestEnv.fixturePass("mail"),
			"mail_ssl", "true");

	private record Call(String id, String type) {
	}

	@TempDir
	Path home;

	private final List<Call> calls = new ArrayList<>();
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final SettingService settings = new SettingService();
	/** 設定檔一刪掉就回執 VIP 已放掉，代替 keepalived 服務；解除時不必等 */
	private final HaService haService = new HaService() {
		@Override
		public void removeConf() throws IOException {
			super.removeConf();
			answerRelease();
		}
	};
	private final Cert cert = new Cert();
	private final ScheduleTask task = new ScheduleTask();

	@BeforeEach
	void setUp() throws IOException {
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home + "/";
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(haService, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(haService, "settingService", settings);
		task.sqlHelper = sql;
		task.haService = haService;
		task.certController = new CertController() {
			@Override
			public JsonResult apply(String id, String type) {
				calls.add(new Call(id, type));
				return renderSuccess();
			}
		};

		cert.setDomain("www.example.test");
		cert.setType(0);
		cert.setAutoRenew(1);
		cert.setMakeTime(System.currentTimeMillis() - TimeUnit.DAYS.toMillis(61));
		sql.insertOrUpdate(cert);

		Files.createDirectories(haFile("host.json").getParent());
		Files.writeString(haFile("host.json"), "{\"time\":" + System.currentTimeMillis()
				+ ",\"interfaces\":[{\"name\":\"eth1\",\"address\":\"" + SELF_IP + "\",\"prefix\":24}]}\n");
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	@Test
	void certTasks_backup_skips() {
		enable("backup");
		task.certTasks();
		assertEquals(List.of(), calls);
	}

	@Test
	void certTasks_backupThenDisabled_renews() {
		enable("backup");
		haService.clear();
		task.certTasks();
		assertRenewedOnce();
	}

	@Test
	void certTasks_master_renews() {
		enable("master");
		task.certTasks();
		assertRenewedOnce();
	}

	@Test
	void certTasks_notEnabled_renews() {
		assertNull(haService.load());
		task.certTasks();
		assertRenewedOnce();
	}

	@Test
	void certTasks_upgrading_skips() {
		task.upgradeLock.setRunning(true);
		task.certTasks();
		assertEquals(List.of(), calls);

		task.upgradeLock.setRunning(false);
		task.certTasks();
		assertRenewedOnce();
		assertTrue(task.upgradeLock.awaitIdle(Duration.ZERO));
	}

	/** keepalived 服務沒在執行時仍是備機 */
	@Test
	void certTasks_noHostJson_backupStillSkips() throws IOException {
		enable("backup");
		Files.delete(haFile("host.json"));
		task.certTasks();
		assertEquals(List.of(), calls);
	}

	/** 經主機實際會呼叫的端點啟用與解除，不是自己寫設定 */
	@Test
	void viaApplyAndRelease_skipsThenRenews() throws IOException {
		HaController controller = haController();
		assertEquals(Set.copyOf(HaEnableService.MAIL_KEYS), MAIL.keySet());
		for (String key : MAIL.keySet()) {
			assertNull(settings.get(key), key);
		}

		FakeContext apply = asSuperAdmin("apply");
		MAIL.forEach(apply::param);
		ContextHolder.currentSet(apply);
		controller.apply("backup", VIP, PEER_IP, SELF_IP, "11111111-2222-3333-4444-555555555555", "251", AUTH_PASS);
		assertTrue(obj(apply).path("applied").booleanValue(), apply.outputText());
		assertEquals("backup", haService.load().role());
		assertTrue(Files.exists(haFile("keepalived.conf")));
		for (Map.Entry<String, String> entry : MAIL.entrySet()) {
			assertEquals(entry.getValue(), settings.get(entry.getKey()), entry.getKey());
		}
		task.certTasks();
		assertEquals(List.of(), calls);

		FakeContext release = asSuperAdmin("release");
		ContextHolder.currentSet(release);
		controller.release();
		assertTrue(obj(release).path("released").booleanValue(), release.outputText());
		assertNull(haService.load());
		assertFalse(Files.exists(haFile("keepalived.conf")));
		task.certTasks();
		assertRenewedOnce();
	}

	/** 回執沿用請求的 id、vip、time，只加上 VIP 已不在網卡上 */
	private void answerRelease() throws IOException {
		ObjectNode receipt = (ObjectNode) JSON.readTree(Files.readString(haFile("release.req")));
		receipt.put("held", false);
		Files.writeString(haFile("released.json"), receipt.toString());
	}

	private void assertRenewedOnce() {
		assertEquals(List.of(new Call(cert.getId(), "renew")), calls);
	}

	private void enable(String role) {
		haService.save(new HaConfig(role, VIP, "7", PEER_IP, SELF_IP, "eth1", 24, 251, AUTH_PASS));
	}

	private HaController haController() {
		MessageUtils messages = TestMessages.load();
		messages.setSettingService(settings);
		HaEnableService enabler = new HaEnableService();
		ReflectUtil.setFieldValue(enabler, "sqlHelper", sql);
		ReflectUtil.setFieldValue(enabler, "settingService", settings);
		ReflectUtil.setFieldValue(enabler, "haService", haService);
		ReflectUtil.setFieldValue(enabler, "m", messages);
		HaController controller = new HaController();
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "haService", haService);
		ReflectUtil.setFieldValue(controller, "haEnableService", enabler);
		return controller;
	}

	private static FakeContext asSuperAdmin(String action) {
		Admin admin = new Admin();
		admin.setType(0);
		return new FakeContext("/adminPage/remote/ha/" + action).method("POST").session("admin", admin);
	}

	/** 實際送出的 obj；被拒絕時沒有輸出，是空的節點 */
	private static JsonNode obj(FakeContext context) throws IOException {
		return JSON.readTree(context.outputText()).path("obj");
	}

	private Path haFile(String name) {
		return home.resolve("ha").resolve(name);
	}
}
