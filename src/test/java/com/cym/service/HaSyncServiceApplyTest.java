package com.cym.service;

import static com.cym.utils.MessageArgs.fillArgs;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.controller.adminPage.ConfController;
import com.cym.controller.adminPage.HaController;
import com.cym.ext.AsycPack;
import com.cym.ext.ConfExt;
import com.cym.ext.HaApplyResult;
import com.cym.model.Admin;
import com.cym.model.Credit;
import com.cym.model.Setting;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.SqliteSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.ReflectUtil;

/** E-959：備機套用三步的判定、憑證實檔核對與 applyConf。ConfController 用真的，只代替 nginx 指令與寫檔 */
class HaSyncServiceApplyTest {
	private static final String CHECK_OK = "nginx: the configuration file nginx.conf syntax is ok\nnginx: configuration file nginx.conf test is successful\n";
	private static final String A = "99999999-8888-7777-6666-555555555555";
	private static final String B = "11111111-2222-3333-4444-555555555555";
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final HaApplyResult OK = new HaApplyResult(true, null, false, null);

	/** 記下呼叫順序；canned 有的那一步改回指定的結果 */
	private final class Conf extends ConfController {
		@Override
		public JsonResult checkBase() {
			calls.add("check");
			return canned.containsKey("check") ? canned.get("check").get() : super.checkBase();
		}

		@Override
		public JsonResult replace(String json, String adminName) {
			calls.add("replace");
			return canned.containsKey("replace") ? canned.get("replace").get() : super.replace(json, adminName);
		}

		@Override
		public JsonResult reload(String nginxPath, String nginxExe, String nginxDir) {
			calls.add("reload");
			return canned.containsKey("reload") ? canned.get("reload").get() : super.reload(nginxPath, nginxExe, nginxDir);
		}
	}

	@TempDir
	Path home;

	private final List<String> calls = new ArrayList<>();
	private final Map<String, Supplier<JsonResult<?>>> canned = new HashMap<>();
	private final SettingService settings = new SettingService();
	private final MessageUtils messages = TestMessages.load();
	private final HaSyncService service = new HaSyncService();
	private final CertService certs = new CertService();
	private final CreditService credits = new CreditService();
	private final HaController controller = new HaController();
	private Function<String, String> checkOutput = cmd -> CHECK_OK;
	private Function<String, String> reloadOutput = cmd -> "";
	private RuntimeException replaceFailure;
	private String replaced;
	private SqliteSqlHelper sql;
	private FakeContext context;

