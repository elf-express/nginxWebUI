package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.model.Setting;
import com.cym.service.SettingService;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

class ConfControllerCmdTypeTest {
	@TempDir Path dir;
	Map<String, Setting> rows = new HashMap<>();
	List<String> reads = new ArrayList<>();
	List<String> writes = new ArrayList<>();
	String ran;
	String expectedCmd;
	MessageUtils messages = TestMessages.load();
	ConfController controller = new ConfController() {
		@Override
		JsonResult execRealCmd(String cmd) {
			ran = cmd;
			return renderSuccess("ran:" + cmd);
		}
	};

	void store(String query, String key, String value) {
		Setting s = new Setting();
		s.setKey(key);
		s.setValue(value);
		rows.put(query, s);
	}

	@BeforeEach
	void setUp() throws Exception {
		Path conf = Files.writeString(dir.resolve("nginx.conf"), "events {}");
		store("nginxExe", "nginxExe", "nginx");
		store("nginxPath", "nginxPath", conf.toString());
		expectedCmd = "nginx -c " + conf;
		SettingService settings = new SettingService() {
			@Override public Setting findSetting(String key) { return rows.get(key); }
			@Override public String get(String key) {
				reads.add(key);
				Setting row = findSetting(key);
				return row == null ? null : row.getValue();
			}
			@Override public void set(String key, String value) {
				writes.add(key + "=" + value);
			}
		};
		messages.setSettingService(settings);
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "settingService", settings);
	}

	@Test void getKeyAndSetKeyRemoved() {
		List<String> names = Arrays.stream(ConfController.class.getDeclaredMethods()).map(m -> m.getName()).toList();
		for (String key : List.of("getKey", "setKey", "isSecret" + "Setting", "isMail" + "Setting")) {
			assertFalse(names.contains(key), key);
		}
	}

	@Test void getLastCmdReturnsStoredCmd() {
		store("cmdStart", "cmdStart", "startNormal");
		store("cmdStop", "cmdStop", "pkill nginx");
		assertEquals("startNormal", controller.getLastCmd("cmdStart").getObj());
		assertEquals("pkill nginx", controller.getLastCmd("cmdStop").getObj());
	}

	@Test void getLastCmdOutsideWhitelistIsNull() {
		for (String key : Arrays.asList("mail_pass", "ai.apiKey", "sso_clientSecret", "password", "nginxPath",
				"cmdstart", " cmdStart", " ", "ma\u00edl_pass", "", null)) {
			store(key, key, "fixture");
			JsonResult r = controller.getLastCmd(key);
			assertTrue(r.isSuccess());
			assertNull(r.getObj(), key);
		}
	}

	@Test void getLastCmdRowKeyDiffersIsNull() {
		store("cmdStart", "CMDSTART", "startNormal");
		assertNull(controller.getLastCmd("cmdStart").getObj());
	}

	@Test void runCmdWritesWhenExecutable() {
		controller.runCmd("startNormal", "cmdStart");
		assertEquals(List.of("cmdStart=startNormal"), writes);
		assertEquals(expectedCmd, ran);
	}

	@Test void runCmdNotExecutableNotWritten() {
		assertEquals(messages.get("confStr.notAvailableCmd"), controller.runCmd("unsupported", "cmdStart").getObj());
		assertTrue(writes.isEmpty());
		assertNull(ran);
	}

	@Test void runCmdNullCmdIsNotAvailable() {
		for (String cmd : Arrays.asList(null, "")) {
			assertEquals(messages.get("confStr.notAvailableCmd"), controller.runCmd(cmd, "cmdStart").getObj());
			assertTrue(writes.isEmpty());
			assertNull(ran);
		}
	}

	@Test void runCmdInvalidTypeFailsClosed() {
		for (String type : List.of("nginxExe", "nginxPath", "mail_host", "lang", "ai.baseUrl", "cmdstart", " ")) {
			JsonResult r = controller.runCmd("startNormal", type);
			assertFalse(r.isSuccess(), type);
			assertEquals(messages.get("confStr.cmdTypeInvalid"), r.getMsg());
			assertFalse(reads.contains("nginxExe"));
			assertFalse(reads.contains("nginxDir"));
			assertTrue(writes.isEmpty());
			assertNull(ran);
		}
	}

	@Test void runCmdWithoutTypeUnchanged() {
		for (String type : Arrays.asList("", null)) {
			ran = null;
			controller.runCmd("startNormal", type);
			assertEquals(expectedCmd, ran);
			assertTrue(writes.isEmpty());
		}
	}

	@Test void runCmdRowKeyDiffersExecutesWithoutWriting() {
		store("cmdStart", "CMDSTART", "fixture");
		controller.runCmd("startNormal", "cmdStart");
		assertTrue(writes.isEmpty());
		assertEquals(expectedCmd, ran);
	}
}
