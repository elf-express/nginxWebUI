package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Locale;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** 首頁儀表板的 access.log 有界讀取：時間邊界、壞行、缺檔、截斷、未寫完的最後一行、讀取中追加 */
class DashboardTrafficReaderTest {
	private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("dd/MMM/yyyy:HH:mm:ss Z", Locale.ENGLISH)
			.withZone(ZoneOffset.UTC);
	private static final Instant FROM = Instant.parse("2026-12-04T00:00:00Z");
	private static final Instant TO = Instant.parse("2026-12-04T01:00:00Z");

	@TempDir
	Path dir;

	private static String line(String ip, Instant at, int status, String host) {
		return ip + " - - [" + TIME.format(at) + "] \"GET /secret?token=1 HTTP/1.1\" " + status + " 12 \"-\" \"UA\""
				+ " \"TW\" \"Taipei\" \"3462\" \"Chunghwa Telecom\""
				+ (host == null ? "" : " \"" + host + "\"") + "\n";
	}

	private Path log(String... lines) throws IOException {
		Path file = dir.resolve("access.log");
		Files.writeString(file, String.join("", lines), StandardCharsets.UTF_8);
		return file;
	}

	private static DashboardTrafficReader.Scan read(Path file) {
		return DashboardTrafficReader.read(file, FROM, TO, DashboardTrafficReader.MAX_BYTES);
	}

	@Test
	void boundaries() throws IOException {
		Path file = log(line("198.51.100.1", FROM.minusSeconds(1), 200, "a.test"), line("198.51.100.2", FROM, 200, "a.test"),
				line("198.51.100.3", TO.minusSeconds(1), 200, "a.test"), line("198.51.100.4", TO, 200, "a.test"));
		DashboardTrafficReader.Scan scan = read(file);
		assertEquals(List.of("198.51.100.2", "198.51.100.3"), scan.lines().stream().map(BlockedRequestLogReader.Line::ip).toList());
		assertNull(scan.error());
		assertFalse(scan.truncated());
		assertEquals(0, scan.invalidLines());
	}

	@Test
	void countsInvalidLines() throws IOException {
		Path file = log("garbage\n", line("198.51.100.2", FROM, 200, "a.test"), "also not a log line\n");
		DashboardTrafficReader.Scan scan = read(file);
		assertEquals(2, scan.invalidLines());
		assertEquals(1, scan.lines().size());
	}

	@Test
	void keepsAllStatuses() throws IOException {
		Path file = log(line("198.51.100.1", FROM, 200, "a.test"), line("198.51.100.1", FROM, 403, "a.test"),
				line("198.51.100.1", FROM, 444, "a.test"), line("198.51.100.1", FROM, 500, "a.test"));
		assertEquals(List.of(200, 403, 444, 500), read(file).lines().stream().map(BlockedRequestLogReader.Line::status).toList());
	}

	@Test
	void lineWithoutHostKept() throws IOException {
		DashboardTrafficReader.Scan scan = read(log(line("198.51.100.1", FROM, 200, null)));
		assertEquals(1, scan.lines().size());
		assertNull(scan.lines().get(0).host());
	}

	@Test
	void singleTrailingFieldLineKeptWithoutHost() throws IOException {
		// 自訂格式：User-Agent 後只有一個欄位（X-Forwarded-For），不是站台欄位
		DashboardTrafficReader.Scan scan = read(log("198.51.100.1 - - [" + TIME.format(FROM)
				+ "] \"GET / HTTP/1.1\" 200 12 \"-\" \"UA\" \"198.51.100.9\"\n"));
		assertEquals(1, scan.lines().size());
		assertNull(scan.lines().get(0).host());
		assertFalse(scan.lines().get(0).hostLogged());
		assertEquals(0, scan.invalidLines());
	}

	@Test
	void emptyFile() throws IOException {
		DashboardTrafficReader.Scan scan = read(log());
		assertTrue(scan.lines().isEmpty());
		assertNull(scan.error());
		assertFalse(scan.truncated());
	}

	@Test
	void missingFile() {
		DashboardTrafficReader.Scan scan = read(dir.resolve("nope.log"));
		assertEquals(DashboardTrafficReader.ERROR_MISSING, scan.error());
		assertTrue(scan.lines().isEmpty());
	}

	@Test
	void nullPathIsMissing() {
		assertEquals(DashboardTrafficReader.ERROR_MISSING, DashboardTrafficReader.read(null, FROM, TO, 1024).error());
	}

	@Test
	void directoryIsMissing() {
		assertEquals(DashboardTrafficReader.ERROR_MISSING, read(dir).error());
	}

