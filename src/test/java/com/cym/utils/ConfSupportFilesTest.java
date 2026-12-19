package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/** E-634：周邊設定檔（fastcgi.conf 等 8 個）只在不存在時建立，不覆寫使用者改過的 */
class ConfSupportFilesTest {
	private static final List<String> EIGHT = List.of("koi-utf", "koi-win", "mime.types", "scgi_params",
			"uwsgi_params", "win-utf", "fastcgi.conf", "fastcgi_params");

	@TempDir
	Path tmp;

	@Test
	void emptyDirGetsAllEight() throws Exception {
		List<String> written = ConfSupportFiles.writeMissing(tmp.toFile());
		assertEquals(8, written.size());
		assertEquals(EIGHT, written.stream().sorted((a, b) -> Integer.compare(EIGHT.indexOf(a), EIGHT.indexOf(b))).toList());
		for (String name : EIGHT) {
			assertTrue(Files.exists(tmp.resolve(name)), name);
			assertTrue(Files.size(tmp.resolve(name)) > 0, name);
		}
	}

	@Test
	void halfFullDirKeepsExistingFiles() throws Exception {
		Files.writeString(tmp.resolve("mime.types"), "# mine");
		List<String> written = ConfSupportFiles.writeMissing(tmp.toFile());
		assertEquals("# mine", Files.readString(tmp.resolve("mime.types")));
		assertTrue(Files.size(tmp.resolve("fastcgi.conf")) > 0);
		assertEquals(7, written.size());
		assertFalse(written.contains("mime.types"));
		assertTrue(written.contains("fastcgi.conf"));
	}

	@Test
	void secondCallWritesNothing() throws Exception {
		ConfSupportFiles.writeMissing(tmp.toFile());
		byte[][] before = new byte[EIGHT.size()][];
		for (int i = 0; i < EIGHT.size(); i++) {
			before[i] = Files.readAllBytes(tmp.resolve(EIGHT.get(i)));
		}
		assertTrue(ConfSupportFiles.writeMissing(tmp.toFile()).isEmpty());
		for (int i = 0; i < EIGHT.size(); i++) {
			assertTrue(java.util.Arrays.equals(before[i], Files.readAllBytes(tmp.resolve(EIGHT.get(i)))), EIGHT.get(i));
		}
	}

	@Test
	void missingTargetDirIsCreated() throws Exception {
		Path dir = tmp.resolve("a/b/c");
		assertEquals(8, ConfSupportFiles.writeMissing(dir.toFile()).size());
		assertTrue(Files.exists(dir.resolve("fastcgi.conf")));
	}

	@Test
	@DisabledOnOs(OS.WINDOWS)
	void danglingSymlinkIsNotWrittenThrough() throws Exception {
		Path outside = tmp.resolve("outside/x");
		Path dir = Files.createDirectory(tmp.resolve("site"));
		Files.createDirectories(outside.getParent());
		Files.createSymbolicLink(dir.resolve("fastcgi.conf"), outside);
		List<String> written = ConfSupportFiles.writeMissing(dir.toFile());
		assertFalse(Files.exists(outside), "不可沿著連結寫到別處");
		assertFalse(written.contains("fastcgi.conf"));
		assertEquals(7, written.size());
	}

	@Test
	@DisabledOnOs(OS.WINDOWS)
	void symlinkedTargetDirGetsAllEight() throws Exception {
		Path real = Files.createDirectory(tmp.resolve("real"));
		Path link = Files.createSymbolicLink(tmp.resolve("link"), real);
		List<String> written = ConfSupportFiles.writeMissing(link.toFile());
		assertEquals(8, written.size());
		for (String name : EIGHT) {
			assertTrue(Files.exists(real.resolve(name)), name);
		}
		assertTrue(Files.isSymbolicLink(link));
	}
}
