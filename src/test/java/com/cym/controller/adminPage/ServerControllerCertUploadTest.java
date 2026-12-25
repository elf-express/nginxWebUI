package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.function.LongSupplier;
import java.util.stream.Stream;

import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.service.ServerCertFiles;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.service.UploadTicketService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PemFixtures;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** E-630：後台 addOver 對 pem／key 的上傳代號與既有檔案處理。 */
class ServerControllerCertUploadTest {
	@TempDir Path tmp;
	private Path up;
	private Path home;
	private final UploadTicketService tickets = new UploadTicketService();
	private boolean failWrites;
	private InMemorySqlHelper sql;
	private MessageUtils m;
	private HomeConfig config;
	private ServerCertFiles files;
	private ServerService servers;
	private ServerController controller;

	@BeforeEach
	void setUp() throws IOException {
		up = Files.createDirectory(tmp.resolve("up"));
		home = tmp.resolve("home");
		Files.createDirectory(home);
		ReflectUtil.setFieldValue(tickets, "tmpRoot", up.toFile());
		config = new HomeConfig();
		config.home = home + "/";
		sql = new InMemorySqlHelper() {
			@Override
			public String insertOrUpdate(Object object) {
				if (failWrites) {
					throw new IllegalStateException("write failed");
				}
				return super.insertOrUpdate(object);
			}
		};
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		files = new ServerCertFiles();
		inject(files);
		servers = new ServerService();
		ReflectUtil.setFieldValue(servers, "sqlHelper", sql);
		controller = controllerWith(files);
	}

	private void inject(ServerCertFiles target) {
		ReflectUtil.setFieldValue(target, "uploadTicketService", tickets);
		ReflectUtil.setFieldValue(target, "homeConfig", config);
	}

	private ServerController controllerWith(ServerCertFiles certFiles) {
		ServerController c = new ServerController();
		ReflectUtil.setFieldValue(c, "sqlHelper", sql);
		ReflectUtil.setFieldValue(c, "m", m);
		ReflectUtil.setFieldValue(c, "serverService", servers);
		if (certFiles != null) {
			ReflectUtil.setFieldValue(c, "serverCertFiles", certFiles);
		}
		return c;
	}

	// ---- 輔助 ----

	private String ticket(String name, String content) throws IOException {
		File file = tickets.allocate(name);
		Files.writeString(file.toPath(), content, StandardCharsets.ISO_8859_1);
		String path = file.getPath().replace('\\', '/');
		tickets.issue(path);
		return path;
	}

	private static String json(String id, String pem, String key, int proxyType, String upstreamId) {
		Server server = new Server();
		server.setId(id);
		server.setProxyType(proxyType);
		server.setProxyUpstreamId(upstreamId);
		server.setListen("80");
		server.setPem(pem);
		server.setKey(key);
		return JSONUtil.toJsonStr(server);
	}

	private JsonResult save(String pem, String key) {
		return controller.addOver(json(null, pem, key, 0, null), "[]", "[]");
	}

	private String snapshot() {
		return JSONUtil.toJsonStr(sql.findAll(Server.class));
	}

	private String cert(String name) {
		return home.resolve("cert").resolve(name).toString().replace('\\', '/');
	}

	private String read(String path) throws IOException {
		return Files.readString(Path.of(path), StandardCharsets.ISO_8859_1);
	}

	private Path hello() throws IOException {
		return Files.writeString(tmp.resolve("hello.pem"), "hello");
	}

	private void assertNoSideEffects(String dbBefore, String... ticketPaths) {
		assertEquals(dbBefore, snapshot());
		assertFalse(Files.exists(home.resolve("cert")) && certFileCount() > 0, "home/cert must stay empty");
		for (String t : ticketPaths) {
			assertTrue(tickets.isValid(t), "ticket must stay valid");
		}
	}

	private long certFileCount() {
		try (Stream<Path> s = Files.list(home.resolve("cert"))) {
			return s.count();
		} catch (IOException e) {
			throw new IllegalStateException(e);
		}
	}

