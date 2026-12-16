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

    private URI captcha(String authority) {
        return RemoteCaptchaFetcher.validate("http://" + authority + RemoteCaptchaFetcher.CAPTCHA_PATH);
    }
    @Test void bracketedIpv6Passes() { assertNotNull(captcha("[::1]:8080")); }
    @Test void bareIpv6IsBracketed() {
        URI uri = RemoteCaptchaFetcher.validate("http://::1:8080" + RemoteCaptchaFetcher.CAPTCHA_PATH + "?t=x");
        assertNotNull(uri);
        assertEquals("[::1]", uri.getHost());
        assertEquals(8080, uri.getPort());
        assertEquals("t=x", uri.getRawQuery());
    }
    @Test void linkLocalStillRejected() {
        assertNull(captcha("fe80::1:8080"));
        assertNull(captcha("[fe80::1]:8080"));
    }
    @Test void anyStillRejected() {
        assertNull(captcha(":::8080"));
        assertNull(captcha("0:0:0:0:0:0:0:0:8080"));
    }
    @Test void multicastStillRejected() { assertNull(captcha("ff02::1:8080")); }
    @Test void otherRulesUnchanged() {
        assertNull(RemoteCaptchaFetcher.validate("http://::1:8080/other"));
        assertNull(RemoteCaptchaFetcher.validate("ftp://::1:8080" + RemoteCaptchaFetcher.CAPTCHA_PATH));
        assertNull(captcha("user@::1:8080"));
    }
    @Test void badPortNotRewritten() { assertNull(captcha("::1:99999")); }

	@Test
	void acceptsSpacesAroundHostAndPort() {
		for (String authority : new String[] { " 127.0.0.1 : 8080 ", " ::1 : 8080 ", " [::1] : 8080 " }) {
			URI uri = captcha(authority);
			assertNotNull(uri, authority);
			assertEquals(authority.contains("::") ? "[::1]" : "127.0.0.1", uri.getHost());
			assertEquals(8080, uri.getPort());
		}
	}

	@Test
	void authorityWhitespaceCannotHideInvalidInput() {
		for (String authority : new String[] { "127.0.0. 1 :8080", " :: 1 :8080", " 127.0.0.1 : 80 80 ",
				" 127.0.0.1 : 0 ", " user@127.0.0.1 : 8080 ", " 127.0.0.1\t:8080",
				" 127.0.0.1 :\n8080", " 127.0.0.1　:8080", " fe80::1 : 8080 " }) {
			assertNull(captcha(authority), authority);
		}
	}
}
