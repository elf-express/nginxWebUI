package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class BlockedRequestLogReaderTest {
	@TempDir
	Path tmp;

	static String line(String ip, String time, int status, String host) {
		String base = ip + " - - [" + time + "] \"GET /a?b=1 HTTP/1.1\" " + status + " 0 \"-\" \"curl/8.0\""
				+ " \"TW\" \"Taipei\" \"3462\" \"Chunghwa Telecom\"";
		return host == null ? base : base + " \"" + host + "\"";
	}

	private Path write(String... lines) throws Exception {
		Path f = tmp.resolve("access.log");
		Files.write(f, List.of(lines), StandardCharsets.UTF_8);
		return f;
	}

	@Test
	void parsesLineWithHost() {
		BlockedRequestLogReader.Line l = BlockedRequestLogReader.parse(line("203.0.113.5", "23/Oct/2026:10:45:46 +0000", 444, "shop.example.com"));
		assertEquals("203.0.113.5", l.ip());
		assertEquals(444, l.status());
		assertEquals("shop.example.com", l.host());
		assertEquals(Instant.parse("2026-10-23T10:45:46Z"), l.time());
	}

	@Test
	void parsesLineWithoutHost() {
		BlockedRequestLogReader.Line l = BlockedRequestLogReader.parse(line("2001:db8::1", "23/Oct/2026:18:45:46 +0800", 403, null));
		assertEquals("2001:db8::1", l.ip());
		assertNull(l.host());
		assertEquals(Instant.parse("2026-10-23T10:45:46Z"), l.time());
	}

	@Test
	void garbageLineReturnsNull() {
		assertNull(BlockedRequestLogReader.parse("not a log line"));
	}

	@Test
	void aggregatesOnlyBlockedStatuses() throws Exception {
		Path f = write(
				line("203.0.113.5", "23/Oct/2026:10:00:00 +0000", 444, "a.example.com"),
				line("203.0.113.5", "23/Oct/2026:10:01:00 +0000", 444, "a.example.com"),
				line("203.0.113.5", "23/Oct/2026:10:02:00 +0000", 403, "a.example.com"),
				line("198.51.100.7", "23/Oct/2026:10:03:00 +0000", 503, "b.example.com"),
				line("198.51.100.8", "23/Oct/2026:10:04:00 +0000", 200, "b.example.com"));

		BlockedRequestLogReader.Result r = BlockedRequestLogReader.read(f, 1 << 20, null, null);

		assertTrue(r.hostSupported());
		assertEquals(2, r.rows().size());
		BlockedRequestLogReader.Row top = r.rows().get(0);
		assertEquals("203.0.113.5", top.ip());
		assertEquals(3, top.count());
		assertEquals(2, top.statuses().get(444));
		assertEquals(1, top.statuses().get(403));
		assertEquals(Instant.parse("2026-10-23T10:02:00Z"), top.lastTime());
		assertEquals(Instant.parse("2026-10-23T10:00:00Z"), r.coverFrom());
		assertEquals(Instant.parse("2026-10-23T10:04:00Z"), r.coverTo());
		assertFalse(r.truncated());
	}

	@Test
	void filtersByHostAndSince() throws Exception {
		Path f = write(
				line("203.0.113.5", "23/Oct/2026:10:00:00 +0000", 444, "a.example.com"),
				line("203.0.113.6", "23/Oct/2026:11:00:00 +0000", 444, "A.Example.com"),
				line("198.51.100.7", "23/Oct/2026:11:00:00 +0000", 403, "b.example.com"));

		BlockedRequestLogReader.Result r = BlockedRequestLogReader.read(f, 1 << 20, Set.of("a.example.com"),
				Instant.parse("2026-10-23T10:30:00Z"));

		assertEquals(1, r.rows().size());
		assertEquals("203.0.113.6", r.rows().get(0).ip());
	}

	@Test
	void logWithoutHostColumnReportsUnsupported() throws Exception {
		Path f = write(line("203.0.113.5", "23/Oct/2026:10:00:00 +0000", 444, null));

		BlockedRequestLogReader.Result r = BlockedRequestLogReader.read(f, 1 << 20, null, null);

		assertFalse(r.hostSupported());
		assertEquals(1, r.rows().size());
	}

	@Test
	void readsOnlyTailAndSkipsPartialFirstLine() throws Exception {
		String old = line("192.0.2.1", "23/Oct/2026:09:00:00 +0000", 444, "a.example.com");
		String recent = line("203.0.113.9", "23/Oct/2026:10:00:00 +0000", 444, "a.example.com");
		Path f = write(old, recent);

		BlockedRequestLogReader.Result r = BlockedRequestLogReader.read(f, recent.length() + 10, null, null);

		assertTrue(r.truncated());
		assertEquals(1, r.rows().size());
		assertEquals("203.0.113.9", r.rows().get(0).ip());
	}

	@Test
	void missingFileReturnsEmptyAndIsNotReadable() {
		BlockedRequestLogReader.Result r = BlockedRequestLogReader.read(tmp.resolve("nope.log"), 1 << 20, null, null);
		assertTrue(r.rows().isEmpty());
		assertFalse(r.readable());
		assertFalse(r.hostSupported());
		// 目錄也不是讀得到的日誌檔
		assertFalse(BlockedRequestLogReader.read(tmp, 1 << 20, null, null).readable());
	}

	@Test
	void existingFileIsReadableEvenWhenEmpty() throws Exception {
		BlockedRequestLogReader.Result r = BlockedRequestLogReader.read(write(), 1 << 20, null, null);
		assertTrue(r.readable());
		assertTrue(r.rows().isEmpty());
		assertFalse(r.rowsTruncated());
	}

	@Test
	void moreThanMaxRowsKeepsTheBusiestAndReportsTruncation() throws Exception {
		List<String> lines = new ArrayList<>();
		for (int i = 0; i <= BlockedRequestLogReader.MAX_ROWS; i++) {
			lines.add(line("198.51.100." + i, "23/Oct/2026:10:00:00 +0000", 444, "h" + i + ".example.com"));
		}
		// 第一個 IP 多一行：次數最多，截斷後仍在最前面
		lines.add(line("198.51.100.0", "23/Oct/2026:10:01:00 +0000", 403, "h0.example.com"));
		Path f = tmp.resolve("many.log");
		Files.write(f, lines, StandardCharsets.UTF_8);

		BlockedRequestLogReader.Result r = BlockedRequestLogReader.read(f, 1 << 20, null, null);

		assertTrue(r.rowsTruncated());
		assertEquals(BlockedRequestLogReader.MAX_ROWS, r.rows().size());
		assertEquals("198.51.100.0", r.rows().get(0).ip());
		assertEquals(2, r.rows().get(0).count());

		Files.write(f, lines.subList(0, BlockedRequestLogReader.MAX_ROWS), StandardCharsets.UTF_8);
		BlockedRequestLogReader.Result exact = BlockedRequestLogReader.read(f, 1 << 20, null, null);
		assertFalse(exact.rowsTruncated());
		assertEquals(BlockedRequestLogReader.MAX_ROWS, exact.rows().size());
	}

	@Test
	void hostFilterNeverMatchesLinesWithoutHost() throws Exception {
		Path f = write(
				line("203.0.113.5", "23/Oct/2026:10:00:00 +0000", 444, null),
				line("203.0.113.6", "23/Oct/2026:10:01:00 +0000", 444, "-"),
				line("203.0.113.7", "23/Oct/2026:10:02:00 +0000", 444, "a.example.com"));

		// 篩選器對任何 host 都回 true，沒有 host 的行仍然不算，也不會把 null 傳進篩選器
		BlockedRequestLogReader.Result r = BlockedRequestLogReader.readMatching(f, 1 << 20, h -> !h.isEmpty(), null);

		assertEquals(1, r.rows().size());
		assertEquals("203.0.113.7", r.rows().get(0).ip());
		assertTrue(r.hostSupported());
		// 涵蓋時間仍依整份日誌
		assertEquals(Instant.parse("2026-10-23T10:00:00Z"), r.coverFrom());
	}

	@Test
	void parseMarksLoggedEmptyHost() {
		BlockedRequestLogReader.Line dash = BlockedRequestLogReader.parse(line("203.0.113.6", "23/Oct/2026:10:00:00 +0000", 444, "-"));
		BlockedRequestLogReader.Line empty = BlockedRequestLogReader.parse(line("203.0.113.7", "23/Oct/2026:10:00:00 +0000", 444, ""));
		BlockedRequestLogReader.Line none = BlockedRequestLogReader.parse(line("203.0.113.5", "23/Oct/2026:10:00:00 +0000", 444, null));
		assertNull(dash.host());
		assertNull(empty.host());
		assertNull(none.host());
		assertTrue(dash.hostLogged());
		assertTrue(empty.hostLogged());
		assertFalse(none.hostLogged());
	}

	/** 自訂格式：User-Agent 後只有一個欄位（例如只加 X-Forwarded-For） */
	private static String singleFieldLine(String field) {
		return line("203.0.113.5", "23/Oct/2026:10:00:00 +0000", 444, null)
				.replace(" \"TW\" \"Taipei\" \"3462\" \"Chunghwa Telecom\"", " \"" + field + "\"");
	}

	private static void assertNoHostField(String text) {
		BlockedRequestLogReader.Line l = BlockedRequestLogReader.parse(text);
		assertNotNull(l, text);
		assertEquals("203.0.113.5", l.ip(), text);
		assertEquals(444, l.status(), text);
		assertNull(l.host(), text);
		assertFalse(l.hostLogged(), text);
	}

	@Test
	void singleTrailingFieldIsNotHost() {
		assertNoHostField(singleFieldLine("198.51.100.9"));
	}

	@Test
	void singleTrailingDashOrEmptyIsNoHostField() {
		assertNoHostField(singleFieldLine("-"));
		assertNoHostField(singleFieldLine(""));
	}

	@Test
	void noTrailingOrGeoOnlyHasNoHostField() {
		String geoOnly = line("203.0.113.5", "23/Oct/2026:10:00:00 +0000", 444, null);
		assertNoHostField(geoOnly);
		assertNoHostField(geoOnly.replace(" \"TW\" \"Taipei\" \"3462\" \"Chunghwa Telecom\"", ""));
	}

	@Test
	void otherTrailingFieldCountsStillRejected() {
		String none = line("203.0.113.5", "23/Oct/2026:10:00:00 +0000", 444, null)
				.replace(" \"TW\" \"Taipei\" \"3462\" \"Chunghwa Telecom\"", "");
		for (int count : new int[] { 2, 3, 6 }) {
			assertNull(BlockedRequestLogReader.parse(none + " \"x\"".repeat(count)), "fields " + count);
		}
	}

	@Test
	void singleTrailingFieldLogIsNotHostSupported() throws Exception {
		Path f = write(singleFieldLine("198.51.100.9"));

		BlockedRequestLogReader.Result r = BlockedRequestLogReader.read(f, 1 << 20, null, null);

		assertEquals(1, r.rows().size());
		assertNull(r.rows().get(0).host());
		assertFalse(r.hostSupported());
	}

	@Test
	void noHostLinesCountWhenIncluded() throws Exception {
		Path f = write(
				line("203.0.113.6", "23/Oct/2026:10:00:00 +0000", 444, "-"),
				line("203.0.113.7", "23/Oct/2026:10:01:00 +0000", 444, ""),
				line("203.0.113.5", "23/Oct/2026:10:02:00 +0000", 444, null));

		// 篩選器對任何 host 都回 false：有站台欄位但沒有值的行照樣計入，也不傳進篩選器
		BlockedRequestLogReader.Result r = BlockedRequestLogReader.readMatching(f, 1 << 20, h -> false, true, null);

		assertEquals(Set.of("203.0.113.6", "203.0.113.7"),
				r.rows().stream().map(BlockedRequestLogReader.Row::ip).collect(Collectors.toSet()));
	}

	@Test
	void noHostLinesSkippedWhenNotIncluded() throws Exception {
		Path f = write(
				line("203.0.113.6", "23/Oct/2026:10:00:00 +0000", 444, "-"),
				line("203.0.113.7", "23/Oct/2026:10:01:00 +0000", 444, ""),
				line("203.0.113.5", "23/Oct/2026:10:02:00 +0000", 444, null));

		assertEquals(0, BlockedRequestLogReader.readMatching(f, 1 << 20, h -> false, false, null).rows().size());
	}

	@Test
	void dashOnlyLogIsHostSupported() throws Exception {
		Path f = write(line("203.0.113.6", "23/Oct/2026:10:00:00 +0000", 444, "-"));

		assertTrue(BlockedRequestLogReader.read(f, 1 << 20, null, null).hostSupported());
		assertTrue(BlockedRequestLogReader.readMatching(f, 1 << 20, h -> true, true, null).hostSupported());
	}

	@Test
	void maxBytesBoundaries() throws Exception {
		String first = line("192.0.2.1", "23/Oct/2026:09:00:00 +0000", 444, "a.example.com");
		String second = line("203.0.113.9", "23/Oct/2026:10:00:00 +0000", 444, "a.example.com");
		Path f = write(first, second);
		long size = Files.size(f);

		// 剛好等於檔案大小：整份讀完，不算截斷
		BlockedRequestLogReader.Result whole = BlockedRequestLogReader.read(f, size, null, null);
		assertFalse(whole.truncated());
		assertEquals(2, whole.rows().size());

		// 少一個位元組：第一行不完整，略過
		BlockedRequestLogReader.Result minusOne = BlockedRequestLogReader.read(f, size - 1, null, null);
		assertTrue(minusOne.truncated());
		assertEquals(1, minusOne.rows().size());

		// 0、負數用預設值；超過上限（含會讓 int 溢位的值）以上限為準，都不丟例外
		for (long max : new long[] { 0, -1, Long.MIN_VALUE, BlockedRequestLogReader.MAX_READ_BYTES + 1, Long.MAX_VALUE }) {
			BlockedRequestLogReader.Result r = BlockedRequestLogReader.read(f, max, null, null);
			assertTrue(r.readable(), "maxBytes " + max);
			assertEquals(2, r.rows().size(), "maxBytes " + max);
		}
	}

	@Test
	void rowStatusesCannotBeModified() throws Exception {
		Path f = write(line("203.0.113.5", "23/Oct/2026:10:00:00 +0000", 444, "a.example.com"));
		BlockedRequestLogReader.Row row = BlockedRequestLogReader.read(f, 1 << 20, null, null).rows().get(0);
		assertEquals(Map.of(444, 1), row.statuses());
		assertThrows(UnsupportedOperationException.class, () -> row.statuses().put(403, 1));
	}
}
