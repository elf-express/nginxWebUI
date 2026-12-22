package com.cym.testsupport;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.Base64;
import java.util.Comparator;
import java.util.concurrent.TimeUnit;

/**
 * 測試用的 PEM 資料，只供測試，不對應任何真的網域。
 * cert()、key() 是第一次用到時以 keytool 產生的一對（私鑰不進版本庫），可以解析，用在要核對到期日與配對的測試；
 * certificatePem() 也在執行時產生，privateKeyPem() 只有標頭有意義，用在只看 PEM 外形的測試（E-630）。
 */
public final class PemFixtures {
	private static String certificate;
	private static String[] pair;

	private PemFixtures() {
	}

	public static String cert() {
		return pair()[0];
	}

	public static String key() {
		return pair()[1];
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

	static X509Certificate parse() {
		try {
			return (X509Certificate) CertificateFactory.getInstance("X.509")
					.generateCertificate(new ByteArrayInputStream(cert().getBytes(StandardCharsets.US_ASCII)));
		} catch (CertificateException e) {
			throw new IllegalStateException(e);
		}
	}

	private static synchronized String[] pair() {
		if (pair == null) {
			pair = generatePair(Path.of(System.getProperty("java.io.tmpdir")));
		}
		return pair;
	}

	/** 在 parent 底下的暫存目錄產生一對，回傳 { 憑證 PEM, 私鑰 PEM }；暫存目錄用完就刪 */
	static String[] generatePair(Path parent) {
		Path dir = null;
		try {
			dir = Files.createTempDirectory(parent, "e553-pem");
			String keytool = Path.of(System.getProperty("java.home"), "bin", "keytool").toString();
			Path store = dir.resolve("e553.p12");
			run(keytool, "-genkeypair", "-alias", "e553", "-keyalg", "RSA", "-keysize", "2048",
					"-dname", "CN=e553.invalid", "-startdate", "-2d", "-validity", "30",
					"-storetype", "PKCS12", "-keystore", store.toString(), "-storepass", "changeit");
			char[] password = "changeit".toCharArray();
			KeyStore keys = KeyStore.getInstance("PKCS12");
			try (InputStream in = Files.newInputStream(store)) {
				keys.load(in, password);
			}
			return new String[] { pem("CERTIFICATE", keys.getCertificate("e553").getEncoded()),
					pem("PRIVATE KEY", keys.getKey("e553", password).getEncoded()) };
		} catch (IOException | GeneralSecurityException e) {
			throw new IllegalStateException("cannot generate test key pair", e);
		} finally {
			deleteQuietly(dir);
		}
	}

	private static String pem(String label, byte[] der) {
		String body = Base64.getMimeEncoder(64, new byte[] { '\n' }).encodeToString(der);
		return "-----BEGIN " + label + "-----\n" + body + "\n-----END " + label + "-----\n";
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
