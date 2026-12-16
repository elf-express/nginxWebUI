package com.cym.utils;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.util.concurrent.atomic.AtomicInteger;

import com.sun.net.httpserver.HttpServer;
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

	private static final String ID = "0123456789abcdef0123456789abcdef";

	@Test
	void withCodeIdReplacesQuery() {
		String base = "http://1.2.3.4:8080" + CAPTCHA;
		URI validated = RemoteCaptchaFetcher.validate(base + "?t=123&x=1");
		assertEquals(URI.create(base + "?codeId=" + ID), RemoteCaptchaFetcher.withCodeId(validated, ID));
	}

	private static class ImageStub implements AutoCloseable {
		private final HttpServer server;
		private final AtomicInteger requests = new AtomicInteger();
		private final String base;

		ImageStub() throws IOException {
			server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
			server.createContext("/", exchange -> {
				requests.incrementAndGet();
				try (exchange) {
					exchange.getResponseHeaders().set("Content-Type", "image/png");
					exchange.sendResponseHeaders(200, 1);
					exchange.getResponseBody().write(1);
				}
			});
			server.start();
			base = "http://127.0.0.1:" + server.getAddress().getPort();
		}

		@Override
		public void close() {
			server.stop(0);
		}
	}

	@Test
	void fetchWithMalformedCodeIdIsNull() throws IOException {
		try (ImageStub stub = new ImageStub()) {
			String url = stub.base + CAPTCHA;
			assertNotNull(RemoteCaptchaFetcher.fetch(url, ID));
			for (String id : new String[] { null, "", ID + "&x=1", ID.substring(1) }) {
				assertNull(RemoteCaptchaFetcher.fetch(url, id));
			}
			assertEquals(1, stub.requests.get());
		}
	}

	@Test
	void fetchWithCodeIdKeepsValidation() throws IOException {
		try (ImageStub stub = new ImageStub()) {
			String valid = stub.base + CAPTCHA;
			assertNotNull(RemoteCaptchaFetcher.fetch(valid, ID));
			assertEquals(1, stub.requests.get());
			for (String url : new String[] { stub.base + "/other", valid.replace("://", "://user@"),
					valid.replace("127.0.0.1", "0.0.0.0") }) {
				assertNull(RemoteCaptchaFetcher.fetch(url, ID), url);
				assertEquals(1, stub.requests.get(), url);
			}
		}
	}
}
