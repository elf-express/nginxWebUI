package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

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

	@Test
	void entriesEscapingTargetDirAreRejected() throws Exception {
		ByteArrayOutputStream bytes = new ByteArrayOutputStream();
		try (ZipOutputStream zip = new ZipOutputStream(bytes)) {
			for (String name : List.of("..", "../evil.conf", "sub/../../evil.conf", "..\\evil.conf", "mime.types")) {
				zip.putNextEntry(new ZipEntry(name));
				zip.write(name.getBytes(StandardCharsets.UTF_8));
				zip.closeEntry();
			}
		}
		Path dir = Files.createDirectory(tmp.resolve("site"));
		List<String> written = ConfSupportFiles.writeMissing(dir.toFile(), () -> new ByteArrayInputStream(bytes.toByteArray()));
		assertEquals(List.of("mime.types"), written, "只有合法名稱的項目會寫出");
		try (Stream<Path> inside = Files.list(dir); Stream<Path> outside = Files.list(tmp)) {
			assertEquals(List.of(dir.resolve("mime.types")), inside.toList());
			assertEquals(List.of(dir), outside.toList(), "目標目錄之外不可多出檔案");
		}
	}

	// ---- 寫到一半失敗不可留下殘檔 ----

	private static byte[] confZipBytes() throws IOException {
		try (InputStream in = ConfSupportFiles.class.getClassLoader().getResourceAsStream("conf.zip")) {
			return in.readAllBytes();
		}
	}

	private static Map<String, byte[]> expectedContents() throws IOException {
		Map<String, byte[]> m = new LinkedHashMap<>();
		try (ZipInputStream z = new ZipInputStream(new ByteArrayInputStream(confZipBytes()))) {
			ZipEntry e;
			while ((e = z.getNextEntry()) != null) {
				m.put(e.getName(), z.readAllBytes());
			}
		}
		return m;
	}

	/** 壓縮檔位元組讀到 failAt 之後就丟 IOException，模擬磁碟寫到一半、串流中斷 */
	private static InputStream failingAfter(byte[] zip, int failAt, IOException failure) {
		return new InputStream() {
			private int pos;

			@Override
			public int read() throws IOException {
				byte[] one = new byte[1];
				int n = read(one, 0, 1);
				return n < 0 ? -1 : one[0] & 0xff;
			}

			@Override
			public int read(byte[] b, int off, int len) throws IOException {
				if (pos >= failAt) {
					throw failure;
				}
				if (pos >= zip.length) {
					return -1;
				}
				int n = Math.min(len, Math.min(failAt - pos, zip.length - pos));
				System.arraycopy(zip, pos, b, off, n);
				pos += n;
				return n;
			}
		};
	}

	/** 讓 mime.types 的資料讀到一半（本地檔頭之後約 300 bytes）就中斷 */
	private static int failPointInsideMimeTypes(byte[] zip) {
		byte[] name = "mime.types".getBytes(StandardCharsets.US_ASCII);
		for (int i = 0; i + name.length <= zip.length; i++) {
			if (Arrays.equals(Arrays.copyOfRange(zip, i, i + name.length), name)) {
				return i + name.length + 300;
			}
		}
		throw new IllegalStateException("mime.types not in conf.zip");
	}

	@Test
	void failureMidWriteRemovesPartialFileAndKeepsEarlierOnes() throws Exception {
		byte[] zip = confZipBytes();
		IOException boom = new IOException("simulated disk failure");
		UncheckedIOException thrown = assertThrows(UncheckedIOException.class,
				() -> ConfSupportFiles.writeMissing(tmp.toFile(), () -> failingAfter(zip, failPointInsideMimeTypes(zip), boom)));
		assertSame(boom, thrown.getCause());

		Map<String, byte[]> expected = expectedContents();
		Path mime = tmp.resolve("mime.types");
		assertFalse(Files.exists(mime), "寫到一半失敗的檔案必須被刪掉，殘留 "
				+ (Files.exists(mime) ? Files.size(mime) : 0) + " bytes（完整 " + expected.get("mime.types").length + "）");
		for (String done : List.of("koi-utf", "koi-win")) {
			assertArrayEquals(expected.get(done), Files.readAllBytes(tmp.resolve(done)), done + " 在失敗之前已寫完，要保留");
		}

		// 之後正常呼叫一次要補齊，且內容與壓縮檔內一致
		List<String> written = ConfSupportFiles.writeMissing(tmp.toFile());
		assertEquals(6, written.size());
		assertTrue(written.contains("mime.types"));
		for (String name : EIGHT) {
			assertArrayEquals(expected.get(name), Files.readAllBytes(tmp.resolve(name)), name);
		}
	}

	@Test
	void failureKeepsPreExistingFileUntouched() throws Exception {
		byte[] zip = confZipBytes();
		Files.writeString(tmp.resolve("mime.types"), "# mine");
		IOException boom = new IOException("simulated disk failure");
		UncheckedIOException thrown = assertThrows(UncheckedIOException.class,
				() -> ConfSupportFiles.writeMissing(tmp.toFile(), () -> failingAfter(zip, failPointInsideMimeTypes(zip), boom)));
		assertSame(boom, thrown.getCause());
		assertEquals("# mine", Files.readString(tmp.resolve("mime.types")));
	}

	@Test
	void failureWhileWritingNextToPreExistingFileKeepsItAndRemovesOnlyPartial() throws Exception {
		// mime.types 已存在（跳過），失敗發生在它之後的 scgi_params 寫到一半
		byte[] zip = confZipBytes();
		Files.writeString(tmp.resolve("mime.types"), "# mine");
		byte[] name = "scgi_params".getBytes(StandardCharsets.US_ASCII);
		int failAt = -1;
		for (int i = 0; i + name.length <= zip.length && failAt < 0; i++) {
			if (Arrays.equals(Arrays.copyOfRange(zip, i, i + name.length), name)) {
				failAt = i + name.length + 100;
			}
		}
		int at = failAt;
		IOException boom = new IOException("simulated disk failure");
		UncheckedIOException thrown = assertThrows(UncheckedIOException.class,
				() -> ConfSupportFiles.writeMissing(tmp.toFile(), () -> failingAfter(zip, at, boom)));
		assertSame(boom, thrown.getCause());
		assertEquals("# mine", Files.readString(tmp.resolve("mime.types")));
		assertFalse(Files.exists(tmp.resolve("scgi_params")), "scgi_params 寫到一半失敗，不可留下殘檔");
	}
}
