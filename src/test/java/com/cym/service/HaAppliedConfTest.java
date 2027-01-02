package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Function;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.config.HomeConfig;
import com.cym.controller.adminPage.CertController;
import com.cym.controller.adminPage.ConfController;
import com.cym.ext.ConfExt;
import com.cym.model.Basic;
import com.cym.model.Cert;
import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Password;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.TestMessages;
import com.cym.utils.CmdOutputHtml;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.TimeExeUtils;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** E-1010：記下 nginx 正在用的設定是哪一份資料。產生、寫檔、重新載入都走真的程式，只代替 nginx 指令 */
class HaAppliedConfTest {
	private static final String RENEWED = "Your cert is in: /fixture/cert.pem\nYour cert key is in: /fixture/cert.key\n"
			+ "And the full-chain cert is in: /fixture/fullchain.pem\n";

	/** ConfController 仍回重新載入成功，但 nginx 其實沒收到訊號的輸出 */
	private static final String KILL_FAILED = "nginx: [alert] kill(9, 1) failed (3: No such process)";
	private static final String NOT_FOUND = "sh: nginx: not found";
	private static final String WARN = "nginx: [warn] conflicting server name \"www.example.test\" on 0.0.0.0:80, ignored\n";
	private static final String SIGNALLED = "signal process started";

	@TempDir
	Path tmp;

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final MessageUtils messages = TestMessages.load();
	private final HomeConfig homeConfig = new HomeConfig();
	private final ConfController controller = new ConfController();
	private final ConfService confService = new ConfService();
	private final OperateLogService logs = new OperateLogService();
	private final HaAppliedConf applied = new HaAppliedConf();
	private final Basic basic = new Basic();
	/** 叫過幾次自動同步，以及叫的時候有沒有還持有鎖 */
	private int triggers;
	private boolean triggeredWithLock;
	private final HaAutoSyncService autoSync = new HaAutoSyncService() {
		@Override
		public void trigger() {
			triggers++;
			triggeredWithLock |= ConfWriteLock.isHeldByCurrentThread();
		}
	};
	/** 取指紋或寫入記錄時沒有持鎖 */
	private boolean usedWithoutLock;
	private boolean fingerprintFails;
	private final SettingService settings = new SettingService() {
		@Override
		public void applyChanges(Map<String, String> set, Set<String> remove) {
			usedWithoutLock |= !ConfWriteLock.isHeldByCurrentThread();
			super.applyChanges(set, remove);
		}
	};
	private final HaSyncService sync = new HaSyncService() {
		@Override
		public String fingerprint(String category) {
			usedWithoutLock |= !ConfWriteLock.isHeldByCurrentThread();
			if (fingerprintFails) {
				throw new IllegalStateException("private detail");
			}
			return super.fingerprint(category);
		}
	};
	private Path main;
	private Path confd;

	@BeforeEach
	void setUp() throws Exception {
		homeConfig.home = Files.createDirectory(tmp.resolve("home")).toString().replace('\\', '/') + "/";
		Path nginx = Files.createDirectory(tmp.resolve("nginx"));
		main = Files.writeString(nginx.resolve("nginx.conf"), "events {}");
		confd = nginx.resolve("conf.d");

		settings.sqlHelper = sql;
		settings.set("nginxPath", main.toString().replace('\\', '/'));
		settings.set("nginxExe", "nginx");
		messages.setSettingService(settings);
		logs.sqlHelper = sql;

		UpstreamService upstreams = new UpstreamService();
		TemplateService templates = new TemplateService();
		DenyAllowService denyAllow = new DenyAllowService();
		for (Object service : List.of(upstreams, templates, denyAllow, confService, sync)) {
			ReflectUtil.setFieldValue(service, "sqlHelper", sql);
		}
		confService.upstreamService = upstreams;
		confService.templateService = templates;
		confService.denyAllowService = denyAllow;
		confService.settingService = settings;
		confService.operateLogService = logs;
		confService.homeConfig = homeConfig;
		confService.nginxService = new NginxService() {
			@Override
			public List<String> getEnabledModulePaths() {
				return List.of();
			}
		};
		confService.serverService = new ServerService() {
			@Override
			public List<Server> getListByProxyType(String[] types) {
				return List.of();
			}

			@Override
			public List<Location> getLocationByServerId(String serverId) {
				return List.of();
			}
		};
		confService.paramService = new ParamService() {
			@Override
			public List<Param> getListByTypeId(String id, String type) {
				return List.of();
			}
		};
		sync.settingService = settings;
		applied.settingService = settings;
		applied.confService = confService;
		applied.haSyncService = sync;

		ReflectUtil.setFieldValue(controller, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "confService", confService);
		ReflectUtil.setFieldValue(controller, "haAppliedConf", applied);
		ReflectUtil.setFieldValue(controller, "haAutoSyncService", autoSync);
		ReflectUtil.setFieldValue(controller, "m", messages);
		onReload(cmd -> "");

		// 分拆時會產生子檔 conf.d/upstreams.backend.conf
		Upstream upstream = new Upstream();
		upstream.setName("backend");
		upstream.setProxyType(0);
		sql.insert(upstream);
		basic.setName("worker_processes");
		save("1");
	}

