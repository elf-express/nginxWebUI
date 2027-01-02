package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.HaConfig;
import com.cym.model.Cert;
import com.cym.service.HaAppliedConf;
import com.cym.service.HaService;
import com.cym.service.HaSyncService;
import com.cym.service.SettingService;
import com.cym.task.ScheduleTask;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.TimeExeUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.crypto.digest.DigestUtil;

/** E-960：主機續期成功後才呼叫推送，推送的結果不影響續期。推送本身見 HaSyncServiceCertPushTest */
@EnabledOnOs(OS.LINUX)
class CertControllerHaPushTest {
	/** keepalived 只收 8 個英數字，fixturePass 的值不合格，所以取它的雜湊 */
	private static final String AUTH_PASS = "Ha" + DigestUtil.sha256Hex(TestEnv.fixturePass("ha-auth")).substring(0, 6);
	private static final String ISSUED = "Your cert is in: /fixture/cert.pem\nYour cert key is in: /fixture/cert.key\n"
			+ "And the full-chain cert is in: /fixture/fullchain.pem\n";

	@TempDir
	Path home;

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final SettingService settings = new SettingService();
	private final HaService haService = new HaService();
	private final CertController controller = new CertController();
	private final ScheduleTask task = new ScheduleTask();
	private final Cert cert = new Cert();
	/** 重新載入與推送的順序；推送記的是憑證 id */
	private final List<String> steps = new ArrayList<>();
	private String output = ISSUED;
	private boolean pushThrows;
	private boolean reloadThrows;

	@BeforeEach
	void setUp() {
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home + "/";
		homeConfig.acmeSh = homeConfig.home + ".acme.sh/acme.sh";
		MessageUtils messages = TestMessages.load();
		messages.setSettingService(settings);
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(haService, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(haService, "settingService", settings);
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
		controller.haSyncService = new HaSyncService() {
			@Override
			public boolean pushCertToPeer(String certId) {
				steps.add("push " + certId);
				if (pushThrows) {
					throw new IllegalStateException("cannot push " + AUTH_PASS);
				}
				return true;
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
				steps.add("reload");
				if (reloadThrows) {
					throw new IllegalStateException("cannot reload");
				}
				return renderSuccess();
			}
		};
		ReflectUtil.setFieldValue(task, "sqlHelper", sql);
		ReflectUtil.setFieldValue(task, "haService", haService);
		ReflectUtil.setFieldValue(task, "certController", controller);

		cert.setDomain("www.example.test");
		cert.setType(0);
		cert.setDnsType("cfToken");
		cert.setCfToken("fixture-token");
		cert.setAutoRenew(1);
		sql.insert(cert);
		enable("master");
	}

	@Test
	void apply_pushCounts() {
		assertTrue(apply("issue").isSuccess());
		assertEquals(List.of(), steps, "首次申請不推");

		assertTrue(apply("renew").isSuccess());
		List<String> renewed = List.of("reload", "push " + cert.getId());
		assertEquals(renewed, steps, "手動續期，先重新載入再推");

		steps.clear();
		long old = System.currentTimeMillis() - TimeUnit.DAYS.toMillis(61);
		makeOld(old);
		task.certTasks();
		assertEquals(renewed, steps, "排程續期");
		assertTrue(stored().getMakeTime() > old);

		steps.clear();
		haService.clear();
		assertTrue(apply("renew").isSuccess());
		assertEquals(List.of("reload"), steps, "沒有啟用主備");

		steps.clear();
		enable("backup");
		assertTrue(apply("renew").isSuccess());
		assertEquals(List.of("reload"), steps, "備機");
	}

	@Test
	void apply_renewFails_noPush() {
		output = "no certificate issued";
		assertFalse(apply("renew").isSuccess());
		assertEquals(List.of(), steps);
	}

	@Test
	void apply_pushThrows_renewResultUnchanged() {
		pushThrows = true;
		try (LogCapture log = LogCapture.attach(CertController.class)) {
			JsonResult<?> result = apply("renew");
			assertTrue(result.isSuccess(), result.getMsg());
			assertEquals(List.of("Renewed certificate not pushed (IllegalStateException)"), log.messages());
		}
		assertEquals(List.of("reload", "push " + cert.getId()), steps);
		assertEquals("/fixture/fullchain.pem", stored().getPem());
		// 申請的鎖已經放掉
		assertTrue(apply("renew").isSuccess());
	}

	/** 憑證已經換新，60 天內不會再續期；這次不推就不會有下一次。回應照舊是失敗 */
	@Test
	void apply_reloadThrows_stillPushes() {
		reloadThrows = true;
		// 推送也失敗時，回應同樣不變
		for (boolean throwing : List.of(false, true)) {
			pushThrows = throwing;
			steps.clear();
			JsonResult<?> result = apply("renew");
			assertFalse(result.isSuccess());
			assertEquals(TestMessages.load().getProperties().getProperty("commonStr.error"), result.getMsg());
			assertEquals(List.of("reload", "push " + cert.getId()), steps);
			assertEquals("/fixture/fullchain.pem", stored().getPem());
		}
	}

	private JsonResult<?> apply(String type) {
		return controller.apply(cert.getId(), type);
	}

	private Cert stored() {
		return sql.findById(cert.getId(), Cert.class);
	}

	private void makeOld(long time) {
		Cert row = stored();
		row.setMakeTime(time);
		sql.updateById(row);
	}

	private void enable(String role) {
		haService.save(new HaConfig(role, "192.0.2.100", "7", "192.0.2.13", "192.0.2.12", "eth1", 24, 251, AUTH_PASS));
	}
}
