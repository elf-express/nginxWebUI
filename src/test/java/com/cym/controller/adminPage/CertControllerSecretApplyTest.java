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
import com.cym.service.CertService;
import com.cym.service.HaAppliedConf;
import com.cym.service.HaService;
import com.cym.service.SettingService;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.TimeExeUtils;

@EnabledOnOs(OS.LINUX)
class CertControllerSecretApplyTest {
	private final CertController controller = new CertController();
	private final PartialUpdateSqlHelper sql = new PartialUpdateSqlHelper();
	private final RecordingExecutor executor = new RecordingExecutor();

	private static class RecordingExecutor extends TimeExeUtils {
		List<String> arguments;
		List<String> environment;
		String output = "success";

		@Override
		public String execCMD(List<String> cmd, String[] envs, long timeout) {
			arguments = List.copyOf(cmd);
			environment = List.of(envs);
			return output;
		}
	}

	@BeforeEach
	void setUp() {
		HomeConfig config = new HomeConfig();
		config.home = "/certificate fixture/";
		config.acmeSh = config.home + ".acme.sh/acme.sh";
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		MessageUtils messages = TestMessages.load();
		ReflectUtil.setFieldValue(messages, "settingService", settings);
		CertService certService = new CertService();
		ReflectUtil.setFieldValue(certService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(certService, "homeConfig", config);
		controller.settingService = settings;
		controller.certService = certService;
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "homeConfig", config);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		controller.haService = new HaService();
		ReflectUtil.setFieldValue(controller.haService, "homeConfig", config);
		ReflectUtil.setFieldValue(controller.haService, "settingService", settings);
		controller.timeExeUtils = executor;
		controller.haAppliedConf = new HaAppliedConf() {
			@Override
			public String certFingerprint() {
				return null;
			}
		};
		controller.confController = new ConfController() {
			@Override
			public JsonResult reload(String path, String exe, String dir) {
				return renderSuccess();
			}
		};
		executor.output = "Your cert is in: /fixture/cert.pem\nYour cert key is in: /fixture/cert.key\n"
				+ "And the full-chain cert is in: /fixture/fullchain.pem\n";
	}

	private String insertAndBlankEdit() {
		Cert c = new Cert();
		c.setDomain("e576-apply.example.com");
		c.setType(0);
		c.setDnsType("cfToken");
		c.setCfToken("t1");
		c.setEncryption("ECC");
		sql.insert(c);
		Cert e = new Cert();
		e.setId(c.getId());
		e.setCfToken("");
		assertTrue(controller.addOver(e, null, null, null, null).isSuccess());
		assertEquals("t1", sql.findById(c.getId(), Cert.class).getCfToken());
		return c.getId();
	}

	@Test
	void issueUsesStoredTokenAfterBlankEdit() {
		String id = insertAndBlankEdit();
		assertTrue(controller.apply(id, "issue").isSuccess());
		assertTrue(executor.arguments.contains("--issue"));
		assertTrue(executor.arguments.contains("dns_cf"));
		assertTrue(executor.environment.contains("CF_Token=t1"));
	}

	@Test
	void renewUsesStoredTokenAfterBlankEdit() {
		String id = insertAndBlankEdit();
		assertTrue(controller.apply(id, "renew").isSuccess());
		assertTrue(executor.arguments.contains("--renew"));
		assertTrue(executor.environment.contains("CF_Token=t1"));
	}
}
