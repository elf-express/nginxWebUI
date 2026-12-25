package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.ext.AsycPack;
import com.cym.model.Password;
import com.cym.model.Server;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.RandomUtil;

class ImportFileGuardTest {
	@TempDir
	Path tmp;
	@TempDir
	Path outside;

	String home;
	String rel;

	@BeforeEach
	void setUp() throws IOException {
		rel = "e602rel-" + RandomUtil.randomString(8);
		home = tmp.toString().replace('\\', '/') + "/";
		Files.createDirectories(tmp.resolve("cert"));
		Files.createDirectories(tmp.resolve("password"));
	}

	@AfterEach
	void deleteRelativeHome() {
		FileUtil.del(FileUtil.file(rel));
		FileUtil.del(new java.io.File(rel));
	}

	private boolean inside(String path) {
		return ImportFileGuard.insideTarget(home, path, ImportFileGuard.CERT_DIRS) != null;
	}

	@Test
	void insideFixedDirs() {
		assertTrue(inside(home + "cert/a.pem"));
		assertTrue(inside(ImportFileGuard.certWritePath(home + ".acme.sh/*.example.com_ecc/fullchain.cer")));
		assertTrue(inside(home + "importCert/1.pem"));
		assertEquals(tmp.resolve("cert/a.pem").toAbsolutePath().normalize(),
				ImportFileGuard.insideTarget(home, home + "cert/a.pem", ImportFileGuard.CERT_DIRS));
	}

	@Test
	void outsideFixedDirs() {
		assertFalse(inside("/etc/ssl/a.pem"));
		assertFalse(inside(home + "cert/../a.pem"));
		assertFalse(inside(home + "cert2/a.pem"));
		assertFalse(inside(home + "cert/"));
		assertFalse(inside("/other/nginxWebUI/cert/a.pem"));
		assertFalse(inside("cert/a.pem"));
		assertFalse(inside(null));
		assertFalse(inside(""));
	}

	@Test
	void forbiddenCharactersAreOutside() {
		for (String c : new String[] { "\n", ";", "{", "$", "}", " ", "\t", "&", "?", "<", ">", "|", "\"", "#", "'", "`", "\u0000", "\u007F", "\r", "\u000B", "\f" }) {
			assertFalse(inside(home + "cert/a" + c + "b.pem"), "char " + (int) c.charAt(0));
		}
	}

	@Test
	void backslashFormIsInside() {
		assertTrue(inside(home + "cert\\a.pem"));
		assertTrue(inside(home.replace('/', '\\') + "cert\\a.pem"));
	}

	@Test
	void symlinkedDirectoryIsOutside() throws IOException {
		Path link = tmp.resolve("cert/link");
		assumeSymlink(link, outside);
		assertFalse(inside(home + "cert/link/a.pem"));
	}

	@Test
	void symlinkedFileIsOutside() throws IOException {
		Path target = Files.writeString(outside.resolve("t.pem"), "old");
		Path link = tmp.resolve("cert/l.pem");
		assumeSymlink(link, target);
		assertFalse(inside(home + "cert/l.pem"));
	}

	@Test
	void symlinkedFixedDirItselfIsAllowed() throws IOException {
		Path real = Files.createDirectories(outside.resolve("acme"));
		Path link = tmp.resolve(".acme.sh");
		assumeSymlink(link, real);
		assertTrue(inside(home + ".acme.sh/a.pem"));
	}

	@Test
	void anyCharsVariantSkipsOnlyTheCharacterRule() throws IOException {
		List<String> dirs = List.of(ImportFileGuard.PASSWORD_DIR);
		String special = home + "password/a{b}$c";
		assertEquals(tmp.resolve("password/a{b}$c").toAbsolutePath().normalize(),
				ImportFileGuard.insideTargetAnyChars(home, special, dirs));
		assertNull(ImportFileGuard.insideTarget(home, special, dirs));

		assertNull(ImportFileGuard.insideTargetAnyChars(home, home + "password/../x", dirs));
		assertNull(ImportFileGuard.insideTargetAnyChars(home, home + "password/", dirs));
		Path target = Files.writeString(outside.resolve("t"), "old");
		assumeSymlink(tmp.resolve("password/l"), target);
		assertNull(ImportFileGuard.insideTargetAnyChars(home, home + "password/l", dirs));
	}

