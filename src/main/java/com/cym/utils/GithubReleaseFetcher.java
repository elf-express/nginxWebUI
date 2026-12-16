package com.cym.utils;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;

/** 只供排程讀取固定的 GitHub Release API。 */
public final class GithubReleaseFetcher {
	public static final int TIMEOUT_MS = 3000;
	public static final int MAX_BYTES = 262144;

	private GithubReleaseFetcher() {
	}

	public static String fetch(String url) {
		HttpURLConnection conn = null;
		try {
			conn = (HttpURLConnection) URI.create(url).toURL().openConnection();
			conn.setInstanceFollowRedirects(false);
			conn.setConnectTimeout(TIMEOUT_MS);
			conn.setReadTimeout(TIMEOUT_MS);
			conn.setUseCaches(false);
			conn.setRequestProperty("Accept", "application/vnd.github+json");
			conn.setRequestProperty("User-Agent", "nginxWebUI");
			if (conn.getResponseCode() != HttpURLConnection.HTTP_OK) {
				return null;
			}
			try (InputStream input = conn.getInputStream()) {
				byte[] bytes = input.readNBytes(MAX_BYTES + 1);
				return bytes.length > MAX_BYTES ? null : new String(bytes, StandardCharsets.UTF_8);
			}
		} catch (IOException | RuntimeException e) {
			return null;
		} finally {
			if (conn != null) {
				conn.disconnect();
			}
		}
	}
}