	@ParameterizedTest
	@ValueSource(strings = { "false", "true" })
	void appliedDataIsRecorded(String decompose) {
		settings.set("decompose", decompose);

		apply();

		assertEquals("true".equals(decompose), Files.exists(sub()));
		assertRecorded(database());
		assertTrue(isCurrent());
		assertFalse(usedWithoutLock);

		save("2");
		assertFalse(isCurrent(), "存了還沒套用");
		assertEquals(1, triggers, "儲存不會觸發");
		apply();
		assertRecorded(database());
		assertTrue(isCurrent());
		assertEquals(2, triggers);
		assertFalse(triggeredWithLock, "放開鎖之後才叫");
	}

	@Test
	void savedAfterReplace_keepsTheRecord() {
		apply();
		Map<String, String> first = record();

		save("2");
		replace(controller.getReplaceJson());
		save("3");
		assertTrue(reload().isSuccess());

		assertRecorded(first);
		assertFalse(isCurrent());
	}

	/** 產生完、第二次取指紋之前存了不影響設定檔的類別：檔案相同，只有指紋看得出來 */
	@Test
	void savedWhileBuilding_keepsTheRecord() {
		apply();
		Map<String, String> first = record();
		save("2");
		replace(controller.getReplaceJson());
		whileBuilding(() -> sql.insert(new Password()));

		assertTrue(reload().isSuccess());

		assertRecorded(first);
		assertFalse(isCurrent());
	}

	/** 載入途中存了別的類別，不管影不影響設定檔都不記 */
	@ParameterizedTest
	@ValueSource(strings = { "password", "basic" })
	void savedDuringReload_keepsTheRecord(String category) {
		apply();
		Map<String, String> first = record();
		save("2");
		replace(controller.getReplaceJson());
		duringReload(() -> {
			if ("password".equals(category)) {
				sql.insert(new Password());
			} else {
				save("3");
			}
		});

		assertTrue(reload().isSuccess());

		assertRecorded(first);
		assertFalse(isCurrent());
	}

	@Test
	void certUploadedDuringReload_replacesTheRecordWithTheLoadedData() {
		apply();
		save("2");
		certUploadedDuringReload();
	}

	@Test
	void certUploadedDuringReload_withoutRecord_recordsTheLoadedData() {
		certUploadedDuringReload();
	}

	/** 憑證上傳不拿鎖：記的是載入前的那一份，新憑證要再套用一次才算 */
	private void certUploadedDuringReload() {
		replace(controller.getReplaceJson());
		Map<String, String> loaded = database();
		duringReload(() -> cert("added.example.test"));

		assertTrue(reload().isSuccess());

		assertRecorded(loaded);
		assertFalse(isCurrent());
		onReload(cmd -> "");
		apply();
		assertRecorded(database());
		assertTrue(isCurrent());
		assertFalse(usedWithoutLock);
	}

	/** 載入後、產生設定時才上傳的憑證也一樣，記載入前的那一份 */
	@Test
	void certUploadedWhileBuilding_recordsTheLoadedData() {
		replace(controller.getReplaceJson());
		Map<String, String> loaded = database();
		whileBuilding(() -> cert("added.example.test"));

		assertTrue(reload().isSuccess());

		assertRecorded(loaded);
		assertFalse(isCurrent());
	}

