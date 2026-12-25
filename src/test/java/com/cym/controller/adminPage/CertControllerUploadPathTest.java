package com.cym.controller.adminPage;

import static com.cym.testsupport.SecretAssertions.assertSameContent;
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
import com.cym.controller.api.CertApiController;
import com.cym.model.Cert;
import com.cym.service.CertService;
import com.cym.service.SettingService;
import com.cym.service.UploadTicketService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PemFixtures;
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
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private CertController controller;
	private Path failInstallAt;
	private int installs;

	@BeforeEach
	void setUp() throws IOException {
		uploadRoot = up = Files.createDirectory(tmp.resolve("up"));
		home = Files.createDirectory(tmp.resolve("home"));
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

	private static String content(String name) {
		return name.endsWith(".key") ? PemFixtures.key() : PemFixtures.cert();
	}

	private String manualCert() throws IOException {
		return PemFixtures.writeCert(tmp.resolve("fixture.pem")).toString();
	}

	private String manualKey() throws IOException {
		return PemFixtures.writeKey(tmp.resolve("fixture.key")).toString();
	}

	private String ticket(String name) throws IOException {
		File file = tickets.allocate(name);
		Files.writeString(file.toPath(), content(name));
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
		return controller.addOver(cert, null, null, null, null);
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
			assertSameContent(name, content(name), Files.readString(target));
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
		assertFalse(Files.exists(Path.of(pem)));
		assertTrue(saved.isEmpty());
	}

	@Test
	void dotDotOutsideTmpIsManual() throws IOException {
		Path outside = Files.createDirectory(tmp.resolve("outside")).resolve("o.pem");
		PemFixtures.writeCert(outside);
		String path = tickets.allocate("unused").toPath().getParent().resolve("../../outside/o.pem").toString();
		assertTrue(submit(path, manualKey()).isSuccess());
		assertEquals(path, saved.get(0).getPem());
		assertTrue(Files.exists(outside));
		assertFalse(Files.exists(home.resolve("cert")));
	}

	@Test
	void manualPathsUnchanged() throws IOException {
		for (Path dir : List.of(tmp.resolve("manual"), home.resolve("cert/a.example.com"))) {
			Files.createDirectories(dir);
			Path pem = PemFixtures.writeCert(dir.resolve("old.pem"));
			Path key = PemFixtures.writeKey(dir.resolve("old.key"));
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
		Path key = PemFixtures.writeKey(Files.createDirectory(tmp.resolve("manual")).resolve("k.key"));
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
		assertSameContent("bundle", "original", Files.readString(existing));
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
		assertSameContent("a.key", "original", Files.readString(existing));
		assertSameContent("keep", "keep", Files.readString(blocked.resolve("keep")));
		assertEquals(0, installs);
		assertSameContent("a.key", PemFixtures.key(), Files.readString(Path.of(key)));
		assertSameContent("a.pem", PemFixtures.cert(), Files.readString(Path.of(pem)));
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
		assertSameContent("a.key", "old key", Files.readString(oldKey));
		assertSameContent("a.pem", "old pem", Files.readString(oldPem));
		assertTrue(saved.isEmpty());
		assertTrue(tickets.isValid(key));
		assertTrue(tickets.isValid(pem));
		failInstallAt = null;
		assertTrue(submit(pem, key).isSuccess());
		assertSameContent("a.key", PemFixtures.key(), Files.readString(oldKey));
		assertSameContent("a.pem", PemFixtures.cert(), Files.readString(oldPem));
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
		rejected(submit(null, null), "commonStr.IncompleteEntry");
		rejected(submit("", ""), "commonStr.IncompleteEntry");
	}

	@Test
	void missingManualPemNotLogged() {
		Logger root = (Logger) LoggerFactory.getLogger(Logger.ROOT_LOGGER_NAME);
		ListAppender<ILoggingEvent> capture = new ListAppender<>();
		capture.start();
		root.addAppender(capture);
		try {
			rejected(submit(tmp.resolve("manual/e577-missing.pem").toString(),
					tmp.resolve("manual/e577-missing.key").toString()), "certStr.invalidPemKey");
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
		assertTrue(submit(ticket("a.pem"), manualKey()).isSuccess());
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
	void manualDomainsAreValidatedEvenWithoutUploads() throws IOException {
		String label = "a".repeat(63);
		String longest = String.join(".", label, label, label, "a".repeat(61));
		for (String domain : List.of("a.example.com,b.example.com", "*.example.com", "xn--fiqs8s.example", longest)) {
			assertTrue(submit(domain, manualCert(), manualKey()).isSuccess(), domain);
		}
		for (String domain : List.of("", ",a", "a,", "a,,b", "a b", " a", "a.", "a..b", "a_b", "網域",
				"a.*.test", "-a", "a-", "../x", "a;b", "a\nb", "a".repeat(64), longest + "b")) {
			rejected(submit(domain, null, null), "certStr.domainPathInvalid");
		}
		assertEquals(4, saved.size());
	}

	@Test
	void partialUpdatesValidateAndSaveTheEffectiveDomain() throws IOException {
		Cert previous = new Cert();
		previous.setType(1);
		previous.setDomain("previous.example");
		previous.setPem(manualCert());
		previous.setKey(manualKey());
		sql.insert(previous);
		Cert patch = new Cert();
		patch.setId(previous.getId());
		patch.setDomain("");
		assertTrue(controller.addOver(patch, null, null, null, null).isSuccess());
		assertEquals("previous.example", saved.get(0).getDomain());
		previous.setDomain("invalid_domain");
		patch.setDomain(null);
		rejected(controller.addOver(patch, null, null, null, null), "certStr.domainPathInvalid");
		assertEquals(1, saved.size());
	}

	@Test
	void apiPartiallyUpdatesExistingDomainAndRejectsInvalidReplacement() throws IOException {
		CertApiController api = new CertApiController();
		ReflectUtil.setFieldValue(api, "certController", controller);
		Cert invalid = new Cert();
		invalid.setDomain("");
		rejected(api.addOver(invalid), "certStr.domainPathInvalid");
		invalid.setDomain("dns.example.com");
		rejected(api.addOver(invalid), "certStr.error3");
		Cert previous = new Cert();
		previous.setDomain("api.example.com");
		previous.setType(1);
		previous.setPem(manualCert());
		previous.setKey(manualKey());
		sql.insert(previous);
		Cert patch = new Cert();
		patch.setId(previous.getId());
		assertTrue(api.addOver(patch).isSuccess());
		assertEquals("api.example.com", saved.get(0).getDomain());
		patch.setDomain("invalid_domain");
		rejected(api.addOver(patch), "certStr.domainPathInvalid");
		assertEquals(1, saved.size());
	}

	@Test
	void partialUploadCannotReplaceTheOtherStoredFile() throws IOException {
		Path dir = Files.createDirectories(home.resolve("cert/a.example.com"));
		Path key = Files.writeString(dir.resolve("stored.key"), "original");
		Cert previous = new Cert();
		previous.setDomain("a.example.com");
		previous.setType(1);
		previous.setKey(key.toString());
		sql.insert(previous);
		Cert patch = new Cert();
		patch.setId(previous.getId());
		String pem = ticket("stored.key");
		patch.setPem(pem);
		rejected(controller.addOver(patch, null, null, null, null), "certStr.error5");
		assertSameContent("stored.key", "original", Files.readString(key));
		assertTrue(tickets.isValid(pem));
	}

	@Test
	void redirectedManualDirectoryRejectedWithoutTickets() throws IOException {
		Path outside = Files.createDirectory(tmp.resolve("other"));
		Path root = Files.createDirectory(home.resolve("cert"));
		Files.createSymbolicLink(root.resolve("a.example.com"), outside);
		rejected(submit("a.example.com", null, null), "certStr.domainPathInvalid");
		Files.delete(root.resolve("a.example.com"));
		Files.delete(root);
		Files.createSymbolicLink(root, outside);
		rejected(submit("a.example.com", null, null), "certStr.domainPathInvalid");
		assertTrue(saved.isEmpty());
	}

	@Test
	void deletingManualRecordOnlyRemovesItsManagedFiles() throws IOException {
		Path dir = Files.createDirectories(home.resolve("cert/a.example.com"));
		Path managed = Files.createFile(dir.resolve("a.pem"));
		Path external = Files.writeString(tmp.resolve("manual.pem"), "keep");
		Path link = Files.createSymbolicLink(dir.resolve("link"), external);
		for (Path candidate : List.of(link, external, dir, managed)) {
			Cert cert = new Cert();
			cert.setType(1);
			cert.setDomain("a.example.com");
			cert.setPem(candidate.toString());
			sql.insert(cert);
			assertTrue(controller.del(cert.getId()).isSuccess());
			assertNull(sql.findById(cert.getId(), Cert.class));
			assertTrue(Files.exists(link, java.nio.file.LinkOption.NOFOLLOW_LINKS));
			assertTrue(Files.isDirectory(dir));
			assertSameContent("manual.pem", "keep", Files.readString(external));
		}
		assertFalse(Files.exists(managed));
	}

	@Test
	void deletingAcmeRecordChecksDomainAndDirectoryBeforeCleanup() throws IOException {
		Path root = Files.createDirectory(home.resolve(".acme.sh"));
		Path outside = Files.createDirectory(home.resolve("outside"));
		Path keep = Files.writeString(outside.resolve("keep"), "keep");
		Path link = Files.createSymbolicLink(root.resolve("link.example"), outside);
		Path dir = Files.createDirectory(root.resolve("a.example_ecc"));
		Files.createFile(dir.resolve("a.cer"));
		Files.createSymbolicLink(dir.resolve("child"), outside);
		for (String domain : java.util.Arrays.asList(null, "../outside", "link.example", "a.example,")) {
			Cert cert = new Cert();
			cert.setType(2);
			cert.setDomain(domain);
			sql.insert(cert);
			assertTrue(controller.del(cert.getId()).isSuccess());
			assertNull(sql.findById(cert.getId(), Cert.class));
			assertTrue(Files.exists(link, java.nio.file.LinkOption.NOFOLLOW_LINKS));
			assertTrue(Files.exists(keep));
		}
		Cert good = new Cert();
		good.setType(0);
		good.setDomain("a.example,b.example");
		good.setEncryption("ECC");
		sql.insert(good);
		assertTrue(controller.del(good.getId()).isSuccess());
		assertFalse(Files.exists(dir));
		assertTrue(Files.exists(keep));
	}

	private Cert acmeRecord(int type, String domains, String encryption) {
		Cert cert = new Cert();
		cert.setType(type);
		cert.setDomain(domains);
		cert.setEncryption(encryption);
		sql.insert(cert);
		return cert;
	}

	@Test
	void sharedAcmeDirectoryIsRemovedOnlyAfterLastRecord() throws IOException {
		Path root = Files.createDirectory(home.resolve(".acme.sh"));
		Path rsa = Files.createDirectory(root.resolve("shared.example"));
		Path chain = Files.writeString(rsa.resolve("fullchain.cer"), "shared");
		Path ecc = Files.createDirectory(root.resolve("shared.example_ecc"));
		Cert first = acmeRecord(0, "shared.example,one.example", "RSA");
		Cert second = acmeRecord(2, "shared.example,two.example", "RSA");
		Cert third = acmeRecord(0, "shared.example,three.example", "ECC");
		assertTrue(controller.del(first.getId()).isSuccess());
		assertNull(sql.findById(first.getId(), Cert.class));
		assertSameContent("fullchain.cer", "shared", Files.readString(chain));
		assertTrue(controller.del(second.getId()).isSuccess());
		assertFalse(Files.exists(rsa));
		assertTrue(Files.isDirectory(ecc));
		assertTrue(controller.del(third.getId()).isSuccess());
		assertFalse(Files.exists(ecc));
	}

	@Test
	void acmeCleanupRespectsCaseOfTheUnderlyingFilesystem() throws IOException {
		Path root = Files.createDirectory(home.resolve(".acme.sh"));
		Path upper = Files.createDirectory(root.resolve("Shared.example"));
		Path lower = root.resolve("shared.example");
		boolean shared = Files.exists(lower);
		if (!shared) Files.createDirectory(lower);
		Cert first = acmeRecord(0, "Shared.example,a.example", "RSA");
		Cert second = acmeRecord(2, "shared.example,b.example", "RSA");
		assertTrue(controller.del(first.getId()).isSuccess());
		assertEquals(shared, Files.exists(upper));
		assertTrue(Files.isDirectory(lower));
		assertTrue(controller.del(second.getId()).isSuccess());
		assertFalse(Files.exists(lower));
	}

	@Test
	void explicitCertificatePathKeepsReferencedAcmeFiles() throws IOException {
		Path dir = Files.createDirectories(home.resolve(".acme.sh/owner.example_ecc"));
		Path chain = Files.writeString(dir.resolve("fullchain.cer"), "referenced");
		Cert owner = acmeRecord(0, "owner.example", "ECC");
		Cert manual = acmeRecord(1, "manual.example", "RSA");
		manual.setPem(chain.toString());
		assertTrue(controller.del(owner.getId()).isSuccess());
		assertSameContent("fullchain.cer", "referenced", Files.readString(chain));
		assertNotNull(sql.findById(manual.getId(), Cert.class));
	}

	@Test
	void failedOwnershipQueryRetainsDirectoryButRemovesRequestedRow() throws IOException {
		Path dir = Files.createDirectories(home.resolve(".acme.sh/lookup.example"));
		Path chain = Files.writeString(dir.resolve("fullchain.cer"), "keep");
		InMemorySqlHelper unavailable = new InMemorySqlHelper() {
			@Override public <T> List<T> findAll(Class<T> type) {
				throw new IllegalStateException("lookup unavailable");
			}
		};
		ReflectUtil.setFieldValue(controller, "sqlHelper", unavailable);
		Cert cert = new Cert();
		cert.setType(2);
		cert.setDomain("lookup.example");
		unavailable.insert(cert);
		assertTrue(controller.del(cert.getId()).isSuccess());
		assertNull(unavailable.findById(cert.getId(), Cert.class));
		assertSameContent("fullchain.cer", "keep", Files.readString(chain));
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
