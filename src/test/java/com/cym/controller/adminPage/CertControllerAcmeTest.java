package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;

import cn.hutool.core.util.ReflectUtil;
import com.cym.config.HomeConfig;
import com.cym.model.Cert;
import com.cym.service.HaAppliedConf;
import com.cym.service.HaService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.TimeExeUtils;

@EnabledOnOs(OS.LINUX)
class CertControllerAcmeTest {
	private final CertController controller = new CertController();
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final Cert cert = new Cert();
	private final MessageUtils messages = TestMessages.load();
	private final RecordingExecutor executor = new RecordingExecutor();

	private static class RecordingExecutor extends TimeExeUtils {
		List<String> arguments;
		List<String> environment;
		long timeout;
		int calls;
		boolean fail;
		String output = "private output";

		@Override
		public String execCMD(List<String> cmd, String[] envs, long timeout) {
			arguments = List.copyOf(cmd);
			environment = List.of(envs);
			this.timeout = timeout;
			calls++;
			if (fail) throw new IllegalStateException("private output");
			return output;
		}
	}

	@BeforeEach
	void setUp() {
		HomeConfig config = new HomeConfig();
		config.home = "/certificate fixture/";
		config.acmeSh = config.home + ".acme.sh/acme.sh";
		controller.settingService = new SettingService();
		ReflectUtil.setFieldValue(controller.settingService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(messages, "settingService", controller.settingService);
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "homeConfig", config);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		controller.haService = new HaService();
		ReflectUtil.setFieldValue(controller.haService, "homeConfig", config);
		ReflectUtil.setFieldValue(controller.haService, "settingService", controller.settingService);
		controller.timeExeUtils = executor;
		controller.haAppliedConf = new HaAppliedConf() {
			@Override
			public String certFingerprint() {
				return null;
			}
		};
		cert.setDomain("first.example,*.second.example");
		cert.setType(0);
		cert.setDnsType("cfToken");
		cert.setCfToken("fixture=value");
		cert.setEncryption("ECC");
		sql.insert(cert);
	}

	private void error(String id, String action, String key) {
		JsonResult result = controller.apply(id, action);
		assertFalse(result.isSuccess());
		assertEquals(messages.get(key), result.getMsg());
	}

	@Test
	void rejectsInvalidRecordOrOperationBeforeExecution() {
		error("missing", "issue", "commonStr.error");
		error(cert.getId(), "unknown", "commonStr.error");
		for (int type : List.of(1, 3)) {
			cert.setType(type);
			error(cert.getId(), "issue", "commonStr.error");
		}
		cert.setType(0);
		cert.setDomain("first.example,invalid_domain");
		for (String action : List.of("issue", "renew")) {
			error(cert.getId(), action, "certStr.domainPathInvalid");
		}
		assertEquals(0, executor.calls);
	}

	@Test
	void issueAndRenewPreserveArgumentBoundariesAndSecrets() {
		error(cert.getId(), "issue", "certStr.applyFail");
		assertEquals(List.of("sh", "/certificate fixture/.acme.sh/acme.sh", "--issue", "--dns", "dns_cf",
				"-d", "first.example", "-d", "*.second.example", "--keylength", "ec-256", "--server", "letsencrypt"), executor.arguments);
		assertTrue(executor.environment.contains("CF_Token=fixture=value"));
		assertEquals(180_000, executor.timeout);
		error(cert.getId(), "renew", "certStr.applyFail");
		assertEquals(List.of("sh", "/certificate fixture/.acme.sh/acme.sh", "--renew", "--force", "--ecc",
				"-d", "first.example"), executor.arguments);
	}

	@Test
	void acmeDnsIssueUsesConfiguredEnvironmentAndRsaKeyLength() {
		cert.setType(2);
		cert.setEncryption("RSA");
		error(cert.getId(), "issue", "certStr.error6");
		assertEquals(0, executor.calls);
		controller.settingService.set("fulldomain", "assigned.example");
		controller.settingService.set("password", "acme=fixture");
		error(cert.getId(), "issue", "certStr.applyFail");
		assertEquals(List.of("sh", "/certificate fixture/.acme.sh/acme.sh", "--issue", "--dns", "dns_acmedns",
				"-d", "first.example", "-d", "*.second.example", "--keylength", "2048", "--server", "letsencrypt"), executor.arguments);
		assertTrue(executor.environment.contains("ACMEDNS_PASSWORD=acme=fixture"));
	}

	@Test
	void successfulRenewalSavesPathsAndReloadsOnce() {
		int[] reloads = {0};
		controller.confController = new ConfController() {
			@Override public JsonResult reload(String path, String exe, String dir) {
				reloads[0]++;
				return renderSuccess();
			}
		};
		executor.output = "Your cert is in: /fixture/cert.pem\nYour cert key is in: /fixture/cert.key\n"
				+ "And the full-chain cert is in: /fixture/fullchain.pem\n";
		assertTrue(controller.apply(cert.getId(), "issue").isSuccess());
		assertEquals(0, reloads[0]);
		assertTrue(controller.apply(cert.getId(), "renew").isSuccess());
		assertEquals(1, reloads[0]);
		assertEquals("/fixture/fullchain.pem", cert.getPem());
		assertEquals("/fixture/cert.key", cert.getKey());
		assertNotNull(cert.getMakeTime());
	}

	@Test
	void executorFailureAllowsAnotherAttempt() {
		executor.fail = true;
		error(cert.getId(), "issue", "commonStr.error");
		executor.fail = false;
		error(cert.getId(), "issue", "certStr.applyFail");
		assertEquals(2, executor.calls);
	}
}
