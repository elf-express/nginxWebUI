package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.AsycPack;
import com.cym.model.Password;
import com.cym.model.Server;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.sqlhelper.utils.SqlHelper;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.RandomUtil;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.core.util.ZipUtil;

class ConfServiceAsycPackFileTest {
	@TempDir
	Path tmp;
	Path homePath;
	Path out;
	String home;
	String rel;
	final RecordingSqlHelper sql = new RecordingSqlHelper();
	final ConfService service = new ConfService();

	@BeforeEach
	void setUp() throws IOException {
		homePath = Files.createDirectories(tmp.resolve("home"));
		out = Files.createDirectories(tmp.resolve("out"));
		home = homePath + "/";
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home;
		service.homeConfig = homeConfig;
		CertService certService = new CertService();
		ReflectUtil.setFieldValue(certService, "homeConfig", homeConfig);
		service.certService = certService;
		service.sqlHelper = sql;
	}

	@AfterEach
	void deleteRelativeHome() {
		if (rel != null) {
			FileUtil.del(FileUtil.file(rel));
			FileUtil.del(new File(rel));
		}
	}

	/** Switches the service to a relative home "<rel>/" made of fresh, empty fixed directories. */
	private void useRelativeHome() {
		rel = "e602rel-" + RandomUtil.randomString(8);
		for (String dir : new String[] { "cert", ".acme.sh", "importCert", "password", "temp" }) {
			FileUtil.mkdir(FileUtil.file(rel + "/" + dir));
		}
		service.homeConfig.home = rel + "/";
	}

	private static String readRel(String relative) {
		return FileUtil.readString(FileUtil.file(relative), StandardCharsets.UTF_8);
	}

	private AsycPack serverPack(Server... servers) {
		AsycPack pack = new AsycPack();
		pack.setServerList(new ArrayList<>(List.of(servers)));
		pack.setLocationList(List.of());
		return pack;
	}

	private Server server(String id, String pem, String pemStr, String key, String keyStr) {
		Server server = new Server();
		server.setId(id);
		server.setPem(pem);
		server.setPemStr(pemStr);
		server.setKey(key);
		server.setKeyStr(keyStr);
		return server;
	}

	private Password password(String name, String path, String pathStr) {
		Password password = new Password();
		password.setName(name);
		password.setPath(path);
		password.setPathStr(pathStr);
		return password;
	}

	private AsycPack passwordPack(Password... passwords) {
		AsycPack pack = new AsycPack();
		pack.setPasswordList(new ArrayList<>(List.of(passwords)));
		return pack;
	}

	private String read(Path path) throws IOException {
		return Files.readString(path, StandardCharsets.UTF_8);
	}

	private Server inserted(int index) {
		return (Server) sql.inserted.stream().filter(Server.class::isInstance).toList().get(index);
	}

	@Test
	void outsidePemAndKeyAreStoredUnderImportCert() throws IOException {
		String outPem = out + "/a.pem";
		String outKey = out + "/a.key";
		service.setAsycPack(serverPack(server("1001", outPem, "PEM", outKey, "KEY")));

		assertEquals("PEM", read(homePath.resolve("importCert/1001.pem")));
		assertEquals("KEY", read(homePath.resolve("importCert/1001.key")));
		assertFalse(Files.exists(Path.of(outPem)));
		assertFalse(Files.exists(Path.of(outKey)));
		assertEquals(home + "importCert/1001.pem", inserted(0).getPem());
		assertEquals(home + "importCert/1001.key", inserted(0).getKey());
	}

	@Test
	void insidePemIsWrittenToOriginalPath() throws IOException {
		String pem = home + "cert/a.pem";
		service.setAsycPack(serverPack(server("1001", pem, "PEM", null, null)));

		assertEquals("PEM", read(homePath.resolve("cert/a.pem")));
		assertFalse(Files.exists(homePath.resolve("importCert/1001.pem")));
		assertEquals(pem, inserted(0).getPem());
	}

	@Test
	void insideWildcardPemIsWrittenToOriginalPath() throws IOException {
		org.junit.jupiter.api.Assumptions.assumeFalse(com.cym.utils.SystemTool.isWindows());
		String pem = home + ".acme.sh/*.example.com_ecc/fullchain.cer";
		service.setAsycPack(serverPack(server("1001", pem, "x", null, null)));

		assertEquals("x", read(homePath.resolve(".acme.sh/*.example.com_ecc/fullchain.cer")));
		assertFalse(Files.exists(homePath.resolve("importCert/1001.pem")));
		assertEquals(pem, inserted(0).getPem());
	}