	@Test
	void failedReload_keepsTheRecord() {
		apply();
		Map<String, String> first = record();
		save("2");
		replace(controller.getReplaceJson());

		for (String output : List.of("nginx: [error] invalid PID number", "nginx: [emerg] unknown directive")) {
			onReload(cmd -> output);
			assertTrue(reload().isSuccess(), "失敗時也回 success");
			assertRecorded(first);
		}
		onReload(cmd -> {
			throw new IllegalStateException("cannot start");
		});
		reload();
		assertRecorded(first);
		onReload(cmd -> {
			throw new NginxTestService.NginxTimeoutException("timeout", "");
		});
		assertFalse(reload().isSuccess());
		assertRecorded(first);
		assertFalse(isCurrent());
		assertEquals(1, triggers, "只有第一次套用成功");
	}

	@ParameterizedTest
	@ValueSource(strings = { KILL_FAILED, NOT_FOUND, WARN + KILL_FAILED })
	void unconfirmedReload_keepsTheRecord(String output) {
		apply();
		Map<String, String> first = record();
		save("2");
		replace(controller.getReplaceJson());
		onReload(cmd -> output);

		assertReloadResponse(output);

		assertRecorded(first);
		assertFalse(isCurrent());
		assertEquals(1, triggers);
	}

	@ParameterizedTest
	@ValueSource(strings = { SIGNALLED, WARN, WARN + SIGNALLED + "\n" })
	void harmlessReloadOutput_isRecorded(String output) {
		apply();
		save("2");
		replace(controller.getReplaceJson());
		onReload(cmd -> output);

		assertReloadResponse(output);

		assertRecorded(database());
		assertTrue(isCurrent());
	}

	/** 記不記錄都不影響給使用者看的回應 */
	private void assertReloadResponse(String output) {
		JsonResult<?> result = reload();
		assertTrue(result.isSuccess());
		assertTrue(result.getObj().toString()
				.endsWith("</span><br>" + messages.get("confStr.reloadSuccess") + "<br>" + CmdOutputHtml.lines(output)));
	}

	@Test
	void onlyLineEndingsDiffer_isTheSame() throws Exception {
		settings.set("decompose", "true");
		replace(controller.getReplaceJson());
		for (Path file : List.of(main, sub())) {
			String text = Files.readString(file);
			assertTrue(text.contains("\n"));
			Files.writeString(file, text.replace("\n", "\r\n"));
		}

		reload();

		assertRecorded(database());
	}

	@Test
	void manualReplaceKeepsTheRecord() {
		apply();
		Map<String, String> first = record();

		save("2");
		JSONObject edited = JSONUtil.parseObj(controller.getReplaceJson());
		edited.set("nginxContent", Base64.encode(Base64.decodeStr(edited.getStr("nginxContent")) + "\n# edited by hand"));
		replace(edited.toString());
		assertTrue(reload().isSuccess());

		assertRecorded(first);
		assertFalse(isCurrent());
	}

	@Test
	void subFilesMustMatchByNameAndContent() throws Exception {
		settings.set("decompose", "true");
		replace(controller.getReplaceJson());
		String content = Files.readString(sub());

		Path extra = Files.writeString(confd.resolve("extra.conf"), "# extra");
		assertFalse(isCurrent(), "多一個子檔");
		Files.delete(extra);
		Files.writeString(sub(), content + "# edited");
		assertFalse(isCurrent(), "子檔內容不同");
		Files.delete(sub());
		assertFalse(isCurrent(), "少一個子檔");
		assertRecorded(Map.of());

		Files.writeString(sub(), content);
		assertTrue(isCurrent());
	}

	@Test
	@DisabledOnOs(OS.WINDOWS)
	void mainFileLinkedIntoConfd_isNotAnExtraSubFile() throws Exception {
		Files.createDirectory(confd);
		Path real = Files.move(main, confd.resolve("main.conf"));
		Files.createSymbolicLink(main, real);

		apply();

		assertTrue(Files.isSymbolicLink(main));
		assertRecorded(database());
	}

	@Test
	void noRecord_sameFilesCreateIt() {
		assertFalse(isCurrent(), "線上檔案不是產生出來的");
		assertRecorded(Map.of());

		replace(controller.getReplaceJson());
		assertRecorded(Map.of());
		assertTrue(isCurrent());
		assertRecorded(database());

		settings.remove("ha.applied.cert");
		assertTrue(isCurrent(), "少一類就當成沒有記錄，重新比對");
		assertRecorded(database());
		assertFalse(usedWithoutLock);
	}

