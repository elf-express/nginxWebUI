package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.InetSocketAddress;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.testsupport.FakeContext;

import io.undertow.server.handlers.Cookie;
import io.undertow.server.handlers.CookieImpl;
import io.undertow.util.HeaderMap;
import io.undertow.util.Headers;

/** session cookie 與 CSRF token cookie 送出前要加上 SameSite=Strict，其他 cookie 不動 */
class SameSiteCookiesTest {

	private static final String SESSION = "SOLONID";

	@Test
	void modesCoverSessionCsrfAndSsoState() {
		assertEquals("Strict", SameSiteCookies.modes(SESSION).get(SESSION));
		assertEquals("Strict", SameSiteCookies.modes(SESSION).get(AdminCsrfGuard.COOKIE));
		assertEquals("Lax", SameSiteCookies.modes(SESSION).get("NWUI_SSO_STATE"));
	}

	@Test
	void ssoStateIsLaxAndSecureOnHttps() {
		for (boolean https : List.of(false, true)) {
			var cookie = new CookieImpl("NWUI_SSO_STATE", "state");
			SameSiteCookies.harden(List.of(cookie), SameSiteCookies.modes(SESSION), https);
			assertEquals("Lax", cookie.getSameSiteMode());
			assertEquals(https, cookie.isSecure());
		}
	}

	@Test
	void hardensOnlyTargetCookies() {
		Cookie session = new CookieImpl(SESSION, "s");
		Cookie csrf = new CookieImpl(AdminCsrfGuard.COOKIE, "t");
		Cookie other = new CookieImpl("other", "o");

		SameSiteCookies.harden(List.of(session, csrf, other), SameSiteCookies.modes(SESSION), true);

		assertEquals("Strict", session.getSameSiteMode());
		assertEquals("Strict", csrf.getSameSiteMode());
		assertNull(other.getSameSiteMode());
		assertTrue(session.isSecure());
		assertTrue(csrf.isSecure());
		assertFalse(other.isSecure());
	}

	@Test
	void httpDoesNotOverrideExistingSecureFlags() {
		Cookie session = new CookieImpl(SESSION, "s");
		Cookie csrf = new CookieImpl(AdminCsrfGuard.COOKIE, "t").setSecure(true);
		SameSiteCookies.harden(List.of(session, csrf), SameSiteCookies.modes(SESSION), false);
		assertFalse(session.isSecure());
		assertTrue(csrf.isSecure());
	}

	@Test
	void requiresExactPeerAndSingleHttpsValue() {
		InetSocketAddress peer = new InetSocketAddress("192.0.2.1", 1234);
		var trusted = SameSiteCookies.parseProxies("192.0.2.2, 192.0.2.1");
		HeaderMap headers = new HeaderMap();
		headers.put(Headers.X_FORWARDED_FOR, "192.0.2.10");
		assertFalse(SameSiteCookies.trustedHttps(peer, trusted, headers));
		headers.put(Headers.X_FORWARDED_PROTO, "HTTPS");
		assertTrue(SameSiteCookies.trustedHttps(peer, trusted, headers));
		assertFalse(SameSiteCookies.trustedHttps(peer, SameSiteCookies.parseProxies(""), headers));
		assertFalse(SameSiteCookies.trustedHttps(peer, SameSiteCookies.parseProxies("192.0.2.10"), headers));
		headers.add(Headers.X_FORWARDED_PROTO, "http");
		assertFalse(SameSiteCookies.trustedHttps(peer, trusted, headers));
		headers.put(Headers.X_FORWARDED_PROTO, "https, http");
		assertFalse(SameSiteCookies.trustedHttps(peer, trusted, headers));
	}

	@Test
	void acceptsEquivalentIpv6LiteralsButRejectsNamesAndWildcards() {
		assertEquals(SameSiteCookies.parseProxies("2001:db8::1"),
				SameSiteCookies.parseProxies("2001:0db8:0:0:0:0:0:1"));
		for (String invalid : List.of("localhost", "0.0.0.0", "::", "192.0.2.1/24", "192.0.2.1,", "fe80::1%1")) {
			assertThrows(IllegalArgumentException.class, () -> SameSiteCookies.parseProxies(invalid));
		}
	}

	@Test
	void hstsOnlyOnHttpsAndPreservesExistingHeader() {
		HeaderMap headers = new HeaderMap();
		SameSiteCookies.applyHsts(headers, false, 300);
		SameSiteCookies.applyHsts(headers, true, -1);
		assertFalse(headers.contains(Headers.STRICT_TRANSPORT_SECURITY));
		SameSiteCookies.applyHsts(headers, true, 0);
		SameSiteCookies.applyHsts(headers, true, 300);
		assertEquals(1, headers.get(Headers.STRICT_TRANSPORT_SECURITY).size());
		assertEquals("max-age=0", headers.getFirst(Headers.STRICT_TRANSPORT_SECURITY));
	}

	@Test
	void ignoresNonUndertowRequests() {
		// 單元測試的假 Context 沒有 Undertow exchange，不應丟例外
		SameSiteCookies.install(new FakeContext("/adminPage/server"), SameSiteCookies.parseProxies(""), 300);
	}
}
