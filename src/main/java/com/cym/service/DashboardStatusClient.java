package com.cym.service;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 讀本機監控端點（E-485）的 stub_status。直接用 socket 對 IPv4 127.0.0.1 送一次 HTTP/1.0 GET：
 * 不走 proxy、不跟轉址、不重試；連線與每次讀取各 1 秒逾時，整次抓取另有 2 秒期限。
 * 回應須為 200、沒有 Transfer-Encoding、token 相符且能解析出三個計數器。
 */
public final class DashboardStatusClient {
	static final int TIMEOUT_MS = 1000;
	static final int DEADLINE_MS = 2000;
	static final int MAX_HEADER = 8192;
	static final int MAX_BODY = 4096;
	public static final String TOKEN_MISMATCH = QpsMonitorConf.TOKEN_MISMATCH;
	public static final String FETCH_FAILED = "fetchFailed";

	private static final Pattern COUNTERS = Pattern.compile("server accepts handled requests\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)");
	private static final Pattern CONTENT_LENGTH = Pattern.compile("[0-9]{1,10}");
	private static final Pattern STATUS_LINE =Pattern.compile("HTTP/1\\.[01] (\\d{3})(?: .*)?");
	private static final byte[] HEADER_END = { '\r', '\n', '\r', '\n' };
	private static final InetAddress LOOPBACK_V4 = loopbackV4();

	private DashboardStatusClient() {
	}

	/** stub_status 的三個累計計數器 */
	public record Counters(long accepts, long handled, long requests) {
	}

	/** 一次抓取的結果；成功時 counters 有值、error 為 null */
	public record Probe(Counters counters, String error) {
		public boolean ok() {
			return counters != null;
		}

		static Probe success(Counters counters) {
			return new Probe(counters, null);
		}

		static Probe failure(String error) {
			return new Probe(null, error);
		}
	}

	/** 回應標頭解析結果；contentLength 為 -1 表示沒有提供 */
	private record Head(int status, String token, boolean chunked, long contentLength, int bodyStart) {
	}