	private void assertRejected(String key, JsonResult r) {
		assertFalse(r.isSuccess());
		assertEquals(m.get(key), r.getMsg());
	}

	// ---- 案例 ----

	@Test
	void validTicketsAreInstalledAndConsumed() throws IOException {
		String pem = ticket("a.pem", PemFixtures.certificatePem());
		String key = ticket("a.key", PemFixtures.privateKeyPem());

		JsonResult r = save(pem, key);

		assertTrue(r.isSuccess(), r.getMsg());
		assertEquals(PemFixtures.certificatePem(), read(cert("a.pem")));
		assertEquals(PemFixtures.privateKeyPem(), read(cert("a.key")));
		Server saved = sql.findAll(Server.class).get(0);
		assertEquals(cert("a.pem"), saved.getPem());
		assertEquals(cert("a.key"), saved.getKey());
		assertFalse(tickets.isValid(pem));
		assertFalse(tickets.isValid(key));
		assertFalse(Files.exists(Path.of(pem)));
		assertFalse(Files.exists(Path.of(key)));
	}

	@Test
	void existingDestinationGetsSuffix() throws IOException {
		Files.createDirectories(home.resolve("cert"));
		Files.writeString(home.resolve("cert/a.pem"), "old");

		assertTrue(save(ticket("a.pem", PemFixtures.certificatePem()), null).isSuccess());

		assertEquals("old", read(cert("a.pem")));
		assertEquals(PemFixtures.certificatePem(), read(cert("a.pem_1")));
		assertEquals(cert("a.pem_1"), sql.findAll(Server.class).get(0).getPem());

		// a.pem、a.pem_1 都已存在：再上傳 a.pem 要落在 a.pem_1_1
		String again = ticket("a.pem", PemFixtures.certificatePem() + "\n");
		assertTrue(save(again, null).isSuccess());

		assertEquals("old", read(cert("a.pem")));
		assertEquals(PemFixtures.certificatePem(), read(cert("a.pem_1")));
		assertEquals(PemFixtures.certificatePem() + "\n", read(cert("a.pem_1_1")));
		List<Server> all = sql.findAll(Server.class);
		assertEquals(cert("a.pem_1_1"), all.get(all.size() - 1).getPem());
	}

	@Test
	void sameFileNamesGetDistinctDestinations() throws IOException {
		String pem = ticket("site.pem", PemFixtures.certificatePem());
		String key = ticket("site.pem", PemFixtures.privateKeyPem());

		assertTrue(save(pem, key).isSuccess());

		assertEquals(PemFixtures.certificatePem(), read(cert("site.pem")));
		assertEquals(PemFixtures.privateKeyPem(), read(cert("site.pem_1")));
		Server saved = sql.findAll(Server.class).get(0);
		assertEquals(cert("site.pem"), saved.getPem());
		assertEquals(cert("site.pem_1"), saved.getKey());
	}

	@Test
	void usedExpiredOrUnissuedTicketIsRejected() throws IOException {
		String before = snapshot();

		String used = ticket("a.pem", PemFixtures.certificatePem());
		tickets.consume(used);
		assertRejected("certStr.uploadInvalid", save(used, null));

		String expired = ticket("b.pem", PemFixtures.certificatePem());
		long later = System.currentTimeMillis() + 25L * 60 * 60 * 1000;
		ReflectUtil.setFieldValue(tickets, "clock", (LongSupplier) () -> later);
		assertRejected("certStr.uploadInvalid", save(expired, null));
		ReflectUtil.setFieldValue(tickets, "clock", (LongSupplier) System::currentTimeMillis);

		File unissuedFile = tickets.allocate("c.pem");
		Files.writeString(unissuedFile.toPath(), PemFixtures.certificatePem());
		assertRejected("certStr.uploadInvalid", save(unissuedFile.getPath().replace('\\', '/'), null));

		assertEquals(before, snapshot());
		assertFalse(Files.exists(home.resolve("cert")));

		// 資料庫現值就是失效代號、原樣送回，不適用「與現值相同」
		Server stored = new Server();
		stored.setProxyType(0);
		stored.setListen("80");
		stored.setPem(used);
		String id = sql.insertOrUpdate(stored);
		String dbBefore = snapshot();
		assertRejected("certStr.uploadInvalid", controller.addOver(json(id, used, null, 0, null), "[]", "[]"));
		assertEquals(dbBefore, snapshot());
	}