	@BeforeEach
	void setUp() throws Exception {
		Files.createDirectories(home.resolve("temp"));
		String root = home.toString().replace('\\', '/') + "/";
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = root;
		certs.homeConfig = homeConfig;

		sql = new SqliteSqlHelper(Setting.class, Admin.class, Credit.class);
		settings.sqlHelper = sql;
		ReflectUtil.setFieldValue(settings, "jdbcTemplate", ReflectUtil.getFieldValue(sql, "jdbcTemplate"));
		settings.set("nginxExe", "nginx");
		settings.set("nginxDir", "");
		settings.set("nginxPath", root + "nginx.conf");
		Files.writeString(home.resolve("nginx.conf"), "events {}");
		messages.setSettingService(settings);

		ConfService confService = new ConfService() {
			@Override
			public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
				ConfExt ext = new ConfExt();
				ext.setConf("events {}");
				ext.setFileList(List.of());
				return ext;
			}

			@Override
			public void replace(String nginxPath, String nginxContent, List<String> subContent, List<String> subName, Boolean isReplace,
					String adminName) {
				if (replaceFailure != null) {
					throw replaceFailure;
				}
				replaced = nginxPath + "|" + nginxContent + "|" + adminName;
			}
		};
		ConfController conf = new Conf();
		ReflectUtil.setFieldValue(conf, "settingService", settings);
		ReflectUtil.setFieldValue(conf, "confService", confService);
		ReflectUtil.setFieldValue(conf, "haAutoSyncService", new HaAutoSyncService() {
			@Override public void trigger() {
			}
		});
		ReflectUtil.setFieldValue(conf, "haAppliedConf", new HaAppliedConf() {
			@Override public Map<String, String> beforeReload() {
				return null;
			}
		});
		credits.sqlHelper = sql;
		AdminService adminService = new AdminService();
		adminService.sqlHelper = sql;
		adminService.creditService = credits;
		ReflectUtil.setFieldValue(conf, "adminService", adminService);
		ReflectUtil.setFieldValue(conf, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(conf, "m", messages);
		Function<String, String> check = cmd -> checkOutput.apply(cmd);
		Function<String, String> reload = cmd -> reloadOutput.apply(cmd);
		ReflectUtil.setFieldValue(conf, "checkBaseExec", check);
		ReflectUtil.setFieldValue(conf, "reloadExec", reload);

		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
		ReflectUtil.setFieldValue(service, "settingService", settings);
		ReflectUtil.setFieldValue(service, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(service, "confController", conf);
		ReflectUtil.setFieldValue(service, "m", messages);
		ReflectUtil.setFieldValue(controller, "adminService", adminService);
		ReflectUtil.setFieldValue(controller, "haSyncService", service);
		ReflectUtil.setFieldValue(controller, "haPeerService", new HaPeerService());
		ReflectUtil.setFieldValue(controller, "m", messages);
		request(0);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		sql.close();
	}

	/** E-1004：主備呼叫沒有帳號，紀錄的操作人固定是 ha */
	@Test
	void applyConf_fromThePairedPeer_isRecordedAsHa() {
		ReflectUtil.setFieldValue(controller, "haPeerService", new HaPeerService() {
			@Override
			public boolean isPeerCall(Context ctx) {
				return true;
			}
		});
		ContextHolder.currentSet(new FakeContext("/adminPage/remote/ha/applyConf").method("POST"));
		assertTrue(controller.applyConf(A, "").isSuccess());
		assertEquals(List.of("check", "replace", "reload"), calls);
		assertTrue(replaced.endsWith("|ha"), replaced);
	}

	@Test
	void applyLocal_checkFails_doesNotReplace() {
		checkOutput = cmd -> "nginx: [emerg] unknown directive \"foo\"\n";

		assertEquals(failed("check", "haCheck", messages.get("confStr.verifyFail") + " nginx: [emerg] unknown directive \"foo\""),
				service.applyLocal());
		assertEquals(List.of("check"), calls);
		assertNull(replaced);

		// 沒有設定執行檔同樣是檢查失敗
		settings.set("nginxExe", "");
		assertEquals(failed("check", "haCheck", messages.get("confStr.verifyFail")), service.applyLocal());

		// 逾時、丟例外、認不出的成功回應都不知道結果，一樣不可替換
		settings.set("nginxExe", "nginx");
		checkOutput = cmd -> {
			throw new NginxTestService.NginxTimeoutException("t", "part");
		};
		assertEquals(unknown("check", "haCheckUnknown", messages.get("confStr.verifyTimeout")), service.applyLocal());
		canned.put("check", () -> {
			throw new IllegalStateException("secret");
		});
		assertEquals(unknown("check", "haCheckUnknown", "IllegalStateException"), service.applyLocal());
		canned.put("check", () -> success("done"));
		assertEquals(unknown("check", "haCheckUnknown", "done"), service.applyLocal());
		assertFalse(calls.contains("replace"));
	}

	@Test
	void applyLocal_replaceFails_doesNotReload() {
		replaceFailure = new IllegalStateException("disk full");
		assertEquals(failed("replace", "haApplyStep", messages.get("confStr.error3")), service.applyLocal());
		assertEquals(List.of("check", "replace"), calls);

		// 等不到鎖：確定沒有寫入
		canned.put("replace", () -> {
			JsonResult<?> timeout = new ConfController.LockTimeout();
			timeout.setMsg(messages.get("confStr.busyRetry"));
			return timeout;
		});
		assertEquals(failed("replace", "haApplyStep", messages.get("confStr.busyRetry")), service.applyLocal());

		canned.put("replace", () -> success("done"));
		assertEquals(unknown("replace", "haApplyUnknown", "done"), service.applyLocal());
		assertFalse(calls.contains("reload"));
	}

	@Test
	void applyLocal_reloadReportsFail_notOk() {
		String fail = messages.get("confStr.reloadFail");
		// reload 失敗仍回 success true
		reloadOutput = cmd -> "nginx: [error] invalid PID number\n";
		assertEquals(failed("reload", "haReload", fail + " nginx: [error] invalid PID number " + messages.get("confStr.mayNotRun")),
				service.applyLocal());
		assertEquals(List.of("check", "replace", "reload"), calls);
		reloadOutput = cmd -> {
			throw new IllegalStateException("boom");
		};
		assertEquals(failed("reload", "haReload", fail + " boom"), service.applyLocal());

		// 訊息是重新載入成功，但 nginx 其實沒有收到訊號
		for (String output : List.of("nginx: [alert] kill(9, 1) failed (3: No such process)", "sh: nginx: not found")) {
			reloadOutput = cmd -> output + "\n";
			assertEquals(unknown("reload", "haReloadUnknown", output), service.applyLocal());
		}

		settings.set("nginxPath", "");
		canned.put("replace", () -> success(messages.get("confStr.replaceSuccess")));
		assertEquals(failed("reload", "haReload", messages.get("confStr.nginxPathInvalid")), service.applyLocal());
	}

	@Test
	void applyLocal_reloadTimeout_unknown() {
		reloadOutput = cmd -> {
			throw new NginxTestService.NginxTimeoutException("t", "");
		};
		assertEquals(unknown("reload", "haReloadUnknown", messages.get("confStr.reloadTimeout")), service.applyLocal());
		assertEquals(List.of("check", "replace", "reload"), calls);

		canned.put("reload", () -> success(null));
		HaApplyResult blank = service.applyLocal();
		assertFalse(blank.ok());
		assertTrue(blank.unknown());
	}

	@Test
	void applyLocal_allConfirmed_ok() {
		assertEquals(OK, service.applyLocal());
		assertEquals(List.of("check", "replace", "reload"), calls);
		assertEquals(home.toString().replace('\\', '/') + "/nginx.conf|events {}|admin", replaced);

		// 重新載入成功時也可能有輸出
		for (String output : List.of("2026/12/30 01:00:00 [notice] 9#9: signal process started\n",
				"nginx: [warn] conflicting server name \"a.test\" on 0.0.0.0:80, ignored\r\n",
				"nginx: [alert] could not open error log file: open() \"/var/log/nginx/error.log\" failed (13: Permission denied)\n")) {
			reloadOutput = cmd -> output;
			assertEquals(OK, service.applyLocal(), output);
		}
		for (String lang : List.of("zh_TW", "en_US")) {
			settings.set("lang", lang);
			assertEquals(OK, service.applyLocal(), lang);
		}

		// 主機推送時只帶 creditKey、沒有 session：操作人是那把 key 的管理者
		Admin node = new Admin();
		node.setName("node-admin");
		node.setType(0);
		sql.insertOrUpdate(node);
		replaced = null;
		requestWithKey(credits.make(node.getId()));
		assertEquals(OK, service.applyLocal());
		assertEquals(home.toString().replace('\\', '/') + "/nginx.conf|events {}|node-admin", replaced);
		requestWithKey("unknown");
		assertEquals(failed("replace", "haApplyStep", messages.get("confStr.error3")), service.applyLocal());
	}

	private void requestWithKey(String creditKey) {
		context = new FakeContext("/adminPage/remote/setAsycPack").method("POST").param("creditKey", creditKey);
		ContextHolder.currentSet(context);
	}

	@Test
	void applyLocal_reasonIsPlainText() {
		checkOutput = cmd -> "nginx: [emerg] <b>x</b> & \"q\" it's\nline2\n";
		assertEquals(fill("haCheck", messages.get("confStr.verifyFail") + " nginx: [emerg] <b>x</b> & \"q\" it's line2"),
				service.applyLocal().reason());

		// 太長時截的是原因，整句仍完整；以 code point 算，不可切壞一個字
		String emoji = "\uD83D\uDE00";
		checkOutput = cmd -> emoji.repeat(500) + "<br>";
		for (String lang : List.of("", "zh_TW", "en_US")) {
			settings.set("lang", lang);
			String reason = service.applyLocal().reason();
			assertEquals(200, reason.codePointCount(0, reason.length()), reason);
			String[] around = messages.get("remoteStr.haCheck").split("\\{0}");
			assertTrue(reason.startsWith(around[0]) && reason.endsWith(emoji + around[1]), reason);
			assertFalse(reason.contains("<span") || reason.contains("<br>") || reason.contains("&lt;"), reason);
		}
	}

	@Test
	void certFilesMatch_sameBytes_true() throws Exception {
		AsycPack pack = exported();
		FileUtil.del(home.resolve(".acme.sh").toFile());
		FileUtil.del(home.resolve("cert").toFile());
		importZips(pack);
		assertTrue(service.certFilesMatch(pack));

		// 目錄項不比；hutool 壓空目錄時只有一個 "/"
		pack.setCertZip(zip(Map.of("/", "", "none/", "", "b.pem", "new-b")));
		assertTrue(service.certFilesMatch(pack));
		pack.setCertZip(zip(Map.of("/", "")));
		assertTrue(service.certFilesMatch(pack));

		// 比讀取緩衝區大的檔案，而且不只一個
		String large = "0123456789".repeat(10_000);
		Files.writeString(home.resolve("cert/large.pem"), large);
		pack.setCertZip(zip(Map.of("large.pem", large, "b.pem", "new-b")));
		assertTrue(service.certFilesMatch(pack));
		pack.setCertZip(zip(Map.of("large.pem", large + "0", "b.pem", "new-b")));
		assertFalse(service.certFilesMatch(pack));
	}

	@Test
	void certFilesMatch_oldFileKept_false() throws Exception {
		AsycPack pack = exported();
		for (String file : List.of("cert/b.pem", ".acme.sh/*.a.test_ecc/a.cer")) {
			importZips(pack);
			assertTrue(service.certFilesMatch(pack));
			Files.writeString(home.resolve(file), "old-b");
			assertFalse(service.certFilesMatch(pack), file);
			Files.delete(home.resolve(file));
			assertFalse(service.certFilesMatch(pack), file + " 不存在");
			Files.createDirectories(home.resolve(file));
			assertFalse(service.certFilesMatch(pack), file + " 是目錄");
			FileUtil.del(home.resolve(file).toFile());
		}
		FileUtil.del(home.resolve("cert").toFile());
		assertFalse(service.certFilesMatch(pack));
		assertFalse(Files.exists(home.resolve("cert")), "只比對，不建立目錄");

		// 逃出目錄的項目，就算那個檔案內容相同也不算
		importZips(pack);
		Files.writeString(home.resolve("evil.pem"), "same");
		for (String name : List.of("../evil.pem", "x/../../evil.pem", home.resolve("evil.pem").toString())) {
			pack.setCertZip(zip(Map.of(name, "same")));
			assertFalse(service.certFilesMatch(pack), name);
		}

		String good = zip(Map.of("b.pem", "new-b"));
		pack.setCertZip(good);
		assertTrue(service.certFilesMatch(pack));
		byte[] bytes = Base64.decode(good);
		for (String bad : List.of("", "not a zip", Base64.encode("PK not a zip"), Base64.encode(Arrays.copyOf(bytes, bytes.length / 2)),
				Base64.encode(Arrays.copyOf(bytes, bytes.length - 1)))) {
			pack.setCertZip(bad);
			assertFalse(service.certFilesMatch(pack), bad);
		}
	}

	@Test
	void certFilesMatch_nullZip_skipsThatDir() throws Exception {
		assertTrue(service.certFilesMatch(new AsycPack()));
		assertFalse(Files.exists(home.resolve("cert")));
		assertFalse(Files.exists(home.resolve(".acme.sh")));

		AsycPack onlyAcme = exported();
		onlyAcme.setCertZip(null);
		Files.writeString(home.resolve("cert/b.pem"), "old-b");
		assertTrue(service.certFilesMatch(onlyAcme));
		AsycPack onlyCert = exported();
		onlyCert.setAcmeZip(null);
		FileUtil.del(home.resolve(".acme.sh").toFile());
		assertTrue(service.certFilesMatch(onlyCert));
	}

	@Test
	void applyConf_ok_clearsThatSourceOnly() throws Exception {
		settings.set("ha.applyPending." + A, "server=failed,http=resynced,basic=failed,nope=failed,cert=bad,param");
		settings.set("ha.applyPending." + B, "basic=failed,http=resynced");
		assertEquals(List.of("basic=failed", "http=resynced", "server=failed"), entries(service.pending(A)), "認不得的略過，照類別順序");

		assertEquals(JSON.readTree("{\"ok\":true,\"step\":null,\"unknown\":false,\"reason\":null}"), applyConf(A, "basic,http,nope"));
		assertEquals(List.of("check", "replace", "reload"), calls);
		assertEquals("server=failed", settings.get("ha.applyPending." + A));
		assertEquals("basic=failed,http=resynced", settings.get("ha.applyPending." + B));

		// 沒有合格的來源或類別時只套用
		for (String source : new String[] { null, "", " ", "a.b", "a".repeat(65) }) {
			assertTrue(applyConf(source, "all").path("ok").booleanValue());
		}
		for (String categories : new String[] { null, "", "nope", "ALL", "server=failed", "*" }) {
			assertTrue(applyConf(A, categories).path("ok").booleanValue());
		}
		assertEquals(Map.of("server", "failed"), service.pending(A));
		assertEquals(2, service.pending(B).size());

		applyConf(A, "all");
		assertNull(settings.findSetting("ha.applyPending." + A), "一類都不剩時連鍵也刪掉");
		assertEquals("basic=failed,http=resynced", settings.get("ha.applyPending." + B));

		// 受限帳號不可套用
		calls.clear();
		request(1);
		JsonResult<?> denied = controller.applyConf(B, "all");
		assertFalse(denied.isSuccess());
		assertEquals(messages.get("remoteStr.noPermission"), denied.getMsg());
		assertEquals(List.of(), calls);
		assertEquals(2, service.pending(B).size());
	}

	@Test
	void applyConf_reloadFails_clearsNothing() throws Exception {
		settings.set("ha.applyPending." + A, "basic=failed,http=resynced");
		reloadOutput = cmd -> "nginx: [error] <x>\n";

		JsonNode failed = applyConf(A, "all");
		assertFalse(failed.path("ok").booleanValue());
		assertEquals("reload", failed.path("step").textValue());
		assertFalse(failed.path("unknown").booleanValue());
		assertEquals(fill("haReload", messages.get("confStr.reloadFail") + " nginx: [error] <x>"), failed.path("reason").textValue());

		reloadOutput = cmd -> {
			throw new NginxTestService.NginxTimeoutException("t", "");
		};
		assertTrue(applyConf(A, "all").path("unknown").booleanValue());
		checkOutput = cmd -> "bad";
		assertEquals("check", applyConf(A, "all").path("step").textValue());
		assertEquals("basic=failed,http=resynced", settings.get("ha.applyPending." + A));
	}

	private void request(int adminType) {
		Admin admin = new Admin();
		admin.setName("admin");
		admin.setType(adminType);
		context = new FakeContext("/adminPage/remote/ha/applyConf").method("POST").session("admin", admin);
		ContextHolder.currentSet(context);
	}

	/** 實際送出的 obj；看得到 null 的欄位 */
	private JsonNode applyConf(String sourceId, String clearPending) throws IOException {
		request(0);
		controller.applyConf(sourceId, clearPending);
		JsonNode json = JSON.readTree(context.outputText());
		assertTrue(json.path("success").booleanValue());
		return json.path("obj");
	}

	private String fill(String key, String detail) {
		return fillArgs(messages.get("remoteStr." + key), detail);
	}

	private HaApplyResult failed(String step, String key, String detail) {
		return new HaApplyResult(false, step, false, fill(key, detail));
	}

	private HaApplyResult unknown(String step, String key, String detail) {
		return new HaApplyResult(false, step, true, fill(key, detail));
	}

	private static JsonResult<?> success(Object obj) {
		JsonResult<Object> result = new JsonResult<>();
		result.setSuccess(true);
		result.setObj(obj);
		return result;
	}

	private static List<String> entries(Map<String, String> pending) {
		return pending.entrySet().stream().map(entry -> entry.getKey() + "=" + entry.getValue()).toList();
	}

	/** 寫好兩個憑證目錄，再用真的 CertService 打包 */
	private AsycPack exported() throws IOException {
		Files.createDirectories(home.resolve(".acme.sh/*.a.test_ecc"));
		Files.writeString(home.resolve(".acme.sh/*.a.test_ecc/a.cer"), "new-a");
		Files.createDirectories(home.resolve("cert/empty"));
		Files.writeString(home.resolve("cert/b.pem"), "new-b");
		AsycPack pack = new AsycPack();
		pack.setAcmeZip(certs.getAcmeZipBase64());
		pack.setCertZip(certs.getCertZipBase64());
		return pack;
	}

	private void importZips(AsycPack pack) {
		certs.writeAcmeZipBase64(pack.getAcmeZip());
		certs.writeCertZipBase64(pack.getCertZip());
	}

	private static String zip(Map<String, String> files) throws IOException {
		ByteArrayOutputStream bytes = new ByteArrayOutputStream();
		try (ZipOutputStream zip = new ZipOutputStream(bytes)) {
			for (Map.Entry<String, String> file : files.entrySet()) {
				zip.putNextEntry(new ZipEntry(file.getKey()));
				zip.write(file.getValue().getBytes(StandardCharsets.UTF_8));
				zip.closeEntry();
			}
		}
		return Base64.encode(bytes.toByteArray());
	}
}
