package com.cym.config;

import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

import org.noear.solon.core.handle.Context;
import org.noear.solon.server.handle.SessionProps;
import org.wildfly.common.net.Inet;

import io.undertow.server.HttpServerExchange;
import io.undertow.server.handlers.Cookie;
import io.undertow.servlet.spec.HttpServletRequestImpl;
import io.undertow.util.HeaderMap;
import io.undertow.util.HeaderValues;
import io.undertow.util.Headers;

/**
 * 替 session、CSRF 與 SSO state cookie 加上各自的 SameSite 屬性。
 *
 * Solon 的 {@code Cookie} 沒有 SameSite 屬性，這裡在 Undertow 送出回應標頭前（response commit）
 * 改寫同名 cookie。不是跑在 Undertow 上的請求（例如單元測試的假 Context）不做任何事。
 */
public final class SameSiteCookies {
	public static final String SSO_STATE_COOKIE = "NWUI_SSO_STATE";
	static final String LAX = "Lax";
	static final String STRICT = "Strict";

	private SameSiteCookies() {
	}

	/** 跨站回呼需要在頂層導覽時收到 SSO state cookie。 */
	static Map<String, String> modes(String sessionCookieName) {
		return Map.of(sessionCookieName, STRICT, AdminCsrfGuard.COOKIE, STRICT, SSO_STATE_COOKIE, LAX);
	}

	/** 在這個請求的回應送出前，把目標 cookie 設成對應的 SameSite 模式 */
	public static void install(Context ctx, Set<InetAddress> trustedTlsProxies, int hstsMaxAge) {
		Object request = ctx.request();
		if (!(request instanceof HttpServletRequestImpl)) {
			return;
		}
		HttpServerExchange exchange = ((HttpServletRequestImpl) request).getExchange();
		Map<String, String> modes = modes(SessionProps.session_cookieName);
		// 讀底層連線，不用可能被轉發標頭改寫的 scheme、client IP 或 X-Forwarded-For。
		boolean https = exchange.getConnection().getSslSession() != null
				|| trustedHttps(exchange.getConnection().getPeerAddress(InetSocketAddress.class),
						trustedTlsProxies, exchange.getRequestHeaders());
		exchange.addResponseCommitListener(ex -> {
			harden(ex.responseCookies(), modes, https);
			applyHsts(ex.getResponseHeaders(), https, hstsMaxAge);
		});
	}

	static void applyHsts(HeaderMap headers, boolean https, int maxAge) {
		if (https && maxAge >= 0 && !headers.contains(Headers.STRICT_TRANSPORT_SECURITY)) {
			headers.put(Headers.STRICT_TRANSPORT_SECURITY, "max-age=" + maxAge);
		}
	}

	/** 僅解析 IP 字面值，不查 DNS。無效設定在啟動時明確報錯，避免誤以為已啟用。 */
	static Set<InetAddress> parseProxies(String configured) {
		if (configured == null || configured.isBlank()) {
			return Set.of();
		}
		Set<InetAddress> peers = new HashSet<>();
		for (String entry : configured.split(",", -1)) {
			String ip = entry.trim();
			InetAddress address = ip.contains("%") ? null : Inet.parseInetAddress(ip);
			if (address == null || address.isAnyLocalAddress() || address.isMulticastAddress()) {
				throw new IllegalArgumentException("Invalid IP in project.trustedTlsProxies");
			}
			peers.add(address);
		}
		return Set.copyOf(peers);
	}

	static boolean trustedHttps(InetSocketAddress peer, Set<InetAddress> trustedTlsProxies, HeaderMap headers) {
		if (peer == null || peer.isUnresolved() || !trustedTlsProxies.contains(peer.getAddress())) {
			return false;
		}
		HeaderValues proto = headers.get(Headers.X_FORWARDED_PROTO);
		return proto != null && proto.size() == 1 && "https".equalsIgnoreCase(proto.getFirst());
	}

	/** 把名稱在 modes 內的 cookie 設成對應的 SameSite 模式 */
	static void harden(Iterable<Cookie> cookies, Map<String, String> modes, boolean https) {
		for (Cookie cookie : cookies) {
			String mode = modes.get(cookie.getName());
			if (mode != null) {
				cookie.setSameSiteMode(mode);
				if (https) {
					cookie.setSecure(true);
				}
			}
		}
	}
}
