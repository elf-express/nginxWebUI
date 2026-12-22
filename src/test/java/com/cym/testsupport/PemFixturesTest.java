package com.cym.testsupport;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyFactory;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.Base64;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** E-617：測試憑證在執行時產生，憑證與私鑰配對，也不留下 keystore。失敗訊息不可帶出 PEM 內容。 */
class PemFixturesTest {
	private static final byte[] DATA = "e553".getBytes(StandardCharsets.US_ASCII);

	@Test
	void pairMatches() throws Exception {
		String body = PemFixtures.key().replaceAll("-----[A-Z ]+-----", "");
		PrivateKey key = KeyFactory.getInstance("RSA")
				.generatePrivate(new PKCS8EncodedKeySpec(Base64.getMimeDecoder().decode(body)));
		Signature signature = Signature.getInstance("SHA256withRSA");
		signature.initSign(key);
		signature.update(DATA);
		byte[] signed = signature.sign();
		signature.initVerify(PemFixtures.parse().getPublicKey());
		signature.update(DATA);
		assertTrue(signature.verify(signed), "憑證與私鑰不是一對");

		assertEquals(TimeUnit.DAYS.toMillis(30), PemFixtures.notAfter() - PemFixtures.notBefore());
		assertTrue(PemFixtures.notBefore() < System.currentTimeMillis(), "起日要早於現在");
	}

	@Test
	void sameInstanceEveryCall() {
		assertTrue(PemFixtures.cert() == PemFixtures.cert(), "cert() 要回傳同一個物件");
		assertTrue(PemFixtures.key() == PemFixtures.key(), "key() 要回傳同一個物件");
	}

	@Test
	void noKeystoreLeftOver(@TempDir Path parent) throws IOException {
		String[] pair = PemFixtures.generatePair(parent);
		assertEquals(2, pair.length);
		assertTrue(pair[0].startsWith("-----BEGIN CERTIFICATE-----\n"), "第一段要是憑證");
		assertTrue(pair[1].startsWith("-----BEGIN PRIVATE KEY-----\n"), "第二段要是私鑰");
		try (Stream<Path> files = Files.list(parent)) {
			assertEquals(0, files.count(), "暫存目錄要刪乾淨");
		}
	}
}