	private boolean insideRel(String relHome, String path) {
		return ImportFileGuard.insideTarget(relHome, path, ImportFileGuard.CERT_DIRS) != null;
	}

	private void mkRel(String sub) {
		FileUtil.mkdir(FileUtil.file(rel + "/" + sub));
	}

	@Test
	void relativeHomeInside() {
		mkRel("cert");
		String relHome = rel + "/";
		Path expected = FileUtil.file(rel + "/cert/a.pem").toPath().toAbsolutePath().normalize();
		for (String path : new String[] { rel + "/cert/a.pem", "./" + rel + "/cert/a.pem", FileUtil.file(rel + "/cert/a.pem").getAbsolutePath() }) {
			assertEquals(expected, ImportFileGuard.insideTarget(relHome, path, ImportFileGuard.CERT_DIRS), path);
		}
	}

	@Test
	void relativeHomeOutside() {
		mkRel("cert");
		String relHome = rel + "/";
		for (String path : new String[] { rel + "/cert/../a.pem", rel + "/cert2/a.pem", "../x.pem", "x.pem" }) {
			assertFalse(insideRel(relHome, path), path);
		}
	}

	@Test
	void relativeHomeSymlinkIsOutside() throws IOException {
		mkRel("cert");
		Path target = Files.writeString(outside.resolve("t.pem"), "old");
		assumeSymlink(FileUtil.file(rel + "/cert/l.pem").toPath(), target);
		assertFalse(insideRel(rel + "/", rel + "/cert/l.pem"));
	}

	@Test
	void relativeHomeCheck() throws IOException {
		mkRel("cert");
		mkRel("password");
		String relHome = rel + "/";
		assertNull(ImportFileGuard.check(relHome, pack(List.of(server("../1", rel + "/cert/a.pem", "PEM", null, null)), null)));
		Path target = Files.writeString(outside.resolve("t"), "old");
		assumeSymlink(FileUtil.file(rel + "/password/u1").toPath(), target);
		UpstreamPackValidator.Rejection r = ImportFileGuard.check(relHome, pack(null, List.of(password("u1", "u1:abc"))));
		assertNotNull(r);
		assertEquals("passwordList", r.list());
		assertEquals(1, r.index());
		assertEquals("name", r.field());
		assertEquals("old", Files.readString(target));
	}

	@Test
	void dotSlashRelativeHome() {
		mkRel("cert");
		String relHome = "./" + rel + "/";
		assertTrue(insideRel(relHome, "./" + rel + "/cert/a.pem"));
		assertTrue(insideRel(relHome, rel + "/cert/a.pem"));
	}

	private void assumeSymlink(Path link, Path target) throws IOException {
		try {
			Files.createSymbolicLink(link, target);
		} catch (UnsupportedOperationException | IOException | SecurityException e) {
			Assumptions.assumeTrue(false, "symlinks not supported: " + e);
		}
	}

	private Server server(String id, String pem, String pemStr, String key, String keyStr) {
		Server s = new Server();
		s.setId(id);
		s.setPem(pem);
		s.setPemStr(pemStr);
		s.setKey(key);
		s.setKeyStr(keyStr);
		return s;
	}

	private Password password(String name, String pathStr) {
		Password p = new Password();
		p.setName(name);
		p.setPathStr(pathStr);
		return p;
	}

	private AsycPack pack(List<Server> servers, List<Password> passwords) {
		AsycPack pack = new AsycPack();
		pack.setServerList(servers);
		pack.setPasswordList(passwords);
		return pack;
	}

