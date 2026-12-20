package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** E-546 D-S5：www zip 暫存路徑只接受伺服器發出的上傳代號。 */
class UploadTicketServiceTest {
	@TempDir
	Path dir;

	private UploadTicketService service;
	private final AtomicLong now = new AtomicLong(1_000_000L);

	@BeforeEach
	void setUp() {
		service = new UploadTicketService();
		service.setClock(now::get);
	}

	private String file(String name) throws IOException {
		Path p = dir.resolve(name);
		Files.writeString(p, "x");
		return p.toString().replace("\\", "/");
	}

	@Test
	void issuedExistingFileIsValid() throws IOException {
		String p = file("a.zip");
		service.issue(p);
		assertTrue(service.isValid(p));
	}

	@Test
	void unissuedPathIsRejected() throws IOException {
		String p = file("a.zip");
		assertFalse(service.isValid(p));
		assertFalse(service.isValid(null));
		assertFalse(service.isValid(""));
	}

	@Test
	void differentSpellingIsRejected() throws IOException {
		String p = file("a.zip");
		service.issue(p);
		String parent = p.substring(0, p.lastIndexOf('/'));
		assertFalse(service.isValid(parent + "/./a.zip"));
		assertFalse(service.isValid(parent + "/../" + new File(parent).getName() + "/a.zip"));
		assertFalse(service.isValid(p + " "));
		assertFalse(service.isValid(p.toUpperCase()));
		assertFalse(service.isValid(parent + "/A.ZIP"));
		assertTrue(service.isValid(p));
	}

	@Test
	void missingFileIsRejected() throws IOException {
		String p = file("a.zip");
		service.issue(p);
		Files.delete(Path.of(p));
		assertFalse(service.isValid(p));
	}

	@Test
	void consumeRemovesTicket() throws IOException {
		String p = file("a.zip");
		service.issue(p);
		service.consume(p);
		assertFalse(service.isValid(p));
		assertTrue(new File(p).isFile());
	}

	@Test
	void expiredZipTicketIsPurgedWithFile() throws IOException {
		String p = file("a.zip");
		service.issue(p);
		now.addAndGet(UploadTicketService.TTL_MILLIS + 1);
		assertFalse(service.isValid(p));
		assertFalse(new File(p).exists());
	}

	@Test
	void expiredUpperCaseZipTicketIsPurgedWithFile() throws IOException {
		String p = file("b.ZIP");
		service.issue(p);
		now.addAndGet(UploadTicketService.TTL_MILLIS + 1);
		service.purgeExpired();
		assertFalse(new File(p).exists());
	}

	@Test
	void expiredNonZipTicketIsPurgedWithFile() throws IOException {
		service.setTmpRoot(dir.toFile());
		String p = upload("a.pem");
		now.addAndGet(UploadTicketService.TTL_MILLIS + 1);
		assertFalse(service.isValid(p));
		assertFalse(new File(p).exists(), "過期的私鑰上傳要刪除");
		assertFalse(new File(p).getParentFile().exists(), "空掉的 UUID 子目錄要一併刪除");
		// 紀錄已移除：檔案放回、時間倒回也不會再被接受
		Files.createDirectories(Path.of(p).getParent());
		Files.writeString(Path.of(p), "x");
		now.addAndGet(-(UploadTicketService.TTL_MILLIS + 1));
		assertFalse(service.isValid(p));
	}

	@Test
	void reissueRefreshesExpiry() throws IOException {
		String p = file("a.zip");
		service.issue(p);
		now.addAndGet(UploadTicketService.TTL_MILLIS - 10);
		service.issue(p);
		now.addAndGet(20);
		assertTrue(service.isValid(p));
	}

	/**
	 * purge 讀到過期紀錄後、移除前，同名檔被重傳並刷新紀錄：新紀錄與檔案都要保留。
	 * 以包裝 entrySet 的 map 在走訪交出該筆之後立刻重發，穩定重現這個時序。
	 */
	@Test
	void reissueDuringPurgeKeepsNewTicketAndFile() throws IOException {
		String p = file("a.zip");
		ConcurrentHashMap<String, Long> map = new ConcurrentHashMap<>() {
			@Override
			public Set<Map.Entry<String, Long>> entrySet() {
				Set<Map.Entry<String, Long>> real = super.entrySet();
				return new java.util.AbstractSet<>() {
					@Override
					public Iterator<Map.Entry<String, Long>> iterator() {
						Iterator<Map.Entry<String, Long>> it = real.iterator();
						return new Iterator<>() {
							@Override
							public boolean hasNext() {
								return it.hasNext();
							}

							@Override
							public Map.Entry<String, Long> next() {
								Map.Entry<String, Long> e = it.next();
								// 模擬另一條執行緒的 issue：同名重傳，期限刷新
								put(e.getKey(), now.get() + UploadTicketService.TTL_MILLIS);
								return e;
							}

							@Override
							public void remove() {
								it.remove();
							}
						};
					}

					@Override
					public int size() {
						return real.size();
					}
				};
			}
		};
		service = new UploadTicketService(map);
		service.setClock(now::get);
		service.issue(p);
		now.addAndGet(UploadTicketService.TTL_MILLIS + 1);

		service.purgeExpired();

		assertTrue(map.containsKey(p), "重發的新紀錄被誤刪");
		assertTrue(new File(p).isFile(), "剛重傳的 zip 被誤刪");
	}

