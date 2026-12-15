package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** E-537：三個驗證入口共用 writeTempConf，直接守住 helper 本身 */
class ConfServiceWriteTempConfTest {
	@TempDir
	Path home;

	@Test
	void writesConfSubFilesAndLogsDirIntoFreshTemp() throws Exception {
		String homeStr = home.toString().replace('\\', '/') + "/";
		Files.createDirectories(home.resolve("temp/old"));

		String fileTemp = new ConfService().writeTempConf(homeStr, "http { include conf.d/a.conf; }",
				List.of("server { listen 80; }"), List.of("a.conf"));

		assertEquals(homeStr + "temp/nginx.conf", fileTemp);
		assertEquals("http { include conf.d/a.conf; }", Files.readString(home.resolve("temp/nginx.conf")));
		assertEquals("server { listen 80; }", Files.readString(home.resolve("temp/conf.d/a.conf")));
		assertTrue(Files.isDirectory(home.resolve("temp/logs")));
		assertFalse(Files.exists(home.resolve("temp/old")), "temp 每次整個重建");
	}

	@Test
	void replaceRejectsAllChildrenBeforeTouchingExistingFiles() throws Exception {
		Path main = Files.writeString(home.resolve("nginx.conf"), "original");
		Path keep = Files.writeString(Files.createDirectory(home.resolve("conf.d")).resolve("keep.conf"), "keep");
		ConfService service = new ConfService();
		for (List<String> names : List.of(List.of("good.conf", "nested/file.conf"), List.of("good.conf"))) {
			assertThrows(IllegalArgumentException.class, () -> service.replace(main.toString(), "new",
					List.of("one", "two"), names, false, null));
			assertEquals("original", Files.readString(main));
			assertEquals("keep", Files.readString(keep));
			assertFalse(Files.exists(keep.resolveSibling("good.conf")));
		}
	}

	@Test
	void normalizesSpacesOnlyInChildNames() throws Exception {
		Path dir = Files.createDirectory(home.resolve("a directory"));
		Path main = dir.resolve("my main.conf");
		new ConfService().replace(main.toString(), "main", List.of("content with spaces"), List.of("a b.conf"), false, null);
		assertEquals("main", Files.readString(main));
		assertEquals("content with spaces", Files.readString(dir.resolve("conf.d/a_b.conf")));
		assertFalse(Files.exists(home.resolve("a_directory")));
	}
}