	public static Probe fetch(int port, String token) {
		try (Socket socket = new Socket(Proxy.NO_PROXY)) {
			long deadline = System.nanoTime() + DEADLINE_MS * 1_000_000L;
			socket.connect(new InetSocketAddress(LOOPBACK_V4, port), TIMEOUT_MS);
			socket.setSoTimeout(TIMEOUT_MS);

			OutputStream out = socket.getOutputStream();
			out.write(("GET " + QpsMonitorConf.PATH + " HTTP/1.0\r\n"
					+ "Host: 127.0.0.1:" + port + "\r\n"
					+ "Connection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
			out.flush();

			// 讀到標頭結尾為止，標頭總長超過上限即失敗
			InputStream in = socket.getInputStream();
			byte[] buf = new byte[MAX_HEADER + MAX_BODY];
			int len = 0;
			int headerEnd = -1;
			while (headerEnd < 0) {
				if (len >= MAX_HEADER) {
					return Probe.failure(FETCH_FAILED);
				}
				int n = readWithin(socket, in, buf, len, MAX_HEADER - len, deadline);
				if (n < 0) {
					return Probe.failure(FETCH_FAILED);
				}
				len += n;
				headerEnd = indexOf(buf, len, HEADER_END);
			}

			Head head = parseHead(new String(buf, 0, headerEnd, StandardCharsets.ISO_8859_1), headerEnd + HEADER_END.length);
			if (head == null || head.status() != 200 || head.chunked()) {
				return Probe.failure(FETCH_FAILED);
			}
			if (!tokenMatches(token, head.token())) {
				return Probe.failure(TOKEN_MISMATCH);
			}

			// 讀 body：有 Content-Length 讀到該長度，否則讀到對方關閉；最多 MAX_BODY
			int bodyLimit = head.contentLength() < 0 ? MAX_BODY : (int) Math.min(head.contentLength(), MAX_BODY);
			int bodyLen = Math.min(len - head.bodyStart(), bodyLimit);
			byte[] body = Arrays.copyOfRange(buf, head.bodyStart(), head.bodyStart() + MAX_BODY);
			while (bodyLen < bodyLimit) {
				int n = readWithin(socket, in, body, bodyLen, bodyLimit - bodyLen, deadline);
				if (n < 0) {
					break;
				}
				bodyLen += n;
			}
			if (head.contentLength() >= 0 && bodyLen < bodyLimit) {
				return Probe.failure(FETCH_FAILED);
			}

			Counters counters = parse(new String(body, 0, bodyLen, StandardCharsets.US_ASCII));
			return counters == null ? Probe.failure(FETCH_FAILED) : Probe.success(counters);
		} catch (IOException | RuntimeException e) {
			return Probe.failure(FETCH_FAILED);
		}
	}

	/** 在整體期限內讀一次；每次讀取逾時取 1 秒與剩餘期限的較小值 */
	private static int readWithin(Socket socket, InputStream in, byte[] buf, int off, int len, long deadline) throws IOException {
		long remainingMs = (deadline - System.nanoTime()) / 1_000_000L;
		if (remainingMs <= 0) {
			throw new SocketTimeoutException("qps monitor fetch deadline exceeded");
		}
		socket.setSoTimeout((int) Math.min(TIMEOUT_MS, remainingMs));
		return in.read(buf, off, len);
	}

	/** 在 buf 前 len 個位元組中找 needle，回傳起點；找不到回 -1 */
	private static int indexOf(byte[] buf, int len, byte[] needle) {
		for (int i = 0; i + needle.length <= len; i++) {
			boolean match = true;
			for (int j = 0; j < needle.length; j++) {
				if (buf[i + j] != needle[j]) {
					match = false;
					break;
				}
			}
			if (match) {
				return i;
			}
		}
		return -1;
	}

	/** 解析狀態列與標頭（名稱不分大小寫）；格式不符回 null，token 標頭重複時視為沒有 token */
	private static Head parseHead(String head, int bodyStart) {
		String[] lines = head.split("\r\n", -1);
		Matcher status = STATUS_LINE.matcher(lines[0]);
		if (!status.matches()) {
			return null;
		}
		String token = null;
		int tokenCount = 0;
		boolean chunked = false;
		long contentLength = -1;
		for (int i = 1; i < lines.length; i++) {
			int colon = lines[i].indexOf(':');
			if (colon <= 0) {
				return null;
			}
			String name = lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT);
			String value = lines[i].substring(colon + 1).trim();
			if (name.equals("transfer-encoding")) {
				chunked = true;
			} else if (name.equals("content-length")) {
				// 只接受出現一次、1–10 位純數字
				if (contentLength >= 0 || !CONTENT_LENGTH.matcher(value).matches()) {
					return null;
				}
				contentLength = Long.parseLong(value);
			} else if (name.equals(QpsMonitorConf.TOKEN_HEADER.toLowerCase(Locale.ROOT))) {
				token = value;
				tokenCount++;
			}
		}
		return new Head(Integer.parseInt(status.group(1)), tokenCount == 1 ? token : null, chunked, contentLength, bodyStart);
	}

	/** IPv4 127.0.0.1，不經名稱解析 */
	private static InetAddress loopbackV4() {
		try {
			return InetAddress.getByAddress(new byte[] { 127, 0, 0, 1 });
		} catch (UnknownHostException e) {
			throw new IllegalStateException(e);
		}
	}

	/** 解析 stub_status 的 accepts、handled、requests；格式不符回 null */
	static Counters parse(String body) {
		if (body == null) {
			return null;
		}
		Matcher m = COUNTERS.matcher(body);
		if (!m.find()) {
			return null;
		}
		try {
			return new Counters(Long.parseLong(m.group(1)), Long.parseLong(m.group(2)), Long.parseLong(m.group(3)));
		} catch (NumberFormatException e) {
			return null;
		}
	}

	/** 固定時間比對回應標頭的 token */
	static boolean tokenMatches(String expected, String actual) {
		if (expected == null || actual == null) {
			return false;
		}
		return MessageDigest.isEqual(expected.getBytes(StandardCharsets.UTF_8), actual.trim().getBytes(StandardCharsets.UTF_8));
	}
}
