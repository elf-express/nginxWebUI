package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.*;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.model.Server;
import com.cym.service.ServerCertFiles;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.service.UploadTicketService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.PemFixtures;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-630：對外 API 的 pem／key 只接受指向既有檔案的路徑，不接受上傳代號。 */
class ServerApiControllerCertPathTest {
	@TempDir Path tmp;
	private final UploadTicketService tickets = new UploadTicketService();
	private InMemorySqlHelper sql;
	private MessageUtils m;
	private ServerApiController controller;

	@BeforeEach
	void setUp() throws IOException {
		Path up = Files.createDirectory(tmp.resolve("up"));
		ReflectUtil.setFieldValue(tickets, "tmpRoot", up.toFile());
		HomeConfig config = new HomeConfig();
		config.home = tmp.resolve("home") + "/";
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		ServerService servers = new ServerService();
		ReflectUtil.setFieldValue(servers, "sqlHelper", sql);
		ServerCertFiles files = new ServerCertFiles();
		ReflectUtil.setFieldValue(files, "uploadTicketService", tickets);
		ReflectUtil.setFieldValue(files, "homeConfig", config);
		controller = new ServerApiController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "serverService", servers);
		ReflectUtil.setFieldValue(controller, "serverCertFiles", files);
	}

	private String ticket(String name, String content) throws IOException {
		File file = tickets.allocate(name);
		Files.writeString(file.toPath(), content, StandardCharsets.ISO_8859_1);
		String path = file.getPath().replace('\\', '/');
		tickets.issue(path);
		return path;
	}

	private static Server request(String id, String pem, String key) {
		Server server = new Server();
		server.setId(id);
		server.setProxyType(0);
		server.setListen("80");
		server.setPem(pem);
		server.setKey(key);
		return server;
	}

	private Path hello() throws IOException {
		return Files.writeString(tmp.resolve("hello.pem"), "hello");
	}

	private void assertRejected(String key, JsonResult<?> r) {
		assertFalse(r.isSuccess());
		assertEquals(m.get(key), r.getMsg());
	}

	@Test
	void ticketShapedPathIsAlwaysRejected() throws IOException {
		String t = ticket("a.pem", PemFixtures.certificatePem());

		assertRejected("certStr.uploadInvalid", controller.insertOrUpdate(request(null, t, null)));

		assertTrue(tickets.isValid(t));
		assertTrue(Files.exists(Path.of(t)));
		assertEquals(0L, sql.findAllCount(Server.class));

		// 資料庫現值就是代號形狀的路徑、原樣送回，同樣被拒
		Server stored = request(null, t, null);
		String id = sql.insertOrUpdate(stored);
		Server again = new Server();
		again.setId(id);
		again.setPem(t);
		assertRejected("certStr.uploadInvalid", controller.insertOrUpdate(again));
	}

	@Test
	void tmpPathThatIsNotTicketShapedIsAccepted() throws IOException {
		Path dir = Files.createDirectories(tmp.resolve("up/e596"));
		String pem = Files.writeString(dir.resolve("a.pem"), PemFixtures.certificatePem()).toString();

		JsonResult<?> r = controller.insertOrUpdate(request(null, pem, null));

		assertTrue(r.isSuccess(), r.getMsg());
		assertEquals(pem, sql.findAll(Server.class).get(0).getPem());
	}

	@Test
	void existingFileMustBePem() throws IOException {
		assertRejected("serverStr.certFileInvalid", controller.insertOrUpdate(request(null, hello().toString(), null)));
		Path dir = Files.createDirectory(tmp.resolve("adir"));
		assertRejected("serverStr.certFileInvalid", controller.insertOrUpdate(request(null, null, dir.toString())));
		assertEquals(0L, sql.findAllCount(Server.class));
	}

	@Test
	void missingPathIsAccepted() {
		String pem = tmp + "/nope/fullchain.pem";

		assertTrue(controller.insertOrUpdate(request(null, pem, null)).isSuccess());
		assertEquals(pem, sql.findAll(Server.class).get(0).getPem());
	}

	@Test
	void unchangedValueIsNotChecked() throws IOException {
		String id = sql.insertOrUpdate(request(null, hello().toString(), null));
		Server edit = new Server();
		edit.setId(id);
		edit.setPem(hello().toString());
		edit.setServerName("a.test");

		JsonResult<?> r = controller.insertOrUpdate(edit);

		assertTrue(r.isSuccess(), r.getMsg());
		assertEquals("a.test", sql.findById(id, Server.class).getServerName());
	}

	@Test
	void omittedFieldsAreNotChecked() throws IOException {
		String id = sql.insertOrUpdate(request(null, hello().toString(), null));
		ReflectUtil.setFieldValue(controller, "serverCertFiles", null);
		Server edit = new Server();
		edit.setId(id);
		edit.setDescr("note");

		JsonResult<?> r = controller.insertOrUpdate(edit);

		assertTrue(r.isSuccess(), r.getMsg());
		assertEquals("note", sql.findById(id, Server.class).getDescr());
	}
}
