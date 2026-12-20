package com.cym.testsupport;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;

/**
 * E-630：測試用的 PEM 資料。憑證在執行時以 JDK 的 keytool 產生，私鑰不進版控。
 */
public final class PemFixtures {
	private static String certificate;

	private PemFixtures() {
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
			files.sorted(java.util.Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
		} catch (IOException ignored) {
			// 暫存目錄清不掉不影響測試結果
		}
	}
}
