package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.ext.AsycPack;
import com.cym.model.Server;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.PemFixtures;

/** E-630：getAsycPack 讀 pem／key 檔案前先檢查，不合格的不讀、留 null、記一行警告。 */
class ConfServiceAsycPackReadTest {
	@TempDir
	Path dir;

	private final ConfService service = new ConfService();
	private final InMemorySqlHelper sql = new InMemorySqlHelper();

	ConfServiceAsycPackReadTest() {
		service.sqlHelper = sql;
	}

	private Path write(String name, String content) throws IOException {
		Path file = dir.resolve(name);
		Files.writeString(file, content, StandardCharsets.ISO_8859_1);
		return file;
	}

	private Server save(String id, String pem, String key) {
		Server server = new Server();
		server.setId(id);
		server.setPem(pem);
		server.setKey(key);
		sql.insertOrUpdate(server);
		return server;
	}

	private List<Server> pack() {
		AsycPack pack = service.getAsycPack(new String[] { "server" });
		return pack.getServerList();
	}

	private Server byId(List<Server> list, String id) {
		return list.stream().filter(s -> id.equals(s.getId())).findFirst().orElseThrow();
	}

	@Test
	void nonPemCertContentIsSkippedWithWarning() throws IOException {
		Path pem = write("shadow.txt", "root:x:0:0");
		Path key = write("site.key", PemFixtures.privateKeyPem());
		save("s1", pem.toString(), key.toString());

		List<String> messages;
		List<Server> result;
		try (LogCapture capture = LogCapture.attach(ConfService.class)) {
			result = pack();
			messages = capture.messages();
		}

		Server s1 = byId(result, "s1");
		assertNull(s1.getPemStr());
		assertEquals(PemFixtures.privateKeyPem(), s1.getKeyStr());
		assertEquals(pem.toString(), s1.getPem());
		assertEquals(List.of("skip cert content of server s1 field pem"), messages);
		for (String message : messages) {
			assertFalse(message.contains(dir.toString()));
			assertFalse(message.contains("root:x:0:0"));
		}
	}

	@Test
	void oversizedOrDirectoryPemIsSkipped() throws IOException {
		Path big = dir.resolve("big.pem");
		try (RandomAccessFile file = new RandomAccessFile(big.toFile(), "rw")) {
			file.setLength(2L * 1_048_576L);
		}
		Path folder = Files.createDirectory(dir.resolve("folder.pem"));
		save("big", big.toString(), null);
		save("dir", folder.toString(), null);

		List<String> messages;
		List<Server> result;
		try (LogCapture capture = LogCapture.attach(ConfService.class)) {
			result = assertDoesNotThrow(this::pack);
			messages = capture.messages();
		}

		assertNull(byId(result, "big").getPemStr());
		assertNull(byId(result, "dir").getPemStr());
		assertTrue(messages.contains("skip cert content of server big field pem"));
		assertTrue(messages.contains("skip cert content of server dir field pem"));
		assertEquals(2, messages.size());
	}

	@Test
	void validPemAndKeyAreRead() throws IOException {
		Path pem = write("site.pem", PemFixtures.certificatePem());
		Path key = write("site.key", PemFixtures.privateKeyPem());
		save("ok", pem.toString(), key.toString());

		List<String> messages;
		List<Server> result;
		try (LogCapture capture = LogCapture.attach(ConfService.class)) {
			result = pack();
			messages = capture.messages();
		}

		Server ok = byId(result, "ok");
		assertEquals(Files.readString(pem, StandardCharsets.UTF_8), ok.getPemStr());
		assertEquals(Files.readString(key, StandardCharsets.UTF_8), ok.getKeyStr());
		assertTrue(messages.isEmpty());
	}

	@Test
	void missingFilesAreNotReadAndNotWarned() {
		save("gone", dir.resolve("none.pem").toString(), dir.resolve("none.key").toString());

		List<String> messages;
		List<Server> result;
		try (LogCapture capture = LogCapture.attach(ConfService.class)) {
			result = pack();
			messages = capture.messages();
		}

		Server gone = byId(result, "gone");
		assertNull(gone.getPemStr());
		assertNull(gone.getKeyStr());
		assertTrue(messages.isEmpty());
	}

	@Test
	void emptyPathIsIgnored() {
		save("nul", null, null);
		save("empty", "", "");

		List<String> messages;
		List<Server> result;
		try (LogCapture capture = LogCapture.attach(ConfService.class)) {
			result = pack();
			messages = capture.messages();
		}

		for (String id : List.of("nul", "empty")) {
			assertNull(byId(result, id).getPemStr());
			assertNull(byId(result, id).getKeyStr());
		}
		assertTrue(messages.isEmpty());
	}

	@Test
	void contentComesFromTheCheckedFile() throws IOException {
		Path sub = Files.createDirectories(dir.resolve("real/sub"));
		Files.writeString(dir.resolve("real/x.pem"), PemFixtures.certificatePem(), StandardCharsets.ISO_8859_1);
		Files.writeString(dir.resolve("x.pem"), "root:x:0:0", StandardCharsets.ISO_8859_1);
		try {
			Files.createSymbolicLink(dir.resolve("link"), sub);
		} catch (UnsupportedOperationException | IOException e) {
			Assumptions.abort("cannot create symbolic link");
		}
		save("sym", dir + "/link/../x.pem", null);

		Server sym = byId(pack(), "sym");

		assertEquals(PemFixtures.certificatePem(), sym.getPemStr());
		assertFalse(sym.getPemStr().contains("root:x:0:0"));
	}
}