	@Test
	void truncatedSkipsPartialFirstLine() throws IOException {
		String first = line("198.51.100.1", FROM, 200, "a.test");
		String second = line("198.51.100.2", FROM, 200, "a.test");
		String third = line("198.51.100.3", FROM, 200, "a.test");
		Path file = log(first, second, third);
		// 上限切在第一行中間：半行不算入、也不算壞行
		int maxBytes = second.length() + third.length() + 10;
		DashboardTrafficReader.Scan scan = DashboardTrafficReader.read(file, FROM, TO, maxBytes);
		assertTrue(scan.truncated());
		assertEquals(0, scan.invalidLines());
		assertEquals(List.of("198.51.100.2", "198.51.100.3"), scan.lines().stream().map(BlockedRequestLogReader.Line::ip).toList());
	}

	@Test
	void truncatedAtLineStartStillSkipsFirstLine() throws IOException {
		String first = line("198.51.100.1", FROM, 200, "a.test");
		String second = line("198.51.100.2", FROM, 200, "a.test");
		Path file = log(first, second);
		// 無法確定切點前一個位元組是不是換行，一律丟掉第一段
		DashboardTrafficReader.Scan scan = DashboardTrafficReader.read(file, FROM, TO, second.length());
		assertTrue(scan.truncated());
		assertTrue(scan.lines().isEmpty());
		assertEquals(0, scan.invalidLines());
	}

	@Test
	void incompleteLastLineIgnored() throws IOException {
		String whole = line("198.51.100.1", FROM, 200, "a.test");
		String partial = line("198.51.100.2", FROM, 200, "a.test");
		Path file = log(whole, partial.substring(0, partial.length() - 1));
		DashboardTrafficReader.Scan scan = read(file);
		assertEquals(List.of("198.51.100.1"), scan.lines().stream().map(BlockedRequestLogReader.Line::ip).toList());
		assertEquals(0, scan.invalidLines());
	}

	@Test
	void readsSnapshotLength() throws IOException {
		Path file = log(line("198.51.100.1", FROM, 200, "a.test"));
		DashboardTrafficReader.Scan scan = DashboardTrafficReader.read(file, FROM, TO, DashboardTrafficReader.MAX_BYTES, () -> {
			try {
				Files.writeString(file, line("198.51.100.2", FROM, 200, "a.test"), StandardCharsets.UTF_8, StandardOpenOption.APPEND);
			} catch (IOException e) {
				throw new IllegalStateException(e);
			}
		});
		assertEquals(List.of("198.51.100.1"), scan.lines().stream().map(BlockedRequestLogReader.Line::ip).toList());
		assertNull(scan.error());
	}

	@Test
	void crlfLinesParse() throws IOException {
		Path file = log(line("198.51.100.1", FROM, 200, "a.test").replace("\n", "\r\n"));
		DashboardTrafficReader.Scan scan = read(file);
		assertEquals(1, scan.lines().size());
		assertEquals("198.51.100.1", scan.lines().get(0).ip());
		assertEquals(200, scan.lines().get(0).status());
		assertEquals("a.test", scan.lines().get(0).host());
		assertEquals(0, scan.invalidLines());
	}

	@Test
	void readErrorWhenShrunkDuringRead() throws IOException {
		Path file = log(line("198.51.100.1", FROM, 200, "a.test"), line("198.51.100.2", FROM, 200, "a.test"));
		DashboardTrafficReader.Scan scan = DashboardTrafficReader.read(file, FROM, TO, DashboardTrafficReader.MAX_BYTES, () -> {
			try {
				Files.write(file, new byte[0], StandardOpenOption.TRUNCATE_EXISTING);
			} catch (IOException e) {
				throw new IllegalStateException(e);
			}
		});
		assertEquals(DashboardTrafficReader.ERROR_READ, scan.error());
		assertTrue(scan.lines().isEmpty());
	}

	@Test
	void maxBytesClampedToLimit() throws IOException {
		// 第二行從 MAX_BYTES 的切點開始；上限超過 MAX_BYTES 時仍只讀尾端 MAX_BYTES
		Path file = dir.resolve("access.log");
		Files.writeString(file, "x".repeat(200) + "\n" + "#".repeat(DashboardTrafficReader.MAX_BYTES - 1) + "\n", StandardCharsets.UTF_8);
		DashboardTrafficReader.Scan scan = DashboardTrafficReader.read(file, FROM, TO, Integer.MAX_VALUE);
		assertNull(scan.error());
		assertTrue(scan.truncated());
		assertTrue(scan.lines().isEmpty());
		assertEquals(0, scan.invalidLines());
	}

	@Test
	void nullTimeRejected() {
		Path missing = dir.resolve("nope.log");
		assertThrows(NullPointerException.class, () -> DashboardTrafficReader.read(missing, null, TO, 1024));
		assertThrows(NullPointerException.class, () -> DashboardTrafficReader.read(missing, FROM, null, 1024));
	}
}
