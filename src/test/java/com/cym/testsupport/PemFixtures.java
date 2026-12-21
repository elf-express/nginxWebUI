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
import java.util.Comparator;
import java.util.concurrent.TimeUnit;

/**
 * 測試用的 PEM 資料，只供測試，不對應任何真的網域。
 * cert()、key() 是固定的一對（src/test/resources/cert/e553-test.*），可以解析，用在要核對到期日與配對的測試；
 * certificatePem() 在執行時以 keytool 產生，privateKeyPem() 只有標頭有意義，用在只看 PEM 外形的測試（E-630）。
 */
public final class PemFixtures {
	private static String certificate;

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

	/** 自簽憑證的 PEM（keytool 輸出，CRLF 行尾）；第一次呼叫時產生並快取 */
	public static synchronized String certificatePem() {
		if (certificate == null) {
			certificate = generateCertificate();
		}
		return certificate;
	}

	/** 只有標頭有意義的私鑰 PEM；檢查只看標頭，不需要真的金鑰 */
	public static String privateKeyPem() {
		return "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n";
	}

	private static String generateCertificate() {
		Path dir = null;
		try {
			dir = Files.createTempDirectory("e630-pem");
			String keytool = Path.of(System.getProperty("java.home"), "bin", "keytool").toString();
			String store = dir.resolve("e596.p12").toString();
			String pem = dir.resolve("e596.pem").toString();
			run(keytool, "-genkeypair", "-alias", "e596", "-keyalg", "EC", "-dname", "CN=e596.invalid",
					"-validity", "1", "-storetype", "PKCS12", "-keystore", store, "-storepass", "changeit");
			run(keytool, "-exportcert", "-rfc", "-alias", "e596", "-keystore", store, "-storepass", "changeit",
					"-file", pem);
			return Files.readString(Path.of(pem), StandardCharsets.ISO_8859_1);
		} catch (IOException e) {
			throw new IllegalStateException("cannot generate test certificate", e);
		} finally {
			deleteQuietly(dir);
		}
	}

	private static void run(String... command) throws IOException {
		Process process = new ProcessBuilder(command).redirectErrorStream(true).start();
		process.getOutputStream().close();
		String output = new String(process.getInputStream().readAllBytes(), StandardCharsets.ISO_8859_1);
		try {
			if (!process.waitFor(60, TimeUnit.SECONDS)) {
				process.destroyForcibly();
				throw new IllegalStateException("keytool timed out");
			}
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new IllegalStateException("keytool interrupted", e);
		}
		if (process.exitValue() != 0) {
			throw new IllegalStateException("keytool exit " + process.exitValue() + ": " + output);
		}
	}

	private static void deleteQuietly(Path dir) {
		if (dir == null) {
			return;
		}
		try (var files = Files.walk(dir)) {
			files.sorted(Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
		} catch (IOException ignored) {
			// 暫存目錄清不掉不影響測試結果
		}
	}
}
