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
import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.service.AsycPackWriteException;
import com.cym.service.ConfService;
import com.cym.service.HaSyncService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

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
		InMemorySqlHelper db = new InMemorySqlHelper();
		SettingService syncSettings = new SettingService();
		ReflectUtil.setFieldValue(syncSettings, "sqlHelper", db);
		HaSyncService haSyncService = new HaSyncService();
		ReflectUtil.setFieldValue(haSyncService, "sqlHelper", db);
		ReflectUtil.setFieldValue(haSyncService, "settingService", syncSettings);
		ReflectUtil.setFieldValue(controller, "haSyncService", haSyncService);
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
		rejected("{\"serverList\":[null],\"locationList\":[]}", messages.get("exportStr.packFileInvalid")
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

	// ---- E-644: server and location rows ----

	private static final String SERVER = "{\"id\":\"1001\",\"serverName\":\"a.test\",\"listen\":\"80\"}";
	private static final String LOCATION = "{\"id\":\"2001\",\"serverId\":\"1001\",\"path\":\"/\",\"value\":\"http://10.0.0.1:80\"}";
	private static final String INJECTED = SERVER.replace("a.test", "a.test; error_log /tmp/x");
	private static final String BROKEN_PORT = "{\"id\":\"1001\",\"proxyType\":0,\"listen\":\"443\",\"ssl\":1,\"rewrite\":1,\"rewriteListen\":\"65536\"}";
	private static final String BROKEN_HOST = "{\"id\":\"1001\",\"listen\":\"443\",\"ssl\":1,\"rewrite\":1,\"rewriteListen\":\"a$b:80\"}";

	private static String pack(String servers, String locations) {
		return "{\"basicList\":[],\"serverList\":[" + servers + "],\"locationList\":[" + locations + "]}";
	}

	private void rejectedRow(String json, String list, int index, String field) {
		rejected(json, messages.get("exportStr.packServerInvalid").replace("{0}", list)
				.replace("{1}", String.valueOf(index)).replace("{2}", field));
	}

	private AsycPack accepted(String json) {
		int before = writes;
		JsonResult<?> result = controller.setAsycPack(json, "admin");
		assertTrue(result.isSuccess(), json + " " + result.getMsg());
		assertEquals(before + 1, writes);
		return written;
	}

	@Test
	void rejectsInvalidServerAndLocationRowsBeforeWriting() {
		String badPath = LOCATION.replace("\"/\"", "\"/ { return 200 x; } location /b\"");
		rejectedRow(pack(INJECTED, LOCATION), "serverList", 1, "serverName");
		assertFalse(controller.setAsycPack(pack(INJECTED, LOCATION), "admin").getMsg().contains("error_log"));
		rejectedRow(pack(SERVER, badPath), "locationList", 1, "path");
		rejectedRow(pack(INJECTED, badPath), "serverList", 1, "serverName");
		rejectedRow(pack(BROKEN_HOST, ""), "serverList", 1, "rewriteListen");
	}

	@Test
	void rejectsIncompleteStructureAndAliasesBeforeWriting() {
		String list = messages.get("exportStr.packServerListInvalid");
		rejected("{\"serverList\":[" + SERVER + "]}", list.replace("{0}", "locationList"));
		rejected("{\"serverList\":{\"id\":\"1\"}}", list.replace("{0}", "serverList"));
		rejected("{\"server_list\":[],\"locationList\":[]}", list.replace("{0}", "serverList"));
		rejectedRow(pack("1", ""), "serverList", 1, "id");
		rejectedRow(pack(SERVER, LOCATION.replace("}", ",\"return_url\":\"x\"}")), "locationList", 1, "returnUrl");
	}

	@Test
	void idIsCheckedEvenWithoutRelocation() {
		rejectedRow(pack(SERVER + "," + SERVER.replace("1001", "../1"), ""), "serverList", 2, "id");
	}

	@Test
	void rejectionOrderIsUpstreamThenFilePathThenServer() {
		String server = "\"serverList\":[" + INJECTED + "],\"locationList\":[]";
		String password = "\"passwordList\":[{\"name\":\"../x\"}]";
		rejected("{" + server + "," + password + ",\"upstreamList\":[],\"upstreamServerList\":[{\"server\":\"api\",\"port\":0}]}",
				messages.get("exportStr.packUpstreamInvalid").replace("{0}", "upstreamServerList")
						.replace("{1}", "1").replace("{2}", "port"));
		rejected("{" + server + "," + password + "}", messages.get("exportStr.packFileInvalid")
				.replace("{0}", "passwordList").replace("{1}", "1").replace("{2}", "name"));
		rejectedRow("{" + server + "}", "serverList", 1, "serverName");
	}

	@Test
	void writesTidiedValues() {
		AsycPack pack = accepted(pack(SERVER.replace("a.test", "a.test;"), LOCATION.replace(":80\"", ":80;\"")));
		assertEquals("a.test", pack.getServerList().get(0).getServerName());
		Location location = pack.getLocationList().get(0);
		assertEquals("http://10.0.0.1:80", location.getValue());
	}

	@Test
	void writesCleanPackUnchanged() {
		String input = pack(SERVER, LOCATION);
		String bound = JSONUtil.toJsonStr(JSONUtil.toBean(JSONUtil.parseObj(input), AsycPack.class));
		assertEquals(bound, JSONUtil.toJsonStr(accepted(input)));
	}

	@Test
	void acceptsFourServersWithAnyPortFormat() {
		String[] listens = { "abc", "80,", "0-10", "1-5000" };
		String rows = java.util.Arrays.stream(listens).map(listen -> SERVER.replace("\"80\"", "\"" + listen + "\""))
				.collect(java.util.stream.Collectors.joining(","));
		assertEquals(java.util.List.of(listens), accepted(pack(rows, "")).getServerList().stream().map(Server::getListen).toList());
	}

	@Test
	void acceptsBrokenRewritePort() {
		assertEquals("65536", accepted(pack(BROKEN_PORT, "")).getServerList().get(0).getRewriteListen());
		assertEquals("a$b:80", accepted(pack(BROKEN_HOST.replace("\"rewrite\":1", "\"rewrite\":0"), "")).getServerList().get(0)
				.getRewriteListen());
	}
}
