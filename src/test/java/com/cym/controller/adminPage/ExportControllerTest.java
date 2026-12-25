package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.AsycPack;
import com.cym.model.Admin;
import com.cym.service.AsycPackWriteException;
import com.cym.service.ConfService;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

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

		@Override
		public void setAsycPack(AsycPack pack) {
			count++;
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
						default -> key;
					};
				}
			};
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
		JsonResult<?> result = (JsonResult<?>) controller.importContent(input, true);
		assertFalse(result.isSuccess());
		assertEquals(message, result.getMsg());
		String html = (String) controller.importContent(input, false);
		assertFalse(html.contains("</script><b>"));
		assertEquals("<script>window.parent.finisheUpload(\"" + message.replace("<", "\\u003c") + "\");</script>", html);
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
				{"serverList":[{"id":"ok1"},{"id":"../1","pem":"/etc/x.pem","pemStr":"PEM"}]}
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
		assertFailure("{\"serverList\":[null]}", "file serverList 1 id");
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
	void jsonReportsParsingAndBindingErrorsWhileLegacyPropagatesThem() {
		for (String input : new String[] { "[]", "{\"basicList\":\"x\"}" }) {
			JsonResult<?> result = (JsonResult<?>) controller.importContent(input, true);
			assertFalse(result.isSuccess());
			assertEquals("commonStr.errorInfo", result.getMsg());
			assertThrows(RuntimeException.class, () -> controller.importContent(input, false));
		}
		assertEquals(0, writes.count);
	}

	@Test
	void reportsWriteSegmentInBothModes() {
		writes.fail = true;
		assertFailure("{}", "failed streamList");
		assertEquals(2, writes.count);
	}

	@Test
	void preservesSuccessfulResponses() {
		JsonResult<?> result = (JsonResult<?>) controller.importContent("{}", true);
		assertTrue(result.isSuccess());
		assertEquals("200", result.getStatus());
		assertEquals("<script>window.parent.finisheUpload();</script> ", controller.importContent("{}", false));
		assertEquals(2, writes.count);
	}
}
