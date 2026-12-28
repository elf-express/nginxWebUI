package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.UploadedFile;

import com.cym.config.HomeConfig;
import com.cym.ext.AsycPack;
import com.cym.model.Admin;
import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.service.AsycPackWriteException;
import com.cym.service.ConfService;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

class ExportControllerTest {
	@Test
	void parseImportRejectsEmpty() {
		assertThrows(IllegalArgumentException.class, () -> ExportController.parseImport(""));
		assertThrows(IllegalArgumentException.class, () -> ExportController.parseImport("   "));
	}

	@Test
	void parseImportRejectsNonJson() {
		for (String value : new String[] { "\u0089PNG", "null", "[]", "{\"basicList\":[] garbage}", "{}{}" }) {
			assertThrows(IllegalArgumentException.class, () -> ExportController.parseImport(value), value);
		}
	}

	@Test
	void parseImportStripsBom() {
		assertTrue(ExportController.parseImport("\uFEFF{\"basicList\":[]}").getJSONArray("basicList").isEmpty());
	}

	@Test
	void superAdminNeedsTypeZero() {
		assertFalse(ExportController.isSuperAdmin(null));
		Admin limited = new Admin();
		limited.setType(1);
		assertFalse(ExportController.isSuperAdmin(limited));
		assertFalse(ExportController.isSuperAdmin(new Admin()));
		Admin root = new Admin();
		root.setType(0);
		assertTrue(ExportController.isSuperAdmin(root));
	}

	private static class Writes extends ConfService {
		int count;
		boolean fail;
		AsycPack written;

		@Override
		public void setAsycPack(AsycPack pack) {
			count++;
			written = pack;
			if (fail) {
				throw new AsycPackWriteException("streamList", new RuntimeException("internal"));
			}
		}
	}

	private final Writes writes = new Writes();
	private final ExportController controller = new ExportController() {
		{
			confService = writes;
			m = new MessageUtils() {
				@Override
				public String get(String key) {
					return switch (key) {
						case "exportStr.packUpstreamInvalid" -> "</script><b>{0} {1} {2}";
						case "exportStr.packUpstreamListInvalid" -> "missing {0}";
						case "exportStr.packWriteFail" -> "failed {0}";
						case "exportStr.packFileInvalid" -> "file {0} {1} {2}";
						case "exportStr.packServerInvalid" -> "server {0} {1} {2}";
						case "exportStr.packServerListInvalid" -> "server list {0}";
						default -> key;
					};
				}
			};
		}

		@Override
		public Admin getAdmin() {
			Admin root = new Admin();
			root.setType(0);
			return root;
		}
	};

	private Path homeDir;

	@BeforeEach
	void injectHome(@TempDir Path home) {
		homeDir = home;
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home.toString().replace('\\', '/') + "/";
		ReflectUtil.setFieldValue(controller, "homeConfig", homeConfig);
	}

	private void assertFailure(String input, String message) {
		JsonResult<?> result = controller.importContent(input);
		assertFalse(result.isSuccess());
		assertEquals(message, result.getMsg());
	}

	@Test
	void nonJsonFormatIsRejectedBeforeReadingTheFile() throws IOException {
		byte[] content = "{\"basicList\":[]}".getBytes(StandardCharsets.UTF_8);
		for (String format : new String[] { null, "xml" }) {
			UploadedFile file = new UploadedFile("application/json", content.length, new ByteArrayInputStream(content), "backup.json", "json");
			JsonResult<?> result = controller.dataImport(file, format);
			assertFalse(result.isSuccess(), "format=" + format);
			assertEquals("commonStr.errorInfo", result.getMsg(), "format=" + format);
		}
		assertEquals(0, writes.count);
		// 讀檔前會先建暫存目錄，目錄不存在就代表沒讀
		assertFalse(Files.exists(homeDir.resolve("temp")));
	}

	@Test
	void rejectsInvalidRawAndBeanValuesAndAliasesBeforeWriting() {
		assertFailure("""
				{"basicList":[],"upstreamList":[{"name":"api"}],"upstreamServerList":[
				{"server":"10.0.0.1","port":80},{"server":"10.0.0.2","port":"80abc"}]}
				""", "</script><b>upstreamServerList 2 port");
		assertFailure("""
				{"upstreamList":[{"name":"bad {}"}],"upstreamServerList":[]}
				""", "</script><b>upstreamList 1 name");
		assertFailure("{\"upstream_list\":[]}", "missing upstreamList");
		assertEquals(0, writes.count);
	}

