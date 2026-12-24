package com.cym.utils;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;

/**
 * E-630：反向代理站台 {@code pem}／{@code key} 指向的既有檔案檢查。
 * <p>
 * 存檔與匯出讀檔共用；不依賴資料庫。只回結果、不丟例外，也不記錄路徑與檔案內容。
 * 私鑰只查標頭，不保證能用，也不保證與憑證成對。
 * </p>
 */
public final class PemFileCheck {
	/** 檔案大小上限（含），單位位元組 */
	public static final long MAX_BYTES = 1_048_576L;

	private static final String CERT_BEGIN = "-----BEGIN CERTIFICATE-----";
	private static final String CERT_END = "-----END CERTIFICATE-----";
	private static final String KEY_PREFIX = "-----BEGIN ";
	private static final String KEY_SUFFIX = "PRIVATE KEY-----";

	public enum Kind {
		CERTIFICATE, PRIVATE_KEY
	}

	public enum Result {
		/** 路徑不存在（憑證可能稍後才放上去） */
		ABSENT,
		/** 存在，且通過檔案檢查 */
		VALID,
		/** 存在但不是合格的一般檔案或內容不符，或無法判斷 */
		INVALID
	}

	private PemFileCheck() {
	}

	public static Result inspect(String path, Kind kind) {
		Path p;
		try {
			p = Paths.get(path);
		} catch (InvalidPathException | NullPointerException e) {
			return Result.INVALID;
		}
		// 以下都跟隨符號連結（Let's Encrypt 的 live/ 是連結）
		if (Files.notExists(p)) {
			return Result.ABSENT;
		}
		if (!Files.isRegularFile(p)) {
			return Result.INVALID;
		}
		byte[] bytes;
		try {
			if (Files.size(p) > MAX_BYTES) {
				return Result.INVALID;
			}
			try (InputStream in = Files.newInputStream(p)) {
				bytes = in.readNBytes((int) MAX_BYTES + 1);
			}
		} catch (IOException | SecurityException e) {
			return Result.INVALID;
		}
		if (bytes.length > MAX_BYTES) {
			return Result.INVALID;
		}
		String text = new String(bytes, StandardCharsets.ISO_8859_1);
		boolean ok = kind == Kind.CERTIFICATE ? hasCertificate(text) : hasPrivateKeyHeader(text);
		return ok ? Result.VALID : Result.INVALID;
	}

	/**
	 * 只把憑證區塊交給解析：合併檔裡的私鑰區塊會讓 CertificateFactory 丟 extra data，
	 * 區塊之外的說明文字與其他類型的區塊也不看。
	 */
	private static boolean hasCertificate(String text) {
		StringBuilder blocks = new StringBuilder();
		int from = 0;
		while (true) {
			int begin = text.indexOf(CERT_BEGIN, from);
			if (begin < 0) {
				break;
			}
			int end = text.indexOf(CERT_END, begin);
			if (end < 0) {
				break;
			}
			end += CERT_END.length();
			blocks.append(text, begin, end).append('\n');
			from = end;
		}
		if (blocks.length() == 0) {
			return false;
		}
		try {
			byte[] data = blocks.toString().getBytes(StandardCharsets.ISO_8859_1);
			return !CertificateFactory.getInstance("X.509").generateCertificates(new ByteArrayInputStream(data))
					.isEmpty();
		} catch (CertificateException e) {
			return false;
		}
	}

	private static boolean hasPrivateKeyHeader(String text) {
		for (String line : text.split("\n")) {
			String l = line.endsWith("\r") ? line.substring(0, line.length() - 1) : line;
			if (isKeyHeader(l)) {
				return true;
			}
		}
		return false;
	}

	/**
	 * 整行等同正規式 {@code -----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----}。
	 * 不用正規式：「([A-Z0-9]+ )*」遇到長行會遞迴到 StackOverflowError。
	 */
	private static boolean isKeyHeader(String line) {
		int end = line.length() - KEY_SUFFIX.length();
		if (end < KEY_PREFIX.length() || !line.startsWith(KEY_PREFIX) || !line.endsWith(KEY_SUFFIX)) {
			return false;
		}
		int i = KEY_PREFIX.length();
		while (i < end) {
			int start = i;
			while (i < end && isUpperOrDigit(line.charAt(i))) {
				i++;
			}
			if (i == start || i >= end || line.charAt(i) != ' ') {
				return false;
			}
			i++;
		}
		return true;
	}

	private static boolean isUpperOrDigit(char c) {
		return (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
	}
}
