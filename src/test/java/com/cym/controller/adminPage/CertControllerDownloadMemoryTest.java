package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.DownloadedFile;

import com.cym.config.HomeConfig;
import com.cym.model.Cert;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PemFixtures;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.ReflectUtil;

/** E-727（B4）：憑證下載在記憶體裡打包，不讀寫 <home>/temp；對應 E-664「憑證下載互不干擾」。 */
class CertControllerDownloadMemoryTest {
	@TempDir Path tmp;
	private Path home;
	private Path temp;
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final CertController controller = new CertController();
	private FakeContext context;

	@BeforeEach
	void setUp() throws IOException {
		home = Files.createDirectory(tmp.resolve("home"));
		temp = home.resolve("temp");
		HomeConfig config = new HomeConfig();
		config.home = home + "/";
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "homeConfig", config);
		newRequest();
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private void newRequest() {
		context = new FakeContext("/adminPage/cert/download");
		ContextHolder.currentSet(context);
	}

	/** 在 <tmp>/<name>/ 放 <name>.pem 與 <name>.key，並存成一筆手動憑證 */
	private Cert stored(String name) throws IOException {
		Path dir = Files.createDirectories(tmp.resolve(name));
		Cert cert = new Cert();
		cert.setType(1);
		cert.setDomain(name + ".example.com");
		cert.setPem(PemFixtures.writeCert(dir.resolve(name + ".pem")).toString());
		cert.setKey(PemFixtures.writeKey(dir.resolve(name + ".key")).toString());
		sql.insert(cert);
		return cert;
	}

	private record Entry(String name, byte[] bytes) {}

	/** zip 逐項放進 List（同名項目不互相覆蓋） */
	private static List<Entry> entries(DownloadedFile file) throws IOException {
		assertNotNull(file, "download 回 null");
		List<Entry> list = new ArrayList<>();
		try (InputStream in = file.getContent(); ZipInputStream zip = new ZipInputStream(in)) {
			for (ZipEntry entry = zip.getNextEntry(); entry != null; entry = zip.getNextEntry()) {
				list.add(new Entry(entry.getName(), zip.readAllBytes()));
			}
		}
		return list;
	}

	/** 先核對剛好 2 項、名稱不重複，再比內容與來源相同 */
	private static void assertZip(String name, List<Entry> list) {
		assertEquals(2, list.size(), () -> "項目數 " + list.stream().map(Entry::name).toList());
		assertEquals(2, new HashSet<>(list.stream().map(Entry::name).toList()).size(), "名稱重複");
		Map<String, String> want = Map.of(name + ".pem", PemFixtures.cert(), name + ".key", PemFixtures.key());
		for (Entry entry : list) {
			assertTrue(want.containsKey(entry.name()), () -> "多出 " + entry.name());
			assertArrayEquals(want.get(entry.name()).getBytes(StandardCharsets.US_ASCII), entry.bytes(), entry.name());
		}
	}

	/** <home>/temp 底下的項目名稱；不存在算空 */
	private List<String> tempNames() throws IOException {
		if (!Files.exists(temp)) return List.of();
		try (Stream<Path> files = Files.list(temp)) {
			return files.map(f -> f.getFileName().toString()).sorted().toList();
		}
	}

	@Test
	void concurrentDownloadsLeaveTempUntouched() throws Exception {
		Files.createDirectories(temp);
		Files.writeString(temp.resolve("keep.txt"), "keep");
		List<String> before = tempNames();
		List<Cert> certs = List.of(stored("a"), stored("b"));
		CountDownLatch start = new CountDownLatch(1);
		ExecutorService pool = Executors.newFixedThreadPool(certs.size());
		try {
			List<Future<List<List<Entry>>>> results = new ArrayList<>();
			for (Cert cert : certs) {
				results.add(pool.submit(() -> {
					start.await();
					List<List<Entry>> zips = new ArrayList<>();
					for (int i = 0; i < 20; i++) {
						zips.add(entries(controller.download(cert.getId())));
					}
					return zips;
				}));
			}
			start.countDown();
			for (int i = 0; i < certs.size(); i++) {
				String name = i == 0 ? "a" : "b";
				List<List<Entry>> zips = results.get(i).get(60, TimeUnit.SECONDS);
				assertEquals(20, zips.size());
				for (List<Entry> zip : zips) {
					assertZip(name, zip);
				}
			}
		} finally {
			pool.shutdownNow();
		}
		assertEquals(before, tempNames());
	}

