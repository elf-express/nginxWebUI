package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.testsupport.LogCapture;

class GeoipServiceTest {
	private static final int FIRST = 0x65000000;
	private static final int SECOND = FIRST + 864000;
	private final GeoipService service = new GeoipService();
	private final AtomicLong now = new AtomicLong();
	private final AtomicInteger opens = new AtomicInteger();
	private File file;
	private boolean denyFirst;

	@BeforeEach
	void setup(@TempDir Path tmp) throws Exception {
		file = Files.write(tmp.resolve("GeoLite2-Country.mmdb"), new byte[] { 1, 2, 3 }).toFile();
		service.clock = now::get;
		GeoLookup.ReaderOpener open = service.opener;
		service.opener = f -> {
			if (opens.incrementAndGet() == 1 && denyFirst) {
				throw new IOException("permission denied");
			}
			return open.open(f);
		};
	}

	private void unavailable(int count) {
		assertNull(service.buildDateOf(file));
		assertEquals(count, opens.get());
	}

	private long warnings(LogCapture logs) {
		return logs.messages().stream().filter(m -> m.contains("讀取 MMDB 版本失敗")).count();
	}

	@Test
	void unreadableDatabaseVersionIsReadOncePerRetryInterval() {
		try (LogCapture logs = LogCapture.attach(GeoipService.class)) {
			for (int i = 0; i < 200; i++) {
				assertNull(service.buildDateOf(file));
			}
			assertEquals(1, opens.get());
			assertEquals(1, warnings(logs));
		}
	}

	@Test
	void unreadableDatabaseVersionIsRetriedAfterInterval() {
		try (LogCapture logs = LogCapture.attach(GeoipService.class)) {
			unavailable(1);
			now.set(GeoLookup.UNREADABLE_RETRY_MS - 1);
			unavailable(1);
			now.incrementAndGet();
			unavailable(2);
			unavailable(2);
			assertEquals(2, warnings(logs));
		}
	}

	private long wholeSecondMtime() {
		assertTrue(file.setLastModified(file.lastModified() / 1000 * 1000 - 60_000));
		return file.lastModified();
	}

	@Test
	void replacedDatabaseVersionIsReadImmediately() throws Exception {
		long t = wholeSecondMtime();
		unavailable(1);
		write(FIRST);
		assertTrue(file.setLastModified(t));
		assertEquals(t, file.lastModified());
		assertNotEquals(3, file.length());
		assertNotNull(service.buildDateOf(file));
		assertEquals(2, opens.get());
	}

	@Test
	void unreadableDatabaseVersionWithNewMtimeIsReopenedImmediately() throws Exception {
		long t = wholeSecondMtime();
		unavailable(1);
		Files.write(file.toPath(), new byte[] { 4, 5, 6 });
		assertTrue(file.setLastModified(t + 10_000));
		assertNotEquals(t, file.lastModified());
		assertEquals(3, file.length());
		unavailable(2);
	}

	@Test
	void versionRecoversAfterIntervalWhenFileIsUnchanged() throws Exception {
		write(FIRST);
		denyFirst = true;
		unavailable(1);
		now.set(GeoLookup.UNREADABLE_RETRY_MS - 1);
		unavailable(1);
		now.incrementAndGet();
		assertNotNull(service.buildDateOf(file));
		assertEquals(2, opens.get());
	}

	private String date(int epoch) {
		return DateTimeFormatter.ofPattern("yyyy.MM.dd").withZone(ZoneId.systemDefault()).format(Instant.ofEpochSecond(epoch));
	}

	@Test
	void goodFileAfterFailureIsReadEvenWithAnOldModifiedTime() throws Exception {
		write(FIRST);
		long t = wholeSecondMtime();
		assertEquals(date(FIRST), service.buildDateOf(file));
		assertEquals(1, opens.get());
		Files.write(file.toPath(), new byte[] { 1, 2, 3 });
		assertTrue(file.setLastModified(t + 10_000));
		unavailable(2);
		write(SECOND);
		assertTrue(file.setLastModified(t));
		assertEquals(t, file.lastModified());
		for (int i = 0; i < 6; i++) {
			assertEquals(date(SECOND), service.buildDateOf(file));
			assertEquals(3, opens.get());
		}
	}

	@Test
	void concurrentReadsOfUnreadableDatabaseOpenOnce() throws Exception {
		var pool = Executors.newFixedThreadPool(16);
		var start = new CountDownLatch(1);
		var results = new ArrayList<Future<Void>>();
		try (LogCapture logs = LogCapture.attach(GeoipService.class)) {
			for (int i = 0; i < 16; i++) {
				results.add(pool.submit(() -> {
					start.await();
					for (int j = 0; j < 4; j++) {
						assertNull(service.buildDateOf(file));
					}
					return null;
				}));
			}
			start.countDown();
			for (var result : results) {
				result.get(10, TimeUnit.SECONDS);
			}
			assertEquals(1, opens.get());
			assertEquals(1, warnings(logs));
		} finally {
			pool.shutdownNow();
		}
	}

	private void write(int epoch) throws Exception {
		int record = 1;
		ByteArrayOutputStream out = new ByteArrayOutputStream();
		out.write(new byte[] { 0, 0, (byte) record, 0, 0, (byte) record });
		out.write(new byte[16]);
		out.write(new byte[] { (byte) 0xAB, (byte) 0xCD, (byte) 0xEF });
		out.write("MaxMind.com".getBytes(StandardCharsets.US_ASCII));
		map(out, 8);
		str(out, "node_count");
		out.write(new byte[] { (byte) 0xC1, 1 });
		str(out, "record_size");
		out.write(new byte[] { (byte) 0xA1, 24 });
		str(out, "ip_version");
		out.write(new byte[] { (byte) 0xA1, 4 });
		str(out, "database_type");
		str(out, "Test");
		str(out, "languages");
		out.write(new byte[] { 0x00, 0x04 }); // 空陣列
		str(out, "binary_format_major_version");
		out.write(new byte[] { (byte) 0xA1, 2 });
		str(out, "binary_format_minor_version");
		out.write(new byte[] { (byte) 0xA0 });
		str(out, "build_epoch");
		out.write(new byte[] { 0x04, 0x02, (byte) (epoch >>> 24), (byte) (epoch >>> 16), (byte) (epoch >>> 8), (byte) epoch }); // uint64
		Files.write(file.toPath(), out.toByteArray());
	}

	private static void map(ByteArrayOutputStream out, int size) {
		out.write(0xE0 | size);
	}

	private static void str(ByteArrayOutputStream out, String s) throws Exception {
		byte[] b = s.getBytes(StandardCharsets.UTF_8);
		if (b.length < 29) {
			out.write(0x40 | b.length);
		} else {
			out.write(0x40 | 29);
			out.write(b.length - 29);
		}
		out.write(b);
	}
}