	@Test
	void rejectsInvalidPasswordNameBeforeWriting() {
		assertFailure("{\"passwordList\":[{\"name\":\"../x\"}]}", "file passwordList 1 name");
		assertEquals(0, writes.count);
	}

	@Test
	void rejectsPasswordTargetSymlinkBeforeWriting(@TempDir Path outside) throws java.io.IOException {
		Path target = java.nio.file.Files.writeString(outside.resolve("t"), "old");
		java.nio.file.Files.createDirectories(homeDir.resolve("password"));
		try {
			java.nio.file.Files.createSymbolicLink(homeDir.resolve("password/u1"), target);
		} catch (UnsupportedOperationException | java.io.IOException e) {
			org.junit.jupiter.api.Assumptions.abort("symbolic links unavailable: " + e);
		}

		assertFailure("{\"passwordList\":[{\"name\":\"u1\",\"pathStr\":\"u1:abc\"}]}", "file passwordList 1 name");

		assertEquals(0, writes.count);
		assertEquals("old", java.nio.file.Files.readString(target));
	}

	@Test
	void rejectsRelocatedServerWithInvalidIdBeforeWriting() {
		assertFailure("""
				{"serverList":[{"id":"ok1"},{"id":"../1","pem":"/etc/x.pem","pemStr":"PEM"}],"locationList":[]}
				""", "file serverList 2 id");
		assertEquals(0, writes.count);
	}

	@Test
	void rejectsNullPasswordRowBeforeWriting() {
		assertFailure("{\"passwordList\":[null]}", "file passwordList 1 name");
		assertEquals(0, writes.count);
	}

	@Test
	void rejectsNullServerRowBeforeWriting() {
		assertFailure("{\"serverList\":[null],\"locationList\":[]}", "file serverList 1 id");
		assertEquals(0, writes.count);
	}

	@Test
	void upstreamRejectionComesBeforeFileRejection() {
		assertFailure("""
				{"upstreamList":[{"name":"bad {}"}],"upstreamServerList":[],
				"passwordList":[{"name":"../x"}]}
				""", "</script><b>upstreamList 1 name");
		assertEquals(0, writes.count);
	}

	@Test
	void jsonReportsParsingAndBindingErrors() {
		for (String input : new String[] { "[]", "{\"basicList\":\"x\"}" }) {
			JsonResult<?> result = controller.importContent(input);
			assertFalse(result.isSuccess());
			assertEquals("commonStr.errorInfo", result.getMsg());
		}
		assertEquals(0, writes.count);
	}

	@Test
	void reportsWriteSegment() {
		writes.fail = true;
		assertFailure("{}", "failed streamList");
		assertEquals(1, writes.count);
	}

	@Test
	void preservesSuccessfulResponses() {
		JsonResult<?> result = controller.importContent("{}");
		assertTrue(result.isSuccess());
		assertEquals("200", result.getStatus());
		assertEquals(1, writes.count);
	}

	// ---- E-644: server and location rows ----

	private static final String SERVER = "{\"id\":\"1001\",\"serverName\":\"a.test\",\"listen\":\"80\"}";
	private static final String LOCATION = "{\"id\":\"2001\",\"serverId\":\"1001\",\"path\":\"/\",\"value\":\"http://10.0.0.1:80\"}";
	private static final String INJECTED = SERVER.replace("a.test", "a.test; error_log /tmp/x");

	private static String pack(String servers, String locations) {
		return "{\"basicList\":[],\"serverList\":[" + servers + "],\"locationList\":[" + locations + "]}";
	}

	private void rejected(String input, String message) {
		assertFailure(input, message);
		assertEquals(0, writes.count, input);
	}

	/** Accepted; returns what the writer received. */
	private AsycPack written(String input) {
		int before = writes.count;
		JsonResult<?> result = controller.importContent(input);
		assertTrue(result.isSuccess(), input + " " + result.getMsg());
		assertEquals(before + 1, writes.count);
		return writes.written;
	}

	@Test
	void rejectsInvalidServerAndLocationRowsBeforeWriting() {
		String badPath = LOCATION.replace("\"/\"", "\"/ { return 200 x; } location /b\"");
		rejected(pack(INJECTED, LOCATION), "server serverList 1 serverName");
		rejected(pack(SERVER, badPath), "server locationList 1 path");
		rejected(pack(INJECTED, badPath), "server serverList 1 serverName");
		rejected(pack(SERVER, LOCATION.replace("}", ",\"descr\":\"a\\u0000\"}")), "server locationList 1 descr");
		rejected(pack(SERVER, LOCATION.replace("\"path\":\"/\",", "")), "server locationList 1 path");
	}

