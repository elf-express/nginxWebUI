package com.cym.testsupport;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;

/** 測試用的自簽憑證與私鑰（src/test/resources/cert/e553-test.*），只供測試，不對應任何真的網域。 */
public final class PemFixtures {
	private PemFixtures() {
	}

	public static String cert() {
		return read("/cert/e553-test.pem");
	}

	public static String key() {
		return read("/cert/e553-test.key");
	}

	public static Path writeCert(Path path) throws IOException {
		return Files.writeString(path, cert());
	}

	public static Path writeKey(Path path) throws IOException {
		return Files.writeString(path, key());
	}

	public static long notBefore() {
		return parse().getNotBefore().getTime();
	}

	public static long notAfter() {
		return parse().getNotAfter().getTime();
	}

	private static X509Certificate parse() {
		try {
			return (X509Certificate) CertificateFactory.getInstance("X.509")
					.generateCertificate(new ByteArrayInputStream(cert().getBytes(StandardCharsets.US_ASCII)));
		} catch (CertificateException e) {
			throw new IllegalStateException(e);
		}
	}

	private static String read(String name) {
		try (InputStream in = PemFixtures.class.getResourceAsStream(name)) {
			return new String(in.readAllBytes(), StandardCharsets.US_ASCII);
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
	}
}
