package com.cym.controller.adminPage;

import static com.cym.testsupport.SecretAssertions.assertSameFiles;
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
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.DownloadedFile;

import com.cym.config.HomeConfig;
import com.cym.model.Cert;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PemFixtures;

import cn.hutool.core.util.ReflectUtil;

/** E-617：憑證下載互不干擾、錯誤回 404、不留暫存檔（D-CE20、D-CE18）；E-727 起在記憶體裡打包，不碰 <home>/temp。 */
class CertControllerDownloadTest {
	@TempDir Path tmp;
	private Path home;
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final CertController controller = new CertController();
	private FakeContext context;

	@BeforeEach
	void setUp() throws IOException {
		home = Files.createDirectory(tmp.resolve("home"));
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

	private static Map<String, String> unzip(DownloadedFile file) throws IOException {
		assertNotNull(file);
		Map<String, String> entries = new TreeMap<>();
		try (InputStream in = file.getContent(); ZipInputStream zip = new ZipInputStream(in)) {
			for (ZipEntry entry = zip.getNextEntry(); entry != null; entry = zip.getNextEntry()) {
				String name = entry.getName();
				assertFalse(entries.containsKey(name), () -> name + " 重複");
				entries.put(name, new String(zip.readAllBytes(), StandardCharsets.US_ASCII));
			}
		}
		return entries;
	}

	private void assertNotFound(String id) throws IOException {
		newRequest();
		assertNull(controller.download(id));
		assertEquals(404, context.status());
	}

	private void assertNoLeftovers() throws IOException {
		Path temp = home.resolve("temp");
		if (!Files.exists(temp)) return;
		try (Stream<Path> files = Files.list(temp)) {
			assertArrayEquals(new Object[0], files.filter(f -> f.getFileName().toString().startsWith("cert")).toArray());
		}
	}

	@Test
	void zipHasOnlyOwnFiles() throws IOException {
		DownloadedFile file = controller.download(stored("a").getId());
		assertSameFiles(Map.of("a.pem", PemFixtures.cert(), "a.key", PemFixtures.key()), unzip(file));
		assertEquals("cert.zip", file.getName());
		assertEquals("application/octet-stream", file.getContentType());
		assertEquals(200, context.status());
	}

	@Test
	void concurrentDownloadsIsolated() throws Exception {
		List<Cert> certs = List.of(stored("a"), stored("b"));
		CountDownLatch start = new CountDownLatch(1);
		ExecutorService pool = Executors.newFixedThreadPool(certs.size());
		try {
			List<Future<List<Set<String>>>> results = new ArrayList<>();
			for (Cert cert : certs) {
				results.add(pool.submit(() -> {
					start.await();
					List<Set<String>> names = new ArrayList<>();
					for (int i = 0; i < 20; i++) {
						names.add(Set.copyOf(unzip(controller.download(cert.getId())).keySet()));
					}
					return names;
				}));
			}
			start.countDown();
			for (int i = 0; i < certs.size(); i++) {
				String name = i == 0 ? "a" : "b";
				List<Set<String>> downloads = results.get(i).get(60, TimeUnit.SECONDS);
				assertEquals(20, downloads.size());
				for (Set<String> names : downloads) {
					assertEquals(Set.of(name + ".pem", name + ".key"), names);
				}
			}
		} finally {
			pool.shutdownNow();
		}
		assertNoLeftovers();
	}

	@Test
	void missingIdIs404() throws IOException {
		assertNotFound("missing");
	}

	@Test
	void missingFileIs404() throws IOException {
		Cert cert = stored("a");
		Files.delete(Path.of(cert.getKey()));
		assertNotFound(cert.getId());
		cert.setKey("");
		assertNotFound(cert.getId());
		cert.setKey(null);
		assertNotFound(cert.getId());
	}

	@Test
	void tamperedPemIs404() throws IOException {
		Cert cert = stored("a");
		Files.writeString(Path.of(cert.getPem()), "root:x:0:0");
		assertNotFound(cert.getId());
	}

	@Test
	void noTempLeftovers() throws IOException {
		Cert good = stored("a");
		unzip(controller.download(good.getId()));
		assertNoLeftovers();
		assertNotFound("missing");
		assertNoLeftovers();

		Cert tampered = stored("b");
		Files.writeString(Path.of(tampered.getPem()), "text");
		assertNotFound(tampered.getId());
		assertNoLeftovers();

		Cert missingFile = stored("c");
		Files.delete(Path.of(missingFile.getKey()));
		assertNotFound(missingFile.getId());
		assertNoLeftovers();

		// 兩檔同名、不同目錄：放不進同一個 zip，打包時丟 ZipException 回 404，也不留暫存項目
		Cert sameName = stored("d");
		Path other = Files.createDirectories(tmp.resolve("other")).resolve("d.pem");
		sameName.setKey(PemFixtures.writeKey(other).toString());
		assertNotFound(sameName.getId());
		assertNoLeftovers();
	}

	/** E-618／E-727：download() 在記憶體裡打包，回傳時沒有建出 <home>/temp；之後仍讀得到完整的兩個檔 */
	@Test
	void tempRemovedBeforeResponse() throws IOException {
		DownloadedFile file = controller.download(stored("a").getId());
		assertNotNull(file);
		assertFalse(Files.exists(home.resolve("temp")), "temp");
		assertNoLeftovers();

		// unzip 遇到重複項目就失敗；assertSameFiles 的訊息只有檔名
		Map<String, String> entries = unzip(file);
		assertEquals(2, entries.size(), () -> String.join("、", entries.keySet()));
		assertSameFiles(Map.of("a.pem", PemFixtures.cert(), "a.key", PemFixtures.key()), entries);
	}
}