	private void assertRejected(AsycPack pack, String list, int index, String field) {
		UpstreamPackValidator.Rejection r = ImportFileGuard.check(home, pack);
		assertNotNull(r);
		assertEquals(list, r.list());
		assertEquals(index, r.index());
		assertEquals(field, r.field());
	}

	@Test
	void invalidPasswordNamesAreRejected() {
		for (String name : new String[] { "../x", "a/b", "a\\b", "", null, "a b", "a;b" }) {
			assertRejected(pack(null, List.of(password("ok", "x"), password(name, "x"))), "passwordList", 2, "name");
		}
	}

	@Test
	void validPasswordNamePasses() {
		assertNull(ImportFileGuard.check(home, pack(null, List.of(password("u1", "x")))));
	}

	@Test
	void invalidServerIdOnlyMattersWhenRelocated() {
		String out = "/etc/ssl/a.pem";
		for (String id : new String[] { "../1", null, "a".repeat(65) }) {
			assertRejected(pack(List.of(server("1", null, null, null, null), server(id, out, "PEM", null, null)), null), "serverList", 2, "id");
		}
		assertRejected(pack(List.of(server("../1", null, null, "/etc/k.key", "KEY")), null), "serverList", 1, "id");
		// not relocated: inside dir, empty content, empty path
		assertNull(ImportFileGuard.check(home, pack(List.of(
				server("../1", home + "cert/a.pem", "PEM", home + "cert/a.key", "KEY"),
				server("../2", out, "", null, null),
				server("../3", null, "PEM", null, null)), null)));
		assertNull(ImportFileGuard.check(home, pack(List.of(server("a_B-9", out, "PEM", null, null)), null)));
	}

	@Test
	void pemThroughSymlinkNeedsRelocation() throws IOException {
		Path target = Files.writeString(outside.resolve("t.pem"), "old");
		assumeSymlink(tmp.resolve("cert/l.pem"), target);
		assertRejected(pack(List.of(server("../1", home + "cert/l.pem", "PEM", null, null)), null), "serverList", 1, "id");
	}

	@Test
	void passwordTargetSymlink() throws IOException {
		Path target = Files.writeString(outside.resolve("t"), "old");
		assumeSymlink(tmp.resolve("password/u1"), target);
		assertRejected(pack(null, List.of(password("u1", "x"))), "passwordList", 1, "name");
		assertNull(ImportFileGuard.check(home, pack(null, List.of(password("u1", "")))));
		assertNull(ImportFileGuard.check(home, pack(null, List.of(password("u1", null)))));
	}

	@Test
	void serverListIsReportedBeforePasswordList() {
		assertRejected(pack(List.of(server("../1", "/etc/a.pem", "PEM", null, null)), List.of(password("../x", "x"))), "serverList", 1, "id");
	}

	@Test
	void nullServerRowIsRejected() {
		assertRejected(pack(Arrays.asList(server("1", null, null, null, null), null), null), "serverList", 2, "id");
	}

	@Test
	void nullPasswordRowIsRejected() {
		assertRejected(pack(null, Arrays.asList(password("ok", "x"), null)), "passwordList", 2, "name");
	}

	@Test
	void nullListsAreSkipped() {
		assertNull(ImportFileGuard.check(home, pack(null, null)));
	}

	@Test
	void certWritePathKeepsStarOnNonWindows() {
		if (!SystemTool.isWindows()) {
			assertEquals("/a/*.b", ImportFileGuard.certWritePath("/a/*.b"));
		}
		assertNull(ImportFileGuard.certWritePath(null));
	}

	@Test
	void messageFillsListIndexField() {
		MessageUtils m = new MessageUtils() {
			@Override
			public String get(String key) {
				return "{0}|{1}|{2}";
			}
		};
		assertEquals("passwordList|3|name", ImportFileGuard.message(m, new UpstreamPackValidator.Rejection("passwordList", 3, "name")));
	}
}
