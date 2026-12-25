package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;

import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.testsupport.PemFixtures;
import com.cym.utils.PemFileCheck.Kind;
import com.cym.utils.PemFileCheck.Result;

/** E-630 Task 1：pem／key 既有檔案的 PEM 檢查。 */
class PemFileCheckTest {
	@TempDir
	Path dir;

	private String write(String name, String content) throws IOException {
		Path p = dir.resolve(name);
		Files.write(p, content.getBytes(StandardCharsets.ISO_8859_1));
		return p.toString();
	}

	private String writeBytes(String name, byte[] content) throws IOException {
		Path p = dir.resolve(name);
		Files.write(p, content);
		return p.toString();
	}

	/** 私鑰標頭行後面補換行，總長剛好 size 位元組 */
	private String keyOfSize(String name, int size) throws IOException {
		String header = "-----BEGIN PRIVATE KEY-----";
		return write(name, header + "\n".repeat(size - header.length()));
	}

	@Test
	void missingPathIsAbsent() {
		String p = dir.resolve("none.pem").toString();
		assertEquals(Result.ABSENT, PemFileCheck.inspect(p, Kind.CERTIFICATE));
		assertEquals(Result.ABSENT, PemFileCheck.inspect(p, Kind.PRIVATE_KEY));
	}

	@Test
	void directoryIsInvalid() {
		assertEquals(Result.INVALID, PemFileCheck.inspect(dir.toString(), Kind.CERTIFICATE));
		assertEquals(Result.INVALID, PemFileCheck.inspect(dir.toString(), Kind.PRIVATE_KEY));
	}

	@Test
	void unusablePathIsInvalid() {
		assertEquals(Result.INVALID, PemFileCheck.inspect("a\u0000b", Kind.CERTIFICATE));
		assertEquals(Result.INVALID, PemFileCheck.inspect("a\u0000b", Kind.PRIVATE_KEY));
	}

	@Test
	void sizeLimitIsInclusive() throws IOException {
		assertEquals(Result.VALID, PemFileCheck.inspect(keyOfSize("k1.key", 1_048_576), Kind.PRIVATE_KEY));
		assertEquals(Result.INVALID, PemFileCheck.inspect(keyOfSize("k2.key", 1_048_577), Kind.PRIVATE_KEY));
		assertEquals(Result.INVALID, PemFileCheck.inspect(keyOfSize("k3.key", 2 * 1_048_576), Kind.PRIVATE_KEY));
	}

	@Test
	void certificateIsValid() throws IOException {
		assertEquals(Result.VALID,
				PemFileCheck.inspect(write("a.pem", PemFixtures.certificatePem()), Kind.CERTIFICATE));
	}

	@Test
	void nonCertificateContentIsInvalid() throws IOException {
		String[] contents = { "hello", "root:x:0:0", "", "-----BEGIN CERTIFICATE-----\n",
				"-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----\n" };
		for (int i = 0; i < contents.length; i++) {
			assertEquals(Result.INVALID, PemFileCheck.inspect(write("c" + i + ".pem", contents[i]), Kind.CERTIFICATE),
					"content #" + i);
		}
	}

	@Test
	void derCertificateIsInvalid() throws Exception {
		X509Certificate cert = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(
				new ByteArrayInputStream(PemFixtures.certificatePem().getBytes(StandardCharsets.ISO_8859_1)));
		String p = writeBytes("a.der", cert.getEncoded());
		assertEquals(Result.INVALID, PemFileCheck.inspect(p, Kind.CERTIFICATE));
	}

	@Test
	void privateKeyHeadersAreRecognised() throws IOException {
		String[] types = { "PRIVATE KEY", "RSA PRIVATE KEY", "EC PRIVATE KEY", "ENCRYPTED PRIVATE KEY",
				"OPENSSH PRIVATE KEY" };
		for (String type : types) {
			String p = write("k.key", "-----BEGIN " + type + "-----\nAAAA\n-----END " + type + "-----\n");
			assertEquals(Result.VALID, PemFileCheck.inspect(p, Kind.PRIVATE_KEY), type);
		}
	}

