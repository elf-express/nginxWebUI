package com.cym.controller.adminPage;

import static com.cym.testsupport.SecretAssertions.assertSameContent;
import static org.junit.jupiter.api.Assertions.*;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;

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

import cn.hutool.core.util.ReflectUtil;

/** E-617 Task 1：手動憑證只接受 PEM 憑證與私鑰，各不超過 1 MiB。 */
class CertControllerPemCheckTest {
	private static final String INCOMPLETE = "commonStr.IncompleteEntry";
	private static final String INVALID = "certStr.invalidPemKey";
	private static final int ONE_MIB = 1_048_576;

	@TempDir Path tmp;
	private Path up;
	private Path home;
	private Path manual;
	private String goodPem;
	private String goodKey;
	private final UploadTicketService tickets = new UploadTicketService();
	private final List<Cert> saved = new ArrayList<>();
	private final MessageUtils messages = TestMessages.load();
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private CertController controller;
	private CertApiController api;
	private int installs;

	@BeforeEach
	void setUp() throws IOException {
		up = Files.createDirectory(tmp.resolve("up"));
		home = Files.createDirectory(tmp.resolve("home"));
		manual = Files.createDirectory(tmp.resolve("manual"));
		goodPem = PemFixtures.writeCert(manual.resolve("good.pem")).toString();
		goodKey = PemFixtures.writeKey(manual.resolve("good.key")).toString();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(messages, "settingService", settings);
		ReflectUtil.setFieldValue(tickets, "tmpRoot", up.toFile());
		HomeConfig config = new HomeConfig();
		config.home = home + "/";
		controller = new CertController() {
			@Override File uploadTmpRoot() { return up.toFile(); }
			@Override void installStagedFile(Path staged, Path destination) throws IOException {
				installs++;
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
		api = new CertApiController();
		ReflectUtil.setFieldValue(api, "certController", controller);
	}

	private static Cert cert(String domain, String pem, String key) {
		Cert cert = new Cert();
		cert.setType(1);
		cert.setDomain(domain);
		cert.setPem(pem);
		cert.setKey(key);
		return cert;
	}

	private JsonResult submit(String pem, String key) {
		return controller.addOver(cert("a.example.com", pem, key), null, null, null, null);
	}

	private void rejected(JsonResult result, String key) {
		assertFalse(result.isSuccess());
		assertEquals(messages.get(key), result.getMsg());
	}

	private String write(String name, String content) throws IOException {
		return Files.writeString(manual.resolve(name), content).toString();
	}

	private String ticket(String name, String content) throws IOException {
		File file = tickets.allocate(name);
		Files.writeString(file.toPath(), content);
		String path = file.toString().replace('\\', '/');
		tickets.issue(path);
		return path;
	}

	@Test
	void onlyOneFileIsIncomplete() {
		for (String blank : new String[] { null, "", " " }) {
			rejected(submit(goodPem, blank), INCOMPLETE);
			rejected(submit(blank, goodKey), INCOMPLETE);
			rejected(submit(blank, blank), INCOMPLETE);
		}
		assertTrue(saved.isEmpty());
	}

	@Test
	void nonCertificatePemRejected() throws IOException {
		rejected(submit(write("passwd", "root:x:0:0:root:/root:/bin/sh"), goodKey), INVALID);
		rejected(submit(PemFixtures.writeKey(manual.resolve("key-as-cert.pem")).toString(), goodKey), INVALID);
		rejected(submit(write("broken.pem", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n"), goodKey), INVALID);
		assertTrue(saved.isEmpty());
	}

	@Test
	void nonPrivateKeyRejected() throws IOException {
		rejected(submit(goodPem, write("plain.key", "just text")), INVALID);
		rejected(submit(goodPem, PemFixtures.writeCert(manual.resolve("cert-as-key.key")).toString()), INVALID);
		rejected(submit(goodPem, write("no-end.key", "-----BEGIN PRIVATE KEY-----\nAAAA\n")), INVALID);
		rejected(submit(goodPem, write("other-end.key",
				"-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END EC PRIVATE KEY-----\n")), INVALID);
		rejected(submit(goodPem, write("inline.key",
				"see -----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n")), INVALID);
		assertTrue(saved.isEmpty());
	}

	@Test
	void labelledPrivateKeysAccepted() throws IOException {
		for (String label : List.of("", "RSA ", "EC ", "ENCRYPTED ")) {
			for (String eol : List.of("\n", "\r\n")) {
				String key = write("labelled.key", "-----BEGIN EC PARAMETERS-----" + eol + "AAAA" + eol
						+ "-----END EC PARAMETERS-----" + eol + "-----BEGIN " + label + "PRIVATE KEY-----" + eol
						+ "AAAA" + eol + "-----END " + label + "PRIVATE KEY-----" + eol);
				assertTrue(submit(goodPem, key).isSuccess(), label);
			}
		}
	}

	private String padded(String name, String content, int size) throws IOException {
		return write(name, content + "\n".repeat(size - content.length()));
	}

	@Test
	void sizeLimitIsOneMib() throws IOException {
		String pem = padded("limit.pem", PemFixtures.cert(), ONE_MIB);
		String key = padded("limit.key", PemFixtures.key(), ONE_MIB);
		assertEquals(ONE_MIB, Files.size(Path.of(pem)));
		assertEquals(ONE_MIB, Files.size(Path.of(key)));
		assertTrue(submit(pem, key).isSuccess());
		rejected(submit(padded("over.pem", PemFixtures.cert(), ONE_MIB + 1), goodKey), INVALID);
		rejected(submit(goodPem, padded("over.key", PemFixtures.key(), ONE_MIB + 1)), INVALID);
		assertEquals(1, saved.size());
	}

	// 讀不完的檔不會理會中斷，逾時要在另一條執行緒上判定。
	@Test
	@Timeout(value = 5, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
	void specialFilesRejectedWithoutHanging() throws Exception {
		Path dir = Files.createDirectory(manual.resolve("dir"));
		List<String> paths = new ArrayList<>(List.of(dir.toString(), manual.resolve("missing").toString(),
				Files.createSymbolicLink(manual.resolve("dir-link"), dir).toString()));
		if (SystemTool.isLinux()) {
			Path fifo = manual.resolve("fifo");
			assertEquals(0, new ProcessBuilder("mkfifo", fifo.toString()).start().waitFor());
			paths.add(fifo.toString());
			paths.add("/dev/zero");
		}
		for (String path : paths) {
			rejected(submit(path, goodKey), INVALID);
			rejected(submit(goodPem, path), INVALID);
		}
		assertTrue(saved.isEmpty());
	}

	// 1 MiB 內的惡意內容（超長標籤、大量沒有結尾的區塊）也要很快有結果，不可丟例外。
	@Test
	@Timeout(value = 5, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
	void hostileContentStaysCheap() throws IOException {
		rejected(submit(goodPem, write("label.key", "-----BEGIN " + "A ".repeat(500_000))), INVALID);
		rejected(submit(goodPem, write("begins.key", "-----BEGIN PRIVATE KEY-----\n".repeat(37_000))), INVALID);
	}

	@Test
	void validPairSavesValidity() {
		assertTrue(submit(goodPem, goodKey).isSuccess());
		assertEquals(1, saved.size());
		assertEquals(PemFixtures.notBefore(), saved.get(0).getMakeTime());
		assertEquals(PemFixtures.notAfter(), saved.get(0).getEndTime());
	}

	@Test
	void invalidUploadMovesNothing() throws IOException {
		String pem = ticket("a.pem", "not a certificate");
		String key = ticket("a.key", PemFixtures.key());
		rejected(submit(pem, key), INVALID);
		assertEquals(0, installs);
		assertFalse(Files.exists(home.resolve("cert/a.example.com")));
		assertTrue(tickets.isValid(pem));
		assertTrue(tickets.isValid(key));
		assertTrue(saved.isEmpty());

		PemFixtures.writeCert(Path.of(pem));
		assertTrue(submit(pem, key).isSuccess());
		assertEquals(2, installs);
		assertSameContent("a.pem", PemFixtures.cert(), Files.readString(home.resolve("cert/a.example.com/a.pem")));
	}

	@Test
	void missingSideKeepsTicket() throws IOException {
		String pem = ticket("a.pem", PemFixtures.cert());
		rejected(submit(pem, null), INCOMPLETE);
		assertEquals(0, installs);
		assertTrue(tickets.isValid(pem));
		assertTrue(saved.isEmpty());
	}

	@Test
	void apiPartialEditChecksStoredPair() throws IOException {
		Path pem = PemFixtures.writeCert(manual.resolve("stored.pem"));
		Cert previous = cert("a.example.com", pem.toString(), goodKey);
		sql.insert(previous);
		Cert patch = new Cert();
		patch.setId(previous.getId());
		assertTrue(api.addOver(patch).isSuccess());
		Files.writeString(pem, "replaced by text");
		rejected(api.addOver(patch), INVALID);
		assertEquals(1, saved.size());
	}

	@Test
	void apiAddOverIsChecked() throws IOException {
		rejected(api.addOver(cert("a.example.com", write("text.pem", "text"), goodKey)), INVALID);
		assertTrue(saved.isEmpty());
	}

	@Test
	void existingChecksComeFirst() throws IOException {
		String text = write("text.pem", "text");
		rejected(controller.addOver(cert("../x", text, goodKey), null, null, null, null), "certStr.domainPathInvalid");
		rejected(controller.addOver(cert("a.example.com", text, goodKey), null, null, null, "e553-nope"),
				"certStr.cloneSourceInvalid");
		String unissued = Files.writeString(tickets.allocate("x.pem").toPath(), "text").toString();
		rejected(submit(unissued, goodKey), "certStr.uploadInvalid");
		String shared = ticket("a.pem", "text");
		rejected(submit(shared, shared), "certStr.error5");
		assertTrue(tickets.isValid(shared));
		assertTrue(saved.isEmpty());
	}
}