	/** 沒有記錄時不知道 nginx 載入的是哪一張憑證，比對途中任何一類變動都不建立記錄 */
	@ParameterizedTest
	@ValueSource(strings = { "cert", "password" })
	void noRecord_changedWhileComparing_isNotCreated(String category) {
		replace(controller.getReplaceJson());
		whileBuilding(() -> sql.insert("cert".equals(category) ? new Cert() : new Password()));
		assertFalse(isCurrent());
		assertRecorded(Map.of());

		applied.confService = confService;
		assertTrue(isCurrent());
		assertRecorded(database());
	}

	@Test
	void anotherMainFile_isNotRecorded() throws Exception {
		replace(controller.getReplaceJson());
		Path other = Files.writeString(main.resolveSibling("other.conf"), "events {}");

		assertTrue(controller.reload(other.toString(), "nginx", "").isSuccess());
		assertRecorded(Map.of());
		assertEquals(0, triggers, "載入的不是設定裡的那一份");

		assertTrue(controller.reload(main.toString(), "nginx", "").isSuccess());
		assertRecorded(database());
	}

	/** 載入前取不到指紋：不知道載入的是哪一份，之後取得到也不記 */
	@Test
	void fingerprintFailsBeforeReload_isNotRecorded() {
		apply();
		Map<String, String> first = record();
		save("2");
		replace(controller.getReplaceJson());
		fingerprintFails = true;
		duringReload(() -> fingerprintFails = false);

		assertReloadedWithOneWarning();

		assertRecorded(first);
		assertFalse(isCurrent());
	}

	@Test
	void fingerprintFailsAfterReload_isNotRecorded() {
		replace(controller.getReplaceJson());
		duringReload(() -> fingerprintFails = true);

		assertReloadedWithOneWarning();

		assertRecorded(Map.of());
	}

	/** 記錄失敗只寫一行不帶內容的日誌，重新載入的結果不變 */
	private void assertReloadedWithOneWarning() {
		try (LogCapture log = LogCapture.attach(HaAppliedConf.class)) {
			JsonResult<?> result = reload();
			assertTrue(result.isSuccess());
			assertTrue(result.getObj().toString().contains(messages.get("confStr.reloadSuccess")));
			assertEquals(List.of("Applied configuration not recorded (IllegalStateException)"), log.messages());
		}
	}

	/** 續期：只更新憑證一類，其他沒套用的修改仍算沒套用；重新載入途中才加的憑證也不算 */
	@Test
	@EnabledOnOs(OS.LINUX)
	void renewal_updatesOnlyCert() {
		Cert cert = cert("www.example.test");
		apply();
		Map<String, String> first = record();
		save("2");

		onReload(cmd -> "nginx: [emerg] cannot load certificate");
		assertTrue(renew(cert).isSuccess());
		assertRecorded(first);

		String[] loaded = new String[1];
		onReload(cmd -> {
			loaded[0] = sync.fingerprint("cert");
			cert("added.example.test");
			return "";
		});
		assertTrue(renew(cert).isSuccess());

		assertFalse(loaded[0].equals(first.get("cert")));
		assertFalse(loaded[0].equals(database().get("cert")));
		Map<String, String> expected = new LinkedHashMap<>(first);
		expected.put("cert", loaded[0]);
		assertRecorded(expected);
		assertFalse(isCurrent());
		assertFalse(usedWithoutLock);
	}

	/** 有別的修改還沒套用，所以這裡記不記只看續期自己的判斷 */
	@ParameterizedTest
	@ValueSource(strings = { KILL_FAILED, NOT_FOUND, WARN + KILL_FAILED })
	@EnabledOnOs(OS.LINUX)
	void renewal_unconfirmedReload_keepsTheRecord(String output) {
		Cert cert = cert("www.example.test");
		apply();
		Map<String, String> first = record();
		save("2");
		onReload(cmd -> output);

		assertTrue(renew(cert).isSuccess());

		assertFalse(first.get("cert").equals(database().get("cert")));
		assertRecorded(first);
	}

	@ParameterizedTest
	@ValueSource(strings = { SIGNALLED, WARN, WARN + SIGNALLED + "\n" })
	@EnabledOnOs(OS.LINUX)
	void renewal_harmlessReloadOutput_isRecorded(String output) {
		Cert cert = cert("www.example.test");
		apply();
		Map<String, String> expected = new LinkedHashMap<>(record());
		save("2");
		onReload(cmd -> output);

		assertTrue(renew(cert).isSuccess());

		expected.put("cert", database().get("cert"));
		assertRecorded(expected);
	}

