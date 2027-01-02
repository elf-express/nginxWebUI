package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFileAttributes;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class EnvFileTest {
	@TempDir
	Path dir;

	@Test
	void changesOnlyTheVersionLine() throws Exception {
		// 0x85 是中文 UTF-8 常見的位元組，也有不是 UTF-8 的位元組
		String before = "# NGINX_WEBUI_VERSION=1.1.1 註解\nPOSTGRES_PASSWORD='a=b #c'\n\n  TOKEN = 值\u4e05\u00ff \n";
		String after = "MY_NGINX_WEBUI_VERSION=2.2.2\nNGINX_WEBUI_VERSION_OLD=3.3.3\n#NGINX_WEBUI_VERSION=4.4.4\nLAST=no newline";
		assertChanged(before + "NGINX_WEBUI_VERSION=5.10.22\n" + after, before + "NGINX_WEBUI_VERSION=5.10.23\n" + after);

		byte[] raw = bytes(before);
		raw[raw.length - 2] = (byte) 0x85;
		Path file = Files.write(dir.resolve("raw.env"), concat(raw, bytes("NGINX_WEBUI_VERSION=latest\n"), new byte[] { (byte) 0xff, (byte) 0x85 }));
		EnvFile.setVersion(file, "5.10.23");
		assertArrayEquals(concat(raw, bytes("NGINX_WEBUI_VERSION=5.10.23\n"), new byte[] { (byte) 0xff, (byte) 0x85 }), Files.readAllBytes(file));
	}

	@Test
	void keepsTheLineStyle() throws Exception {
		assertChanged("A=1\r\nNGINX_WEBUI_VERSION=latest\r\nB=2\r\n", "A=1\r\nNGINX_WEBUI_VERSION=5.10.23\r\nB=2\r\n");
		assertChanged("export NGINX_WEBUI_VERSION=\"5.10.22\"   # pinned\nB=2\n", "export NGINX_WEBUI_VERSION=5.10.23   # pinned\nB=2\n");
		assertChanged(" NGINX_WEBUI_VERSION = 5.10.22", " NGINX_WEBUI_VERSION =5.10.23");
		assertChanged("\ufeffNGINX_WEBUI_VERSION=5.10.22\n", "\ufeffNGINX_WEBUI_VERSION=5.10.23\n");
	}

	@Test
	void aLoneCarriageReturnEndsTheValue() throws Exception {
		assertChanged("NGINX_WEBUI_VERSION=5.10.22\rA=2\nB=3\n", "NGINX_WEBUI_VERSION=5.10.23\rA=2\nB=3\n");
		assertChanged("NGINX_WEBUI_VERSION=5.10.22 # old\rA=2\r\n", "NGINX_WEBUI_VERSION=5.10.23 # old\rA=2\r\n");
	}

	@Test
	void changesTheLineThatCounts() throws Exception {
		assertChanged("NGINX_WEBUI_VERSION=1.1.1\nA=1\nexport NGINX_WEBUI_VERSION=2.2.2\nB=2\n",
				"NGINX_WEBUI_VERSION=1.1.1\nA=1\nexport NGINX_WEBUI_VERSION=5.10.23\nB=2\n");
	}

	@Test
	void appendsWhenMissing() throws Exception {
		assertChanged("", "NGINX_WEBUI_VERSION=5.10.23\n");
		assertChanged("A=1\n", "A=1\nNGINX_WEBUI_VERSION=5.10.23\n");
		assertChanged("A=1", "A=1\nNGINX_WEBUI_VERSION=5.10.23\n");
		assertChanged("A=1\r\nB=2", "A=1\r\nB=2\r\nNGINX_WEBUI_VERSION=5.10.23\r\n");
		assertChanged("# NGINX_WEBUI_VERSION=1.1.1\n", "# NGINX_WEBUI_VERSION=1.1.1\nNGINX_WEBUI_VERSION=5.10.23\n");

		Path missing = dir.resolve("missing.env");
		EnvFile.setVersion(missing, "5.10.23");
		assertEquals("NGINX_WEBUI_VERSION=5.10.23\n", Files.readString(missing));
	}

	@Test
	void keepsMode() throws Exception {
		for (String mode : List.of("rw-------", "rw-r-----", "rw-rw-r--", "r--r--r--")) {
			Path file = Files.writeString(dir.resolve("mode.env"), "NGINX_WEBUI_VERSION=latest\n");
			Files.setPosixFilePermissions(file, PosixFilePermissions.fromString(mode));
			PosixFileAttributes before = Files.readAttributes(file, PosixFileAttributes.class);
			EnvFile.setVersion(file, "5.10.23");
			PosixFileAttributes after = Files.readAttributes(file, PosixFileAttributes.class);
			assertEquals("NGINX_WEBUI_VERSION=5.10.23\n", Files.readString(file));
			assertEquals(mode, PosixFilePermissions.toString(after.permissions()));
			assertEquals(before.owner(), after.owner());
			assertEquals(before.group(), after.group());
			Files.delete(file);
		}
	}

	@Test
	void rollbackWritesTheRealOldVersion() throws Exception {
		assertChanged("A=1\nNGINX_WEBUI_VERSION=latest\n", "A=1\nNGINX_WEBUI_VERSION=5.10.22\n", "5.10.22");
		assertChanged("NGINX_WEBUI_VERSION=\nA=1\n", "NGINX_WEBUI_VERSION=5.10.22\nA=1\n", "5.10.22");
		assertChanged("NGINX_WEBUI_VERSION=   \nA=1\n", "NGINX_WEBUI_VERSION=5.10.22\nA=1\n", "5.10.22");
		assertChanged("A=1\n", "A=1\nNGINX_WEBUI_VERSION=5.10.22\n", "5.10.22");
	}

	@Test
	void followsALinkInsteadOfReplacingIt() throws Exception {
		Path real = Files.writeString(Files.createDirectory(dir.resolve("shared")).resolve("prod.env"), "NGINX_WEBUI_VERSION=latest\n");
		Path link = Files.createSymbolicLink(dir.resolve(".env"), Path.of("shared/prod.env"));
		EnvFile.setVersion(link, "5.10.23");
		assertTrue(Files.isSymbolicLink(link));
		assertEquals("NGINX_WEBUI_VERSION=5.10.23\n", Files.readString(real));

		// 連到沒有掛進來的地方：不能在這裡另外建一個檔就當成寫好了
		Path dangling = Files.createSymbolicLink(dir.resolve("dangling.env"), dir.resolve("not-mounted/prod.env"));
		assertThrows(IOException.class, () -> EnvFile.setVersion(dangling, "5.10.23"));
		assertTrue(Files.isSymbolicLink(dangling));
		assertFalse(Files.exists(dir.resolve("not-mounted"), LinkOption.NOFOLLOW_LINKS));
	}

	@Test
	void aFailureLeavesTheFileAndNoCopyBehind() throws Exception {
		Path file = Files.writeString(dir.resolve("prod.env"), "NGINX_WEBUI_VERSION=latest\nPOSTGRES_PASSWORD=x\n");
		for (String version : new String[] { null, "", "latest", "5.10", "5.10.23\nA=1" }) {
			assertThrows(IOException.class, () -> EnvFile.setVersion(file, version));
		}
		assertThrows(IOException.class, () -> EnvFile.setVersion(Files.createDirectory(dir.resolve("folder.env")), "5.10.23"));
		// 改名失敗：目標換成刪不掉的資料夾
		Path blocked = Files.createDirectories(dir.resolve("blocked/child")).getParent();
		assertThrows(IOException.class, () -> EnvFile.replace(blocked, bytes("secret"), Files.readAttributes(file, PosixFileAttributes.class),
				PosixFilePermissions.fromString("rw-------")));
		assertEquals("NGINX_WEBUI_VERSION=latest\nPOSTGRES_PASSWORD=x\n", Files.readString(file));
		try (var files = Files.list(dir)) {
			assertEquals(List.of("blocked", "folder.env", "prod.env"), files.map(path -> path.getFileName().toString()).sorted().toList());
		}
	}

	@Test
	void picksTheLastFileThatSetsTheVersion() throws Exception {
		Path first = Files.writeString(dir.resolve("1.env"), "NGINX_WEBUI_VERSION=1.1.1\n");
		Path second = Files.writeString(dir.resolve("2.env"), "NGINX_WEBUI_VERSION=2.2.2\n");
		Path third = Files.writeString(dir.resolve("3.env"), "A=1\n");
		EnvFile.setVersion(List.of(first, second, third), "5.10.23");
		assertEquals("NGINX_WEBUI_VERSION=1.1.1\n", Files.readString(first));
		assertEquals("NGINX_WEBUI_VERSION=5.10.23\n", Files.readString(second));
		assertEquals("A=1\n", Files.readString(third));

		Files.writeString(first, "B=1\n");
		EnvFile.setVersion(List.of(first, third), "5.10.23");
		assertEquals("B=1\n", Files.readString(first));
		assertEquals("A=1\nNGINX_WEBUI_VERSION=5.10.23\n", Files.readString(third));
	}

	private void assertChanged(String before, String after) throws IOException {
		assertChanged(before, after, "5.10.23");
	}

	private void assertChanged(String before, String after, String version) throws IOException {
		Path file = Files.writeString(dir.resolve("test.env"), before);
		EnvFile.setVersion(file, version);
		assertArrayEquals(bytes(after), Files.readAllBytes(file), () -> {
			try {
				return Files.readString(file, StandardCharsets.ISO_8859_1);
			} catch (IOException e) {
				return e.toString();
			}
		});
	}

	private static byte[] bytes(String text) {
		return text.getBytes(StandardCharsets.UTF_8);
	}

	private static byte[] concat(byte[]... parts) {
		var all = new java.io.ByteArrayOutputStream();
		for (byte[] part : parts) {
			all.writeBytes(part);
		}
		return all.toByteArray();
	}
}