	@Test
	void mixedPemAndKeyAreDecidedSeparately() throws IOException {
		String pem = home + "cert/a.pem";
		service.setAsycPack(serverPack(server("1001", pem, "PEM", "/etc/ssl/a.key", "KEY")));

		assertEquals("PEM", read(homePath.resolve("cert/a.pem")));
		assertEquals("KEY", read(homePath.resolve("importCert/1001.key")));
		assertFalse(Files.exists(homePath.resolve("importCert/1001.pem")));
		assertEquals(pem, inserted(0).getPem());
		assertEquals(home + "importCert/1001.key", inserted(0).getKey());
		assertFalse(Files.exists(Path.of("/etc/ssl/a.key")));
	}

	@Test
	void pemWithSpaceIsRelocated() {
		service.setAsycPack(serverPack(server("1001", home + "cert/a b.pem", "PEM", null, null)));

		assertFalse(Files.exists(homePath.resolve("cert/a b.pem")));
		assertFalse(Files.exists(homePath.resolve("cert/ab.pem")));
		assertTrue(Files.exists(homePath.resolve("importCert/1001.pem")));
		assertEquals(home + "importCert/1001.pem", inserted(0).getPem());
	}

	@Test
	void symlinkedPemIsRelocatedAndTargetUntouched() throws IOException {
		Path target = Files.writeString(out.resolve("t.pem"), "old");
		Files.createDirectories(homePath.resolve("cert"));
		createLink(homePath.resolve("cert/l.pem"), target);

		service.setAsycPack(serverPack(server("1001", home + "cert/l.pem", "PEM", null, null)));

		assertEquals("old", read(target));
		assertEquals("PEM", read(homePath.resolve("importCert/1001.pem")));
		assertEquals(home + "importCert/1001.pem", inserted(0).getPem());
	}

	@Test
	void relocationTargetBeingSymlinkIsSwallowed() throws IOException {
		Path target = Files.writeString(out.resolve("t.pem"), "old");
		Files.createDirectories(homePath.resolve("importCert"));
		Path link = homePath.resolve("importCert/1001.pem");
		createLink(link, target);

		assertDoesNotThrow(() -> service.setAsycPack(serverPack(server("1001", out + "/x.pem", "PEM", null, null))));

		assertEquals("old", read(target));
		assertTrue(Files.isSymbolicLink(link));
		assertEquals(home + "importCert/1001.pem", inserted(0).getPem());
		assertFalse(Files.exists(out.resolve("x.pem")));
	}

	@Test
	void emptyPemStrWritesNothingAndKeepsPath() {
		String outPem = out + "/a.pem";
		service.setAsycPack(serverPack(server("1001", outPem, "", null, null)));

		assertFalse(Files.exists(Path.of(outPem)));
		assertFalse(Files.exists(homePath.resolve("importCert")));
		assertEquals(outPem, inserted(0).getPem());
	}

	@Test
	void emptyPemWithPemStrWritesNothingAndKeepsEmptyPath() {
		assertDoesNotThrow(() -> service.setAsycPack(serverPack(server("1001", "", "PEM", null, null))));

		assertFalse(Files.exists(homePath.resolve("importCert")));
		assertEquals("", inserted(0).getPem());
	}

	@Test
	void relocatedFileSurvivesCertZipInSamePack() throws IOException {
		Path src = Files.createDirectories(tmp.resolve("zipsrc"));
		Files.writeString(src.resolve("keep.txt"), "k");
		File zip = ZipUtil.zip(src.toString(), tmp.resolve("c.zip").toString(), false);
		Files.createDirectories(homePath.resolve("temp"));
		AsycPack pack = serverPack(server("1001", out + "/a.pem", "PEM", null, null));
		pack.setCertZip(Base64.encode(FileUtil.readBytes(zip)));

		service.setAsycPack(pack);

		assertEquals("PEM", read(homePath.resolve("importCert/1001.pem")));
		assertTrue(Files.exists(homePath.resolve("cert/keep.txt")));
	}

	@Test
	void passwordPathIsIgnoredAndRecomputed() throws IOException {
		String evil = out + "/x";
		service.setAsycPack(passwordPack(password("u1", evil, "secret")));

		assertEquals("secret", read(homePath.resolve("password/u1")));
		assertFalse(Files.exists(Path.of(evil)));
		Password row = (Password) sql.inserted.get(0);
		assertEquals(home + "password/u1", row.getPath());
	}