	/** 沒有其他未套用的修改時，續期後整份都是已套用 */
	@Test
	@EnabledOnOs(OS.LINUX)
	void renewal_nothingElsePending_isCurrent() {
		Cert cert = cert("www.example.test");
		apply();
		Map<String, String> first = record();

		assertTrue(renew(cert).isSuccess());

		assertFalse(first.get("cert").equals(record().get("cert")));
		assertRecorded(database());
		assertEquals(1, triggers, "續期自己推憑證，不送 9 類");
	}

	/** 還沒有記錄，或載入前取不到指紋時，續期不記 */
	@Test
	@EnabledOnOs(OS.LINUX)
	void renewal_withoutRecordOrFingerprint_isNotRecorded() {
		Cert cert = cert("www.example.test");
		assertTrue(renew(cert).isSuccess());
		assertRecorded(Map.of());

		apply();
		Map<String, String> first = record();
		fingerprintFails = true;
		assertTrue(renew(cert).isSuccess());
		assertRecorded(first);
	}

	/** 監控端點自己重新載入；產生的設定帶不帶監控區塊要看最後的狀態 */
	@Test
	void statusEndpointReload_isRecorded() {
		StatusEndpointApplier applier = applier(cmd -> {
		});

		applier.checkPending();
		assertEquals(QpsMonitorConf.APPLIED, applier.state());
		assertRecorded(database());
		assertEquals(1, triggers);

		removeRecord();
		applier.disable();
		assertEquals(QpsMonitorConf.DISABLED, applier.state());
		assertRecorded(database());
		assertFalse(usedWithoutLock);
		assertEquals(2, triggers);

		settings.set(QpsMonitorConf.STATE_KEY, QpsMonitorConf.failed(StatusEndpointApplier.VERIFY_FAILED));
		applier.retry();
		assertEquals(QpsMonitorConf.APPLIED, applier.state());
		assertEquals(3, triggers);
		// 沒有重新載入就不叫
		applier.checkPending();
		applier.retry();
		assertEquals(3, triggers);
		assertFalse(triggeredWithLock, "放開鎖之後才叫");
	}

	/** 載入途中上傳的憑證不算進這次的記錄，再套用一次才算 */
	@Test
	void statusEndpointReload_certUploadedMeanwhile_recordsTheLoadedData() {
		Map<String, String> loaded = database();
		StatusEndpointApplier applier = applier(cmd -> {
			if (cmd.contains("-s")) {
				cert("added.example.test");
			}
		});

		applier.checkPending();

		assertEquals(QpsMonitorConf.APPLIED, applier.state());
		assertRecorded(loaded);
		assertFalse(isCurrent());
		apply();
		assertTrue(isCurrent());
		assertFalse(usedWithoutLock);
	}