	@Test
	void otherHeadersAreNotPrivateKeys() throws IOException {
		String[] contents = { "-----BEGIN PUBLIC KEY-----\nAAAA\n", "-----BEGIN private key-----\nAAAA\n",
				" -----BEGIN PRIVATE KEY-----\nAAAA\n", "-----BEGIN PRIVATE KEY-----x\nAAAA\n" };
		for (int i = 0; i < contents.length; i++) {
			assertEquals(Result.INVALID, PemFileCheck.inspect(write("o" + i + ".key", contents[i]), Kind.PRIVATE_KEY),
					"content #" + i);
		}
	}

	@Test
	void kindsAreNotInterchangeable() throws IOException {
		String cert = write("a.pem", PemFixtures.certificatePem());
		String key = write("a.key", PemFixtures.privateKeyPem());
		assertEquals(Result.INVALID, PemFileCheck.inspect(cert, Kind.PRIVATE_KEY));
		assertEquals(Result.INVALID, PemFileCheck.inspect(key, Kind.CERTIFICATE));
	}

	@Test
	void symlinkIsFollowed() throws IOException {
		Path target = dir.resolve("real.pem");
		Files.writeString(target, PemFixtures.certificatePem(), StandardCharsets.ISO_8859_1);
		Path link = dir.resolve("link.pem");
		Path dangling = dir.resolve("dangling.pem");
		try {
			Files.createSymbolicLink(link, target);
			Files.createSymbolicLink(dangling, dir.resolve("gone.pem"));
		} catch (UnsupportedOperationException | IOException e) {
			Assumptions.assumeTrue(false, "symbolic links are not available");
		}
		assertEquals(Result.VALID, PemFileCheck.inspect(link.toString(), Kind.CERTIFICATE));
		assertEquals(Result.ABSENT, PemFileCheck.inspect(dangling.toString(), Kind.CERTIFICATE));
	}

	@Test
	void combinedCertAndKeyFileIsAccepted() throws IOException {
		String certThenKey = write("c1.pem", PemFixtures.certificatePem() + PemFixtures.privateKeyPem());
		String keyThenCert = write("c2.pem", PemFixtures.privateKeyPem() + PemFixtures.certificatePem());
		for (String p : new String[] { certThenKey, keyThenCert }) {
			assertEquals(Result.VALID, PemFileCheck.inspect(p, Kind.CERTIFICATE), p);
			assertEquals(Result.VALID, PemFileCheck.inspect(p, Kind.PRIVATE_KEY), p);
		}
	}

	@Test
	void privateKeyWithCrlfIsAccepted() throws IOException {
		String p = write("k.key", PemFixtures.privateKeyPem().replace("\n", "\r\n"));
		assertEquals(Result.VALID, PemFileCheck.inspect(p, Kind.PRIVATE_KEY));
	}

	@Test
	void certificateChainWithLeadingTextIsAccepted() throws IOException {
		String cert = PemFixtures.certificatePem();
		String p = write("chain.pem", "subject=CN=x\n" + cert + "# intermediate\n" + cert);
		assertEquals(Result.VALID, PemFileCheck.inspect(p, Kind.CERTIFICATE));
	}

	@Test
	void longHeaderLineDoesNotThrow() throws IOException {
		String begin = "-----BEGIN " + "A ".repeat(400_000);
		assertEquals(Result.INVALID, PemFileCheck.inspect(write("l1.key", begin + "PRIVATE KEY\n"), Kind.PRIVATE_KEY));
		assertEquals(Result.INVALID, PemFileCheck.inspect(write("l2.key", begin + "x\n"), Kind.PRIVATE_KEY));
		assertEquals(Result.VALID, PemFileCheck.inspect(write("l3.key", begin + "PRIVATE KEY-----\n"), Kind.PRIVATE_KEY));
		assertEquals(Result.INVALID, PemFileCheck.inspect(write("l4.key", "-----BEGIN  PRIVATE KEY-----\n"), Kind.PRIVATE_KEY));
		assertEquals(Result.INVALID, PemFileCheck.inspect(write("l5.key", "-----BEGIN RSAPRIVATE KEY-----\n"), Kind.PRIVATE_KEY));
		assertEquals(Result.INVALID, PemFileCheck.inspect(write("l6.key", "-----BEGIN PRIVATE KEY-----"+"-----BEGIN \n"), Kind.PRIVATE_KEY));
	}
}