	@Test
	void passwordWithoutPathStrWritesNothingButPathIsRecomputed() {
		service.setAsycPack(passwordPack(password("u1", out + "/x", null)));

		assertFalse(Files.exists(homePath.resolve("password/u1")));
		assertEquals(home + "password/u1", ((Password) sql.inserted.get(0)).getPath());
	}

	@Test
	void passwordNameTraversalIsRejected() {
		AsycPackWriteException error = assertThrows(AsycPackWriteException.class,
				() -> service.setAsycPack(passwordPack(password("../x", "/whatever", "secret"))));

		assertEquals("passwordList", error.getSegment());
		assertFalse(Files.exists(homePath.resolve("x")));
		assertFalse(Files.exists(homePath.resolve("password/../x")));
		assertFalse(Files.exists(tmp.resolve("x")));
		Path passwordDir = homePath.resolve("password");
		try (var files = Files.exists(passwordDir) ? Files.list(passwordDir) : java.util.stream.Stream.empty()) {
			assertEquals(0, files.count());
		} catch (IOException e) {
			throw new RuntimeException(e);
		}
		try (var files = Files.list(tmp)) {
			assertEquals(java.util.Set.of("home", "out"), files.map(f -> f.getFileName().toString()).collect(java.util.stream.Collectors.toSet()));
		} catch (IOException e) {
			throw new RuntimeException(e);
		}
		assertFalse(error.getMessage() != null && error.getMessage().contains("../x"));
	}

	@Test
	void passwordTargetSymlinkIsRejected() throws IOException {
		Path target = Files.writeString(out.resolve("t"), "old");
		Files.createDirectories(homePath.resolve("password"));
		createLink(homePath.resolve("password/u1"), target);

		AsycPackWriteException error = assertThrows(AsycPackWriteException.class,
				() -> service.setAsycPack(passwordPack(password("u1", null, "secret"))));

		assertEquals("passwordList", error.getSegment());
		assertEquals("old", read(target));
	}

	@Test
	void blankPasswordContentDoesNotResolvePath() {
		String name = "a" + (char) 0 + "b";
		assertDoesNotThrow(() -> service.setAsycPack(passwordPack(password(name, null, null))));

		assertEquals(home + "password/" + name, ((Password) sql.inserted.get(0)).getPath());
	}

	@Test
	void rejectionLeavesSegmentTableUntouched() {
		String outFirst = out + "/first.pem";
		Server first = server("1001", outFirst, "PEM", null, null);
		AsycPackWriteException serverError = assertThrows(AsycPackWriteException.class,
				() -> service.setAsycPack(serverPack(first, server("../1", out + "/a.pem", "PEM", null, null))));
		assertEquals("serverList", serverError.getSegment());
		assertEquals(outFirst, first.getPem());
		assertTrue(serverError.getCause().getMessage().contains("item 2"));
		assertFalse(sql.deleted.contains(Server.class));
		assertFalse(Files.exists(out.resolve("a.pem")));

		AsycPackWriteException passwordError = assertThrows(AsycPackWriteException.class,
				() -> service.setAsycPack(passwordPack(password("../x", null, "secret"))));
		assertEquals("passwordList", passwordError.getSegment());
		assertFalse(sql.deleted.contains(Password.class));
	}

	@Test
	void relativeHomeInsidePemKeepsPath() {
		useRelativeHome();
		service.setAsycPack(serverPack(server("1001", rel + "/cert/a.pem", "x", null, null)));

		assertEquals("x", readRel(rel + "/cert/a.pem"));
		assertEquals(rel + "/cert/a.pem", inserted(0).getPem());
		assertFalse(FileUtil.file(rel + "/importCert/1001.pem").exists());
	}

	@Test
	void relativeHomeOutsidePemIsRelocated() {
		useRelativeHome();
		String outPem = out + "/e602.pem";
		service.setAsycPack(serverPack(server("1001", outPem, "PEM", null, null)));

		assertEquals("PEM", readRel(rel + "/importCert/1001.pem"));
		assertFalse(Files.exists(Path.of(outPem)));
		assertEquals(rel + "/importCert/1001.pem", inserted(0).getPem());
	}

	@Test
	void relativeHomeTraversalPemIsRelocated() {
		useRelativeHome();
		service.setAsycPack(serverPack(server("1001", rel + "/cert/../a.pem", "PEM", null, null)));

		assertEquals("PEM", readRel(rel + "/importCert/1001.pem"));
		assertFalse(FileUtil.file(rel + "/a.pem").exists());
		assertEquals(rel + "/importCert/1001.pem", inserted(0).getPem());
	}