	/** 重新載入失敗，或載入後驗證不過而還原舊檔，都不記 */
	@Test
	void statusEndpointFails_isNotRecorded() {
		StatusEndpointApplier applier = applier(cmd -> {
		});
		CommandRunner ok = applier.runner;
		applier.runner = (cmd, timeoutMs) -> cmd.contains("-s") ? new CommandRunner.Result(1, "") : ok.run(cmd, timeoutMs);
		applier.checkPending();
		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.RESTORE_FAILED), applier.state());
		assertRecorded(Map.of());

		applier.runner = ok;
		applier.verifyWindowMs = 0;
		applier.probe = (port, token) -> null;
		applier.retry();
		assertEquals(QpsMonitorConf.failed(StatusEndpointApplier.VERIFY_FAILED), applier.state());
		assertRecorded(Map.of());
		assertEquals(0, triggers);
	}

	/** 線上檔案已是產生的結果、監控區塊等著套用；onCommand 在每個 nginx 指令執行時呼叫 */
	private StatusEndpointApplier applier(Consumer<List<String>> onCommand) {
		settings.set(QpsMonitorConf.STATE_KEY, QpsMonitorConf.PENDING);
		settings.set(QpsMonitorConf.TOKEN_KEY, StatusEndpointApplierTest.TOKEN);
		settings.set(QpsMonitorConf.PORT_KEY, "18081");
		replace(controller.getReplaceJson());
		StatusEndpointApplier applier = new StatusEndpointApplier();
		applier.settingService = settings;
		applier.confService = confService;
		applier.homeConfig = homeConfig;
		applier.sqlHelper = sql;
		applier.operateLogService = logs;
		applier.haAppliedConf = applied;
		applier.haAutoSyncService = autoSync;
		applier.nginxRunning = () -> true;
		applier.portFree = port -> true;
		applier.probe = (port, token) -> new DashboardStatusClient.Probe(new DashboardStatusClient.Counters(1, 1, 1), null);
		applier.runner = (cmd, timeoutMs) -> {
			onCommand.accept(cmd);
			return new CommandRunner.Result(0, cmd.contains("-V") ? StatusEndpointApplier.STUB_STATUS_FLAG : "");
		};
		return applier;
	}

	private JsonResult<?> renew(Cert cert) {
		homeConfig.acmeSh = homeConfig.home + ".acme.sh/acme.sh";
		HaService haService = new HaService();
		haService.homeConfig = homeConfig;
		haService.settingService = settings;
		CertController certs = new CertController();
		ReflectUtil.setFieldValue(certs, "sqlHelper", sql);
		ReflectUtil.setFieldValue(certs, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(certs, "m", messages);
		ReflectUtil.setFieldValue(certs, "settingService", settings);
		ReflectUtil.setFieldValue(certs, "haService", haService);
		ReflectUtil.setFieldValue(certs, "haSyncService", sync);
		ReflectUtil.setFieldValue(certs, "haAppliedConf", applied);
		ReflectUtil.setFieldValue(certs, "confController", controller);
		ReflectUtil.setFieldValue(certs, "timeExeUtils", new TimeExeUtils() {
			@Override
			public String execCMD(List<String> cmd, String[] envs, long timeout) {
				return RENEWED;
			}
		});
		return certs.apply(cert.getId(), "renew");
	}

	private Cert cert(String domain) {
		Cert cert = new Cert();
		cert.setDomain(domain);
		cert.setType(0);
		cert.setDnsType("cf");
		sql.insert(cert);
		return cert;
	}

	private void save(String workers) {
		basic.setValue(workers);
		sql.insertOrUpdate(basic);
	}

	private void apply() {
		replace(controller.getReplaceJson());
		assertTrue(reload().isSuccess());
	}

	private void replace(String json) {
		JsonResult<?> result = controller.replace(json, "tester");
		assertTrue(result.isSuccess(), result.getMsg());
	}

	private JsonResult<?> reload() {
		return controller.reload(null, null, null);
	}

	private void onReload(Function<String, String> exec) {
		ReflectUtil.setFieldValue(controller, "reloadExec", exec);
	}

	/** 在 nginx 重新載入途中做 action，載入成功 */
	private void duringReload(Runnable action) {
		onReload(cmd -> {
			action.run();
			return "";
		});
	}

	/** 在 HaAppliedConf 產生完設定、還沒往下比對時做 action */
	private void whileBuilding(Runnable action) {
		applied.confService = new ConfService() {
			@Override
			public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
				ConfExt built = confService.buildConf(decompose, check);
				action.run();
				return built;
			}
		};
	}

	private Path sub() {
		return confd.resolve("upstreams.backend.conf");
	}

	private Map<String, String> database() {
		ConfWriteLock.lock();
		try {
			return sync.fingerprints(HaSyncService.CATEGORIES);
		} finally {
			ConfWriteLock.unlock();
		}
	}

	/** 和正式的呼叫端相同，在持有 ConfWriteLock 時問 */
	private boolean isCurrent() {
		ConfWriteLock.lock();
		try {
			return applied.isCurrent(database());
		} finally {
			ConfWriteLock.unlock();
		}
	}

	private Map<String, String> record() {
		Map<String, String> record = new LinkedHashMap<>();
		for (String category : HaSyncService.CATEGORIES) {
			String value = settings.get("ha.applied." + category);
			if (value != null) {
				record.put(category, value);
			}
		}
		return record;
	}

	private void assertRecorded(Map<String, String> expected) {
		assertTrue(expected.equals(record()));
	}

	private void removeRecord() {
		HaSyncService.CATEGORIES.forEach(category -> settings.remove("ha.applied." + category));
	}
}