	@Test
	void sameTicketInBothFieldsIsRejected() throws IOException {
		String same = ticket("a.pem", PemFixtures.certificatePem());
		String before = snapshot();

		assertRejected("certStr.uploadInvalid", save(same, same));

		assertNoSideEffects(before, same);
	}

	@Test
	void rewrittenFileNameIsRejected() throws IOException {
		String before = snapshot();
		String bad = ticket("a b.pem", PemFixtures.certificatePem());

		JsonResult asPem = save(bad, null);
		assertFalse(asPem.isSuccess());
		assertEquals(m.get("serverStr.invalidField") + " pem", asPem.getMsg());

		String badKey = ticket("a b.key", PemFixtures.privateKeyPem());
		JsonResult asKey = save(null, badKey);
		assertFalse(asKey.isSuccess());
		assertEquals(m.get("serverStr.invalidField") + " key", asKey.getMsg());

		assertNoSideEffects(before, bad, badKey);
	}

	@Test
	void invalidContentLeavesNoSideEffects() throws IOException {
		String before = snapshot();
		String good = ticket("a.key", PemFixtures.privateKeyPem());

		String big = tickets.allocate("big.pem").getPath().replace('\\', '/');
		Files.write(Path.of(big), new byte[2 * 1_048_576]);
		tickets.issue(big);
		assertRejected("serverStr.certFileInvalid", save(big, good));

		String hello = ticket("hello.pem", "hello");
		assertRejected("serverStr.certFileInvalid", save(hello, good));

		String goodPem = ticket("b.pem", PemFixtures.certificatePem());
		String helloKey = ticket("hello.key", "hello");
		assertRejected("serverStr.certFileInvalid", save(goodPem, helloKey));

		assertNoSideEffects(before, big, good, hello, goodPem, helloKey);
	}

	@Test
	void secondMoveFailureRestoresFirstFile() throws IOException {
		ServerCertFiles failing = new ServerCertFiles() {
			@Override
			protected void move(Path from, Path to) throws IOException {
				if (to.equals(home.resolve("cert/a.key"))) {
					throw new IOException("boom");
				}
				super.move(from, to);
			}
		};
		inject(failing);
		controller = controllerWith(failing);
		String pem = ticket("a.pem", PemFixtures.certificatePem());
		String key = ticket("a.key", PemFixtures.privateKeyPem());
		String before = snapshot();

		assertRejected("certStr.uploadInvalid", save(pem, key));

		assertFalse(Files.exists(home.resolve("cert/a.pem")));
		assertEquals(PemFixtures.certificatePem(), read(pem));
		assertEquals(PemFixtures.privateKeyPem(), read(key));
		assertNoSideEffects(before, pem, key);
	}

	@Test
	void saveFailureRestoresBothFiles() throws IOException {
		String pem = ticket("a.pem", PemFixtures.certificatePem());
		String key = ticket("a.key", PemFixtures.privateKeyPem());
		failWrites = true;

		assertThrows(IllegalStateException.class, () -> save(pem, key));
		failWrites = false;

		assertEquals(PemFixtures.certificatePem(), read(pem));
		assertEquals(PemFixtures.privateKeyPem(), read(key));
		assertTrue(tickets.isValid(pem));
		assertTrue(tickets.isValid(key));
		assertEquals(0L, certFileCount());
		assertEquals(0L, sql.findAllCount(Server.class));
	}

	@Test
	void existingFileMustBePem() throws IOException {
		String before = snapshot();
		Path certFile = Files.writeString(tmp.resolve("c.pem"), PemFixtures.certificatePem());
		Path dir = Files.createDirectory(tmp.resolve("adir"));

		assertRejected("serverStr.certFileInvalid", save(hello().toString(), null));
		assertRejected("serverStr.certFileInvalid", save(dir.toString(), null));
		assertRejected("serverStr.certFileInvalid", save(null, certFile.toString()));

		assertEquals(before, snapshot());
	}