	// ---- E-562 UT-1：每次上傳放進隨機 UUID 子目錄，代號不可預測、同名不互相覆蓋 ----

	private static final java.util.regex.Pattern UUID_SEGMENT = java.util.regex.Pattern
			.compile("/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/");

	private String upload(String originalName) throws IOException {
		File f = service.allocate(originalName);
		Files.writeString(f.toPath(), "x");
		String p = f.getPath().replace("\\", "/");
		service.issue(p);
		return p;
	}

	@Test
	void uploadPathIsUnpredictableAndUnique() throws IOException {
		service.setTmpRoot(dir.toFile());
		File a = service.allocate("site.zip");
		File b = service.allocate("site.zip");
		String pa = a.getPath().replace("\\", "/");
		String pb = b.getPath().replace("\\", "/");
		assertNotEquals(pa, pb);
		assertTrue(UUID_SEGMENT.matcher(pa).find(), pa);
		assertTrue(pa.endsWith("/site.zip"), pa);
		assertTrue(a.getParentFile().isDirectory(), "UUID 子目錄要先建立");
		assertEquals(dir.toFile().getCanonicalFile(), a.getParentFile().getParentFile().getCanonicalFile());
	}

	@Test
	void purgeOfOldTicketKeepsSameNameNewUpload() throws IOException {
		service.setTmpRoot(dir.toFile());
		String first = upload("site.zip");
		now.addAndGet(UploadTicketService.TTL_MILLIS + 1);
		String second = upload("site.zip");
		assertNotEquals(first, second);

		service.purgeExpired();

		assertFalse(new File(first).exists());
		assertFalse(service.isValid(first));
		assertTrue(new File(second).isFile(), "同名新上傳被誤刪");
		assertTrue(service.isValid(second));
	}

	@Test
	void purgeRemovesEmptyUuidDirOnly() throws IOException {
		service.setTmpRoot(dir.toFile());
		String p = upload("site.zip");
		File uuidDir = new File(p).getParentFile();
		// 不是 UUID 格式的子目錄裡的 zip：檔案照舊刪，目錄保留
		Path plain = Files.createDirectories(dir.resolve("plain"));
		Path other = plain.resolve("o.zip");
		Files.writeString(other, "x");
		String op = other.toString().replace("\\", "/");
		service.issue(op);
		now.addAndGet(UploadTicketService.TTL_MILLIS + 1);

		service.purgeExpired();

		assertFalse(new File(p).exists());
		assertFalse(uuidDir.exists(), "空掉的 UUID 子目錄要一併刪除");
		assertFalse(other.toFile().exists());
		assertTrue(plain.toFile().isDirectory(), "非 UUID 目錄不能刪");
		assertTrue(dir.toFile().isDirectory(), "tmpDir 本身不能刪");
	}

	@Test
	void purgeKeepsUuidDirOutsideTmpRoot() throws IOException {
		service.setTmpRoot(dir.resolve("root").toFile());
		Path outside = Files.createDirectories(dir.resolve(java.util.UUID.randomUUID().toString()));
		Path zip = outside.resolve("a.zip");
		Files.writeString(zip, "x");
		service.issue(zip.toString().replace("\\", "/"));
		now.addAndGet(UploadTicketService.TTL_MILLIS + 1);

		service.purgeExpired();

		assertFalse(zip.toFile().exists());
		assertTrue(outside.toFile().isDirectory(), "tmpDir 以外的 UUID 目錄不能刪");
	}

	@Test
	void purgeKeepsNonEmptyUuidDir() throws IOException {
		service.setTmpRoot(dir.toFile());
		String p = upload("site.zip");
		File extra = new File(new File(p).getParentFile(), "keep.txt");
		Files.writeString(extra.toPath(), "x");
		now.addAndGet(UploadTicketService.TTL_MILLIS + 1);

		service.purgeExpired();

		assertFalse(new File(p).exists());
		assertTrue(extra.isFile());
	}

