package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Properties;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.LongSupplier;

import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.LoggerFactory;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import cn.hutool.core.util.ReflectUtil;
import com.cym.config.HomeConfig;
import com.cym.model.Cert;
import com.cym.service.CertService;
import com.cym.service.SettingService;
import com.cym.service.UploadTicketService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.SystemTool;

class CertControllerUploadPathTest {
	@TempDir Path tmp;
	private Path up;
	private Path uploadRoot;
	private Path home;
	private final UploadTicketService tickets = new UploadTicketService();
	private final List<Cert> saved = new ArrayList<>();
	private final MessageUtils messages = TestMessages.load();
	private CertController controller;
	private Path failInstallAt;
	private int installs;

	@BeforeEach
	void setUp() throws IOException {
		uploadRoot = up = Files.createDirectory(tmp.resolve("up"));
		home = Files.createDirectory(tmp.resolve("home"));
		InMemorySqlHelper sql = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(messages, "settingService", settings);
		ReflectUtil.setFieldValue(tickets, "tmpRoot", up.toFile());
		HomeConfig config = new HomeConfig();
		config.home = home + "/";
		controller = new CertController() {
			@Override File uploadTmpRoot() { return uploadRoot.toFile(); }
			@Override void installStagedFile(Path staged, Path destination) throws IOException {
				installs++;
				if (destination.equals(failInstallAt)) Files.delete(staged);
				super.installStagedFile(staged, destination);
			}
		};
		controller.certService = new CertService() {
			@Override public boolean hasName(Cert cert) { return false; }
			@Override public void insertOrUpdate(Cert cert, String[] domains, String[] types, String[] values) {
				saved.add(cert);
			}
		};
		controller.uploadTicketService = tickets;
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "homeConfig", config);
		ReflectUtil.setFieldValue(controller, "m", messages);
	}

	private String ticket(String name) throws IOException {
		File file = tickets.allocate(name);
		Files.writeString(file.toPath(), name);
		String path = file.toString().replace('\\', '/');
		tickets.issue(path);
		return path;
	}

	private JsonResult submit(String domain, String pem, String key) {
		Cert cert = new Cert();
		cert.setType(1);
		cert.setDomain(domain);
		cert.setPem(pem);
		cert.setKey(key);
		return controller.addOver(cert, null, null, null);
	}

	private JsonResult submit(String pem, String key) {
		return submit("a.example.com", pem, key);
	}

	private void rejected(JsonResult result, String key) {
		assertFalse(result.isSuccess());
		assertEquals(messages.get(key), result.getMsg());
	}

	@Test
	void ticketIsMovedAndConsumed() throws IOException {
		String pem = ticket("a.pem"), key = ticket("a.key");
		assertTrue(submit(pem, key).isSuccess());
		assertEquals(1, saved.size());
		for (String source : List.of(pem, key)) {
			String name = Path.of(source).getFileName().toString();
			Path target = home.resolve("cert/a.example.com").resolve(name);
			assertEquals(target, Path.of(source.equals(pem) ? saved.get(0).getPem() : saved.get(0).getKey()));
			assertEquals(name, Files.readString(target));
			assertFalse(Files.exists(Path.of(source).getParent()));
			assertFalse(tickets.isValid(source));
		}
	}

	@Test
	void ticketReusedIsRejected() throws IOException {
		String pem = ticket("a.pem"), key = ticket("a.key");
		assertTrue(submit(pem, key).isSuccess());
		rejected(submit(pem, key), "certStr.uploadInvalid");
		assertEquals(1, saved.size());
	}

	private void checkUnissued(boolean invalidPem) throws IOException {
		String valid = ticket(invalidPem ? "a.key" : "a.pem");
		Path unissued = Files.writeString(tickets.allocate(invalidPem ? "x.pem" : "x.key").toPath(), "unissued");
		String path = unissued.toString();
		rejected(invalidPem ? submit(path, valid) : submit(valid, path), "certStr.uploadInvalid");
		assertTrue(Files.exists(unissued));
		assertTrue(tickets.isValid(valid));
		assertFalse(Files.exists(home.resolve("cert/a.example.com")));
		assertTrue(saved.isEmpty());
	}

	@Test void unissuedTmpFileIsRejected() throws IOException { checkUnissued(true); }
	@Test void invalidKeyKeepsPemUnmoved() throws IOException { checkUnissued(false); }

	@Test
	void expiredTicketIsRejected() throws IOException {
		AtomicLong now = new AtomicLong();
		ReflectUtil.invoke(tickets, "setClock", (LongSupplier) now::get);
		String pem = ticket("a.pem");
		now.addAndGet(86_400_001L);
		rejected(submit(pem, null), "certStr.uploadInvalid");
		assertTrue(Files.exists(Path.of(pem)));
		assertTrue(saved.isEmpty());
	}

	@Test
	void dotDotOutsideTmpIsManual() throws IOException {
		Path outside = Files.createDirectory(tmp.resolve("outside")).resolve("o.pem");
		Files.writeString(outside, "manual");
		String path = tickets.allocate("unused").toPath().getParent().resolve("../../outside/o.pem").toString();
		assertTrue(submit(path, null).isSuccess());
		assertEquals(path, saved.get(0).getPem());
		assertTrue(Files.exists(outside));
		assertFalse(Files.exists(home.resolve("cert")));
	}

	@Test
	void manualPathsUnchanged() throws IOException {
		for (Path dir : List.of(tmp.resolve("manual"), home.resolve("cert/a.example.com"))) {
			Files.createDirectories(dir);
			Path pem = Files.createFile(dir.resolve("old.pem"));
			Path key = Files.createFile(dir.resolve("old.key"));
			assertTrue(submit(pem.toString(), key.toString()).isSuccess());
			Cert result = saved.get(saved.size() - 1);
			assertEquals(pem.toString(), result.getPem());
			assertEquals(key.toString(), result.getKey());
			assertTrue(Files.exists(pem));
			assertTrue(Files.exists(key));
		}
	}

	@Test
	void onlyTicketSideMoves() throws IOException {
		Path key = Files.createFile(Files.createDirectory(tmp.resolve("manual")).resolve("k.key"));
		String pem = ticket("a.pem");
		assertTrue(submit(pem, key.toString()).isSuccess());
		assertEquals(key.toString(), saved.get(0).getKey());
		assertEquals(home.resolve("cert/a.example.com/a.pem"), Path.of(saved.get(0).getPem()));
		assertTrue(Files.exists(key));
		assertFalse(tickets.isValid(pem));
	}

	@Test
	void mixedSourcesKeepExistingDestination() throws IOException {
		Path dir = Files.createDirectories(home.resolve("cert/a.example.com"));
		Path existing = Files.writeString(dir.resolve("bundle"), "original");
		String manual = dir.resolve("./bundle").toString();
		String issued = ticket("bundle");
		rejected(submit(manual, issued), "certStr.error5");
		rejected(submit(issued, manual), "certStr.error5");
		assertEquals("original", Files.readString(existing));
		assertTrue(tickets.isValid(issued));
		assertTrue(saved.isEmpty());
	}

	@Test
	void destinationDirectoryIsRejectedBeforeInstallation() throws IOException {
		Path dir = Files.createDirectories(home.resolve("cert/a.example.com"));
		Path existing = Files.writeString(dir.resolve("a.key"), "original");
		Path blocked = Files.createDirectory(dir.resolve("a.pem"));
		Files.writeString(blocked.resolve("keep"), "keep");
		String key = ticket("a.key");
		String pem = ticket("a.pem");
		rejected(submit(pem, key), "certStr.uploadInvalid");
		assertEquals("original", Files.readString(existing));
		assertEquals("keep", Files.readString(blocked.resolve("keep")));
		assertEquals(0, installs);
		assertEquals("a.key", Files.readString(Path.of(key)));
		assertEquals("a.pem", Files.readString(Path.of(pem)));
		assertTrue(tickets.isValid(key));
		assertTrue(tickets.isValid(pem));
		assertTrue(saved.isEmpty());
		try (var files = Files.list(dir)) {
			assertEquals(2, files.count());
		}
	}

	@Test
	void failedSecondInstallRestoresBothFilesAndAllowsRetry() throws IOException {
		Path dir = Files.createDirectories(home.resolve("cert/a.example.com"));
		Path oldKey = Files.writeString(dir.resolve("a.key"), "old key");
		Path oldPem = Files.writeString(dir.resolve("a.pem"), "old pem");
		String key = ticket("a.key"), pem = ticket("a.pem");
		failInstallAt = oldPem;
		rejected(submit(pem, key), "certStr.uploadInvalid");
		assertEquals(2, installs);
		assertEquals("old key", Files.readString(oldKey));
		assertEquals("old pem", Files.readString(oldPem));
		assertTrue(saved.isEmpty());
		assertTrue(tickets.isValid(key));
		assertTrue(tickets.isValid(pem));
		failInstallAt = null;
		assertTrue(submit(pem, key).isSuccess());
		assertEquals("a.key", Files.readString(oldKey));
		assertEquals("a.pem", Files.readString(oldPem));
		try (var contents = Files.list(dir)) {
			assertEquals(2, contents.count());
		}
	}

	@Test
	void sameTicketForBothIsError5() throws IOException {
		String pem = ticket("a.pem");
		rejected(submit(pem, pem), "certStr.error5");
		assertTrue(tickets.isValid(pem));
		assertTrue(saved.isEmpty());
	}

	@Test
	void distinctTicketsWithSameDestinationStayValid() throws IOException {
		String pem = ticket("bundle");
		String key = ticket("bundle");
		assertNotEquals(pem, key);
		rejected(submit(pem, key), "certStr.error5");
		assertTrue(tickets.isValid(pem));
		assertTrue(tickets.isValid(key));
		assertFalse(Files.exists(home.resolve("cert")));
		assertTrue(saved.isEmpty());
	}

	@Test
	void nullOrEmptyPathsDoNotThrow() {
		assertTrue(submit(null, null).isSuccess());
		assertTrue(submit("", "").isSuccess());
	}

	@Test
	void missingManualPemNotLogged() {
		Logger root = (Logger) LoggerFactory.getLogger(Logger.ROOT_LOGGER_NAME);
		ListAppender<ILoggingEvent> capture = new ListAppender<>();
		capture.start();
		root.addAppender(capture);
		try {
			assertTrue(submit(tmp.resolve("manual/e577-missing.pem").toString(),
					tmp.resolve("manual/e577-missing.key").toString()).isSuccess());
			for (ILoggingEvent event : capture.list) {
				assertFalse(event.getFormattedMessage().contains("e577-missing"));
				assertNull(event.getThrowableProxy());
			}
		} finally {
			root.detachAppender(capture);
			capture.stop();
		}
	}

	@Test
	void tmpRootAliasStillGuarded() throws IOException {
		try {
			uploadRoot = Files.createSymbolicLink(tmp.resolve("upAlias"), up);
		} catch (UnsupportedOperationException | IOException e) {
			Assumptions.assumeTrue(false, "Symbolic links unavailable");
		}
		ReflectUtil.setFieldValue(tickets, "tmpRoot", uploadRoot.toFile());
		Path alias = Files.createFile(tickets.allocate("y.pem").toPath());
		for (Path file : List.of(alias, alias.toRealPath())) {
			rejected(submit(file.toString(), null), "certStr.uploadInvalid");
		}
		assertTrue(Files.exists(alias));
		assertTrue(saved.isEmpty());
		assertTrue(submit(ticket("a.pem"), null).isSuccess());
	}

	@Test
	void domainEscapeIsRejected() throws IOException {
		String pem = ticket("a.pem"), key = ticket("a.key");
		rejected(submit("../../e573-out", pem, key), "certStr.domainPathInvalid");
		assertFalse(Files.exists(tmp.resolve("e573-out")));
		assertTrue(tickets.isValid(pem));
		assertTrue(tickets.isValid(key));
		assertTrue(saved.isEmpty());
		assertTrue(submit("*.example.com", pem, key).isSuccess());
		String domain = SystemTool.isWindows() ? "_.example.com" : "*.example.com";
		assertTrue(Files.exists(home.resolve("cert").resolve(domain).resolve("a.pem")));
	}

	@Test
	void certI18nKeysPresent() throws IOException {
		for (String suffix : List.of("", "_zh_TW", "_en_US")) {
			Properties properties = new Properties();
			try (InputStream input = getClass().getResourceAsStream("/messages" + suffix + ".properties")) {
				properties.load(input);
			}
			for (String key : List.of("certStr.uploadInvalid", "certStr.domainPathInvalid")) {
				String value = properties.getProperty(key);
				assertNotNull(value);
				if ("_en_US".equals(suffix)) assertFalse(value.matches(".*[一-鿿].*"));
			}
		}
	}
}
