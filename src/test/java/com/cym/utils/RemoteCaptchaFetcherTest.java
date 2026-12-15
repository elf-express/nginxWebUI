package com.cym.utils;

import java.net.URI;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class RemoteCaptchaFetcherTest {
	private static final String CAPTCHA = "/adminPage/login/getRemoteCode";

	@Test
	void existingRulesKept() {
		for (String url : new String[] {
				"http://127.0.0.1:8080/other", "http://u@127.0.0.1:8080" + CAPTCHA,
				"http://127.0.0.1:8080" + CAPTCHA + "#x", "http://169.254.169.254" + CAPTCHA,
				"http://[fe80::1]:8080" + CAPTCHA, "http://e573-no-such-host.invalid" + CAPTCHA,
				"ftp://127.0.0.1" + CAPTCHA }) {
			assertNull(RemoteCaptchaFetcher.validate(url), url);
		}
	}

	@Test
	void metadataNowRejected() {
		assertAll(
				() -> assertNull(RemoteCaptchaFetcher.validate("http://100.100.100.200" + CAPTCHA)),
				() -> assertNull(RemoteCaptchaFetcher.validate("http://[::169.254.169.254]" + CAPTCHA)));
	}

	@Test
	void loopbackStillPasses() {
		URI uri = RemoteCaptchaFetcher.validate("http://127.0.0.1:8080" + CAPTCHA);
		assertNotNull(uri);
		assertEquals(8080, uri.getPort());
	}
}