	@Test
	void relativeHomePasswordIsWrittenAndRecorded() {
		useRelativeHome();
		service.setAsycPack(passwordPack(password("u1", null, "u1:abc")));

		assertEquals("u1:abc", readRel(rel + "/password/u1"));
		assertEquals(rel + "/password/u1", ((Password) sql.inserted.get(0)).getPath());
	}

	@Test
	void relativeHomePasswordSymlinkIsRejected() throws IOException {
		useRelativeHome();
		Path target = Files.writeString(out.resolve("t"), "old");
		createLink(FileUtil.file(rel + "/password/u1").toPath(), target);

		AsycPackWriteException error = assertThrows(AsycPackWriteException.class,
				() -> service.setAsycPack(passwordPack(password("u1", null, "u1:abc"))));

		assertEquals("passwordList", error.getSegment());
		assertEquals("old", read(target));
	}

	@Test
	void relativeHomeRelocationTargetSymlinkIsSwallowed() throws IOException {
		useRelativeHome();
		Path target = Files.writeString(out.resolve("t.pem"), "old");
		Path link = FileUtil.file(rel + "/importCert/1001.pem").toPath();
		createLink(link, target);

		assertDoesNotThrow(() -> service.setAsycPack(serverPack(server("1001", out + "/x.pem", "PEM", null, null))));

		assertEquals("old", read(target));
		assertTrue(Files.isSymbolicLink(link));
		assertEquals(rel + "/importCert/1001.pem", inserted(0).getPem());
		assertFalse(new File(rel).exists());
	}

	private static String zipBase64(String entryName) throws IOException {
		java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
		try (java.util.zip.ZipOutputStream zos = new java.util.zip.ZipOutputStream(bytes)) {
			zos.putNextEntry(new java.util.zip.ZipEntry(entryName));
			zos.write("evil".getBytes(StandardCharsets.UTF_8));
			zos.closeEntry();
		}
		return Base64.encode(bytes.toByteArray());
	}

	private void assertZipRejected(String segment, String entryName, Path... mustNotExist) throws IOException {
		Files.createDirectories(homePath.resolve("temp"));
		Path keep = "certZip".equals(segment) ? homePath.resolve("cert/keep.pem") : homePath.resolve(".acme.sh/keep");
		Files.createDirectories(keep.getParent());
		Files.writeString(keep, "keep");
		AsycPack pack = new AsycPack();
		String zip = zipBase64(entryName);
		if ("certZip".equals(segment)) {
			pack.setCertZip(zip);
		} else {
			pack.setAcmeZip(zip);
		}

		AsycPackWriteException error = assertThrows(AsycPackWriteException.class, () -> service.setAsycPack(pack));

		assertEquals(segment, error.getSegment());
		assertTrue(Files.exists(keep), "target dir must not be cleared");
		try (var leftovers = Files.list(homePath.resolve("temp"))) {
			assertEquals(0, leftovers.count(), "no leftover zip in temp");
		}
		for (Path path : mustNotExist) {
			assertFalse(Files.exists(path), path.toString());
		}
	}

	@Test
	void parentZipEntryStaysInside() throws IOException {
		for (String segment : new String[] { "certZip", "acmeZip" }) {
			assertZipRejected(segment, "../evil.txt", homePath.resolve("evil.txt"), tmp.resolve("evil.txt"));
		}
	}

	@Test
	void absoluteZipEntryStaysInside() throws IOException {
		for (String segment : new String[] { "certZip", "acmeZip" }) {
			assertZipRejected(segment, out + "/abs.txt", out.resolve("abs.txt"), homePath.resolve("evil.txt"), tmp.resolve("evil.txt"));
		}
	}

	private static void createLink(Path link, Path target) throws IOException {
		try {
			Files.createSymbolicLink(link, target);
		} catch (UnsupportedOperationException | IOException e) {
			org.junit.jupiter.api.Assumptions.abort("symbolic links unavailable: " + e);
		}
	}

	private static final class RecordingSqlHelper extends SqlHelper {
		final List<Class<?>> deleted = new ArrayList<>();
		final List<Object> inserted = new ArrayList<>();

		@Override
		public void deleteByQuery(ConditionWrapper condition, Class<?> type) {
			deleted.add(type);
		}

		@Override
		public <T> void insertAll(List<T> rows) {
			for (T row : rows) {
				inserted.add(row);
			}
		}
	}
}
