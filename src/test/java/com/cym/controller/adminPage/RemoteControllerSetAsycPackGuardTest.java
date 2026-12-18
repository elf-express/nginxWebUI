package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Path;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.ext.AsycPack;
import com.cym.model.Admin;
import com.cym.service.AsycPackWriteException;
import com.cym.service.ConfService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

class RemoteControllerSetAsycPackGuardTest {
	private final RemoteController controller = new RemoteController();
	private final MessageUtils messages = TestMessages.load();
	private int writes;
	private AsycPack written;
	private AsycPackWriteException failure;

	@BeforeEach
	void setUp(@TempDir Path home) {
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home.toString().replace('\\', '/') + "/";
		ReflectUtil.setFieldValue(controller, "homeConfig", homeConfig);
		Admin admin = new Admin();
		admin.setName("admin");
		admin.setType(0);
		ContextHolder.currentSet(new FakeContext("/adminPage/remote/setAsycPack").session("admin", admin));
		messages.setSettingService(new SettingService() {
			@Override
			public String get(String key) {
				return "en_US";
			}
		});
		ReflectUtil.setFieldValue(controller, "m", messages);
		ReflectUtil.setFieldValue(controller, "confService", new ConfService() {
			@Override
			public void setAsycPack(AsycPack pack) {
				writes++;
				if (failure != null) throw failure;
				written = pack;
			}
		});
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private void rejected(String json, String expected) {
		JsonResult<?> result = controller.setAsycPack(json, "admin");
		assertFalse(result.isSuccess());
		assertEquals(expected, result.getMsg());
		assertEquals(0, writes);
	}

	@Test
	void rejectsMissingAndUnparseablePackagesBeforeWriting() {
		for (String json : new String[] { null, "", " \t", "[]", "{\"basicList\":\"x\"}" }) {
			rejected(json, messages.get("commonStr.errorInfo"));
		}
	}

	@Test
	void rejectsMalformedListsAndAliasBeforeWriting() {
		String expected = messages.get("exportStr.packUpstreamListInvalid");
		rejected("{\"upstream_list\":[]}", expected.replace("{0}", "upstreamList"));
		rejected("{\"upstreamList\":[]}", expected.replace("{0}", "upstreamServerList"));
	}

	@Test
	void rejectsMalformedRowBeforeWriting() {
		rejected("{\"upstreamList\":[],\"upstreamServerList\":[1]}", messages.get("exportStr.packUpstreamInvalid")
				.replace("{0}", "upstreamServerList").replace("{1}", "1").replace("{2}", "port"));
	}

	@Test
	void rejectsInvalidBeanBeforeWriting() {
		rejected("{\"upstreamList\":[],\"upstreamServerList\":[{\"server\":\"api\",\"port\":0}]}",
				messages.get("exportStr.packUpstreamInvalid").replace("{0}", "upstreamServerList")
						.replace("{1}", "1").replace("{2}", "port"));
	}

	@Test
	void rejectsInvalidPasswordNameBeforeWriting() {
		rejected("{\"passwordList\":[{\"name\":\"../x\"}]}", messages.get("exportStr.packFileInvalid")
				.replace("{0}", "passwordList").replace("{1}", "1").replace("{2}", "name"));
	}

	@Test
	void rejectsNullPasswordRowBeforeWriting() {
		rejected("{\"passwordList\":[null]}", messages.get("exportStr.packFileInvalid")
				.replace("{0}", "passwordList").replace("{1}", "1").replace("{2}", "name"));
	}

	@Test
	void rejectsNullServerRowBeforeWriting() {
		rejected("{\"serverList\":[null]}", messages.get("exportStr.packFileInvalid")
				.replace("{0}", "serverList").replace("{1}", "1").replace("{2}", "id"));
	}

	@Test
	void reportsWriteFailureWithoutRetrying() {
		failure = new AsycPackWriteException("certList", new RuntimeException("private"));
		JsonResult<?> result = controller.setAsycPack("{\"certList\":[]}", "admin");
		assertFalse(result.isSuccess());
		assertEquals(messages.get("exportStr.packWriteFail").replace("{0}", "certList"), result.getMsg());
		assertEquals(1, writes);
	}

	@Test
	void writesNormalizedPackageOnce() {
		assertTrue(controller.setAsycPack("{\"upstreamList\":[],\"upstreamServerList\":[{\"server\":\"api\",\"port\":80,\"status\":\"\"}]}", "admin").isSuccess());
		assertEquals(1, writes);
		assertEquals("none", written.getUpstreamServerList().get(0).getStatus());
	}
}