	@Test
	void allocateStripsPathFromOriginalName() throws IOException {
		service.setTmpRoot(dir.toFile());
		for (String name : new String[] { "../evil.zip", "a/b.zip", "..\\..\\c.zip", "x/../../d.zip" }) {
			File f = service.allocate(name);
			File parent = f.getParentFile();
			assertEquals(dir.toFile().getCanonicalFile(), parent.getParentFile().getCanonicalFile(), name);
			assertTrue(UUID_SEGMENT.matcher(f.getPath().replace("\\", "/")).find(), name);
			assertFalse(f.getName().contains("/") || f.getName().contains("\\") || f.getName().contains(".."), name);
		}
		assertEquals("evil.zip", service.allocate("../evil.zip").getName());
		assertEquals("b.zip", service.allocate("a/b.zip").getName());
		assertEquals("c.zip", service.allocate("..\\..\\c.zip").getName());
		// 去掉 .. 後是空字串時不能落在 UUID 目錄本身
		File empty = service.allocate("..");
		assertFalse(empty.getName().isEmpty());
		assertNotEquals(dir.toFile().getCanonicalFile(), empty.getParentFile().getCanonicalFile());
	}

	// ---- E-562 UT-2：consume／purge 後收掉空的 UUID 子目錄 ----

	@Test
	void consumeRemovesEmptyUploadDir() throws IOException {
		service.setTmpRoot(dir.toFile());
		String p = upload("site.zip");
		File uuidDir = new File(p).getParentFile();
		// 同 www/addOver：先刪 zip 再 consume
		Files.delete(Path.of(p));

		service.consume(p);

		assertFalse(uuidDir.exists(), "consume 後空的 UUID 子目錄要刪除");
		assertTrue(dir.toFile().isDirectory());
	}

	@Test
	void purgeRemovesEmptyDirOfMovedNonZip() throws IOException {
		service.setTmpRoot(dir.toFile());
		String p = upload("cert.pem");
		File uuidDir = new File(p).getParentFile();
		// 憑證頁存檔時把檔案搬走
		Files.delete(Path.of(p));
		now.addAndGet(UploadTicketService.TTL_MILLIS + 1);

		service.purgeExpired();

		assertFalse(uuidDir.exists(), "搬走憑證後留下的空目錄要收掉");
		assertTrue(dir.toFile().isDirectory());
	}

	@Test
	void purgeOfNonZipKeepsOtherFilesInDir() throws IOException {
		service.setTmpRoot(dir.toFile());
		String p = upload("cert.pem");
		File extra = new File(new File(p).getParentFile(), "keep.txt");
		Files.writeString(extra.toPath(), "x");
		now.addAndGet(UploadTicketService.TTL_MILLIS + 1);

		service.purgeExpired();

		assertFalse(new File(p).exists(), "過期的 pem 要刪除");
		assertTrue(extra.isFile(), "不是代號的檔案不能刪");
	}

	@Test
	void dotOnlyNameFallsBackToUpload() {
		service.setTmpRoot(dir.toFile());
		assertEquals("upload", service.allocate("...").getName());
		assertEquals("upload", service.allocate(".").getName());
		assertEquals("upload", service.allocate("a/...").getName());
	}

	@Test
	void ticketShapeIsRootUuidName() {
		service.setTmpRoot(dir.toFile());
		File f = service.allocate("a.pem");
		String p = f.getPath().replace("\\", "/");
		assertTrue(service.isTicketShaped(p));
		service.issue(p);
		service.consume(p);
		assertTrue(service.isTicketShaped(p));
		String uuid = f.getParentFile().getName();
		assertTrue(service.isTicketShaped(dir.toString() + "/x/../" + uuid + "/a.pem"));
	}

	@Test
	void otherTmpPathsAreNotTicketShaped() throws IOException {
		service.setTmpRoot(dir.toFile());
		String root = dir.toString();
		String uuid = "0a1b2c3d-0000-4000-8000-0123456789ab";
		assertFalse(service.isTicketShaped(root + "/e596/a.pem"));
		assertFalse(service.isTicketShaped(root + "/a.pem"));
		assertFalse(service.isTicketShaped(root + "/" + uuid));
		assertFalse(service.isTicketShaped(root + "/" + uuid + "/sub/a.pem"));
		assertFalse(service.isTicketShaped(dir.resolve("other") + "/" + uuid + "/a.pem"));
		assertFalse(service.isTicketShaped(root + "/" + uuid.toUpperCase() + "/a.pem"));
		assertFalse(service.isTicketShaped(null));
		assertFalse(service.isTicketShaped(""));
		assertFalse(service.isTicketShaped("a\u0000b"));

		Path alias = dir.resolveSibling(dir.getFileName() + "-alias");
		try {
			Files.createSymbolicLink(alias, dir);
		} catch (UnsupportedOperationException | IOException e) {
			Assumptions.assumeTrue(false, "symbolic links are not available");
		}
		try {
			assertFalse(service.isTicketShaped(alias + "/" + uuid + "/a.pem"));
		} finally {
			Files.deleteIfExists(alias);
		}
	}
}