	@Test
	void rejectsIncompleteStructureAndAliasesBeforeWriting() {
		rejected("{\"basicList\":[],\"serverList\":[" + SERVER + "]}", "server list locationList");
		rejected("{\"serverList\":\"\",\"locationList\":[]}", "server list serverList");
		rejected("{\"server_list\":[{\"id\":\"9\",\"listen\":\"81\"}],\"locationList\":[]}", "server list serverList");
		rejected(pack(SERVER + ",\"\"", ""), "server serverList 2 id");
		rejected(pack(SERVER, "null"), "server locationList 1 path");
		rejected(pack(SERVER.replace("serverName", "server_name"), ""), "server serverList 1 serverName");
		rejected(pack(SERVER, LOCATION.replace("}", ",\"return_url\":\"https://b.test/\"}")), "server locationList 1 returnUrl");
	}

	@Test
	void idIsCheckedEvenWithoutRelocation() {
		String bad = "{\"id\":\"../1\",\"listen\":\"80\",\"pem\":\"/tmp/a.pem\",\"pemStr\":\"\"}";
		rejected(pack(SERVER + "," + bad, ""), "server serverList 2 id");
		assertNull(written(pack(SERVER + "," + bad.replace("\"id\":\"../1\",", ""), "")).getServerList().get(1).getId());
	}

	@Test
	void oldBackupIsAcceptedOnceTheBadValueIsCorrected() {
		rejected(pack(INJECTED, LOCATION), "server serverList 1 serverName");
		assertEquals("a.test", written(pack(INJECTED.replace("; error_log /tmp/x", ""), LOCATION)).getServerList().get(0).getServerName());
	}

	@Test
	void rejectionOrderIsUpstreamThenFilePathThenServer() {
		String server = "\"serverList\":[" + INJECTED + "],\"locationList\":[]";
		String password = "\"passwordList\":[{\"name\":\"../x\"}]";
		String upstream = "\"upstreamList\":[{\"name\":\"bad {}\"}],\"upstreamServerList\":[]";
		rejected("{" + server + "," + password + "," + upstream + "}", "</script><b>upstreamList 1 name");
		rejected("{" + server + "," + password + "}", "file passwordList 1 name");
		rejected("{" + server + "}", "server serverList 1 serverName");
		// raw structure: upstream first, and both before the bean checks
		rejected("{\"serverList\":5,\"upstream_list\":[]}", "missing upstreamList");
		rejected("{\"serverList\":[],\"upstreamList\":[{\"name\":\"bad {}\"}],\"upstreamServerList\":[]}", "server list locationList");
	}

	@Test
	void writesTidiedValues() {
		AsycPack pack = written(pack(SERVER.replace("a.test", "a.test;").replace("\"80\"", "\" 0.0.0.0:80\""),
				LOCATION.replace(":80\"", ":80;\",\"returnUrl\":\"https://b.test/ \",\"descr\":\"   \"")));
		Server server = pack.getServerList().get(0);
		Location location = pack.getLocationList().get(0);
		assertEquals("a.test", server.getServerName());
		assertEquals("0.0.0.0:80", server.getListen());
		assertEquals("http://10.0.0.1:80", location.getValue());
		assertEquals("https://b.test/", location.getReturnUrl());
		assertEquals("", location.getDescr());
	}

	@Test
	void writesCleanPackUnchanged() {
		String input = pack(SERVER, LOCATION).replace("{\"basicList\"", """
				{"templateList":[],"paramList":[{"serverId":"1001","name":"error_log","value":"/tmp/x"}],"basicList\"""");
		String bound = JSONUtil.toJsonStr(JSONUtil.toBean(JSONUtil.parseObj(input), AsycPack.class));
		assertEquals(bound, JSONUtil.toJsonStr(written(input)));
	}

	@Test
	void acceptsFourServersWithAnyPortFormat() {
		String[] listens = { "abc", "80,", "0-10", "1-5000" };
		String rows = java.util.Arrays.stream(listens).map(listen -> SERVER.replace("\"80\"", "\"" + listen + "\""))
				.collect(java.util.stream.Collectors.joining(","));
		assertEquals(java.util.List.of(listens), written(pack(rows, "")).getServerList().stream().map(Server::getListen).toList());
	}
}
