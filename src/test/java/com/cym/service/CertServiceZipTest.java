package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.core.util.ZipUtil;

class CertServiceZipTest {
	@TempDir
	Path tmp;

	Path home;
	CertService service;

	@BeforeEach
	void setUp() throws IOException {
		home = Files.createDirectories(tmp.resolve("home"));
		Files.createDirectories(home.resolve("temp"));
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home + "/";
		service = new CertService();
		ReflectUtil.setFieldValue(service, "homeConfig", homeConfig);
	}

	@Test
	void emptyCertDirExportRoundTrips() throws IOException {
		Path cert = Files.createDirectories(home.resolve("cert"));

		String zip = service.getCertZipBase64();

		assertNotNull(zip);
		assertDoesNotThrow(() -> service.writeCertZipBase64(zip));
		assertEmptyDir(cert);
	}

	@Test
	void emptyAcmeDirExportRoundTrips() throws IOException {
		Path acme = Files.createDirectories(home.resolve(".acme.sh"));

		String zip = service.getAcmeZipBase64();

		assertNotNull(zip);
		assertDoesNotThrow(() -> service.writeAcmeZipBase64(zip));
		assertEmptyDir(acme);
	}

	@Test
	void legacyRootEntryCertZipImportsAsEmptyDir() throws IOException {
		Path cert = Files.createDirectories(home.resolve("cert"));
		Files.writeString(cert.resolve("old.pem"), "old");
		String zip = emptyDirZip();

		assertDoesNotThrow(() -> service.writeCertZipBase64(zip));

		assertEmptyDir(cert);
	}

	@Test
	void legacyRootEntryAcmeZipImportsAsEmptyDir() throws IOException {
		Path acme = Files.createDirectories(home.resolve(".acme.sh"));
		Files.writeString(acme.resolve("old"), "old");
		String zip = emptyDirZip();

		assertDoesNotThrow(() -> service.writeAcmeZipBase64(zip));

		assertEmptyDir(acme);
	}

	@Test
	void rootEntryWithTraversalStillRejected() throws IOException {
		Path keep = Files.createDirectories(home.resolve("cert")).resolve("keep.pem");
		Files.writeString(keep, "keep");
		ByteArrayOutputStream bytes = new ByteArrayOutputStream();
		try (ZipOutputStream zos = new ZipOutputStream(bytes)) {
			zos.putNextEntry(new ZipEntry("/"));
			zos.closeEntry();
			zos.putNextEntry(new ZipEntry("../evil.txt"));
			zos.write("evil".getBytes(StandardCharsets.UTF_8));
			zos.closeEntry();
		}
		String zip = Base64.encode(bytes.toByteArray());

		IllegalArgumentException error = assertThrows(IllegalArgumentException.class, () -> service.writeCertZipBase64(zip));

		assertEquals("archive entry outside target dir", error.getMessage());
		assertFalse(Files.exists(home.resolve("evil.txt")));
		assertEquals("keep", Files.readString(keep));
	}

	/** Hutool zips an empty directory as a single "/" entry. */
	private String emptyDirZip() throws IOException {
		Path empty = Files.createDirectories(tmp.resolve("empty"));
		return Base64.encode(ZipUtil.zip(empty.toString(), tmp.resolve("empty.zip").toString()));
	}

	private void assertEmptyDir(Path dir) throws IOException {
		try (var files = Files.list(dir)) {
			assertEquals(0, files.count());
		}
	}
}