	@Test
	void missingPathsAreAccepted() {
		String pem = tmp + "/letsencrypt/live/a.test/fullchain.pem";
		String key = tmp + "/letsencrypt/live/a.test/privkey.pem";

		assertTrue(save(pem, key).isSuccess());

		Server saved = sql.findAll(Server.class).get(0);
		assertEquals(pem, saved.getPem());
		assertEquals(key, saved.getKey());
	}

	@Test
	void symlinkToCertificateIsAccepted() throws IOException {
		Path target = Files.writeString(tmp.resolve("real.pem"), PemFixtures.certificatePem());
		Path link = tmp.resolve("link.pem");
		try {
			Files.createSymbolicLink(link, target);
		} catch (UnsupportedOperationException | IOException e) {
			Assumptions.abort("cannot create symbolic links");
		}

		assertTrue(save(link.toString(), null).isSuccess());

		assertEquals(link.toString(), sql.findAll(Server.class).get(0).getPem());
	}

	@Test
	void unchangedValueIsNotChecked() throws IOException {
		Server stored = new Server();
		stored.setProxyType(0);
		stored.setListen("80");
		stored.setPem(hello().toString());
		String id = sql.insertOrUpdate(stored);
		Server edit = new Server();
		edit.setId(id);
		edit.setProxyType(0);
		edit.setListen("80");
		edit.setPem(hello().toString());
		edit.setServerName("a.test");

		JsonResult r = controller.addOver(JSONUtil.toJsonStr(edit), "[]", "[]");

		assertTrue(r.isSuccess(), r.getMsg());
		assertEquals("a.test", sql.findById(id, Server.class).getServerName());
	}

	@Test
	void streamServerTicketsAreInstalled() throws IOException {
		Upstream upstream = new Upstream();
		upstream.setName("ssh");
		upstream.setProxyType(1);
		String upstreamId = sql.insertOrUpdate(upstream);
		String pem = ticket("a.pem", PemFixtures.certificatePem());
		String key = ticket("a.key", PemFixtures.privateKeyPem());

		JsonResult r = controller.addOver(json(null, pem, key, 1, upstreamId), "[]", "[]");

		assertTrue(r.isSuccess(), r.getMsg());
		assertTrue(Files.exists(home.resolve("cert/a.pem")));
		assertTrue(Files.exists(home.resolve("cert/a.key")));
		assertFalse(tickets.isValid(pem));
		assertFalse(tickets.isValid(key));
		List<Server> all = sql.findAll(Server.class);
		assertEquals(cert("a.pem"), all.get(0).getPem());
	}

	@Test
	void blankPemAndKeyNeverTouchCertFiles() {
		controller = controllerWith(null);

		assertTrue(save(null, null).isSuccess());
		assertTrue(save("", "").isSuccess());
	}

	@Test
	void createsCertDirectoryWhenMissing() throws IOException {
		assertFalse(Files.exists(home.resolve("cert")));

		assertTrue(save(ticket("a.pem", PemFixtures.certificatePem()), null).isSuccess());

		assertTrue(Files.isDirectory(home.resolve("cert")));
		assertTrue(Files.isRegularFile(home.resolve("cert/a.pem")));
	}

	@Test
	void singleTicketInstallsOnlyThatFile() throws IOException {
		String pem = ticket("a.pem", PemFixtures.certificatePem());
		String key = tmp + "/x/privkey.pem";

		assertTrue(save(pem, key).isSuccess());

		assertEquals(1L, certFileCount());
		Server saved = sql.findAll(Server.class).get(0);
		assertEquals(cert("a.pem"), saved.getPem());
		assertEquals(key, saved.getKey());
	}

	@Test
	void uploadEndpointIsGone() {
		for (java.lang.reflect.Method method : ServerController.class.getDeclaredMethods()) {
			assertNotEquals("upload", method.getName());
		}
	}
}