	@Test
	void downloadsWhenTempIsARegularFile() throws IOException {
		Files.writeString(temp, "temp-is-a-file");
		DownloadedFile file = controller.download(stored("a").getId());
		assertZip("a", entries(file));
		assertTrue(Files.isRegularFile(temp), "temp 仍是一般檔案");
		assertEquals("temp-is-a-file", Files.readString(temp));
	}

	@Test
	void downloadDoesNotCreateTemp() throws IOException {
		assertFalse(Files.exists(temp));
		DownloadedFile file = controller.download(stored("a").getId());
		assertZip("a", entries(file));
		assertFalse(Files.exists(temp), "temp 被建出來");
	}

	/**
	 * 一個執行緒下載 200 次，另一個同時反覆刪除並重建 <home>/temp（同 ConfService.writeTempConf）。
	 * 起值在第一次呼叫前讀、迄值在第 200 次返回時讀；失敗先記下，做滿 200 次才斷言。
	 */
	@Test
	@Timeout(120)
	void downloadsSurviveTempBeingDeletedAndRecreated() throws Exception {
		Cert cert = stored("a");
		AtomicInteger rounds = new AtomicInteger();
		AtomicBoolean stop = new AtomicBoolean();
		CountDownLatch start = new CountDownLatch(1);
		ExecutorService pool = Executors.newFixedThreadPool(2);
		try {
			Future<?> churn = pool.submit(() -> {
				start.await();
				while (!stop.get()) {
					try {
						FileUtil.del(home + "/temp");
						FileUtil.mkdir(home + "/temp/logs");
						rounds.incrementAndGet();
					} catch (RuntimeException e) {
						// 刪除時有別人在 temp 裡建檔（舊做法的下載）會失敗；這一輪不算，繼續刪
					}
				}
				return null;
			});
			Future<int[]> downloads = pool.submit(() -> {
				List<String> failures = Collections.synchronizedList(new ArrayList<>());
				start.await();
				int first = rounds.get();
				int last = first;
				int ok = 0;
				try {
					for (int i = 0; i < 200; i++) {
						try {
							assertZip("a", entries(controller.download(cert.getId())));
							ok++;
						} catch (Throwable e) {
							failures.add(i + ": " + e);
						}
					}
				} finally {
					last = rounds.get();
					stop.set(true);
					System.out.printf("E-727 B4 stress: start=%d end=%d delta=%d ok=%d failures=%d%n",
							first, last, last - first, ok, failures.size());
					if (!failures.isEmpty()) System.out.println("E-727 B4 first failure: " + failures.get(0));
				}
				return new int[] { first, last, ok };
			});
			start.countDown();
			int[] result = downloads.get(110, TimeUnit.SECONDS);
			churn.get(10, TimeUnit.SECONDS);
			assertEquals(200, result[2], "200 次逐包核對都要成功");
			assertTrue(result[1] - result[0] > 0, () -> "下載期間刪除重建輪數 " + (result[1] - result[0]));
		} finally {
			stop.set(true);
			pool.shutdownNow();
		}
	}

	@Test
	void successResponseKeepsNameTypeAndEntries() throws IOException {
		DownloadedFile file = controller.download(stored("a").getId());
		assertNotNull(file);
		assertEquals("cert.zip", file.getName());
		assertEquals("application/octet-stream", file.getContentType());
		assertEquals(200, context.status());
		List<Entry> list = entries(file);
		assertZip("a", list);
		assertEquals(List.of("a.key", "a.pem"), list.stream().map(Entry::name).sorted().toList());
	}

	@ParameterizedTest
	@ValueSource(strings = { "keyFileDeleted", "keyEmpty", "keyNull", "pemNotACertificate", "sameNameDifferentDirs" })
	void eachBrokenCertificateIs404(String broken) throws IOException {
		Cert cert = stored("a");
		switch (broken) {
		case "keyFileDeleted" -> Files.delete(Path.of(cert.getKey()));
		case "keyEmpty" -> cert.setKey("");
		case "keyNull" -> cert.setKey(null);
		case "pemNotACertificate" -> Files.writeString(Path.of(cert.getPem()), "root:x:0:0");
		case "sameNameDifferentDirs" -> {
			Path other = Files.createDirectories(tmp.resolve("other")).resolve("a.pem");
			cert.setKey(PemFixtures.writeKey(other).toString());
		}
		default -> throw new IllegalArgumentException(broken);
		}
		newRequest();
		assertNull(controller.download(cert.getId()));
		assertEquals(404, context.status());
	}
}
