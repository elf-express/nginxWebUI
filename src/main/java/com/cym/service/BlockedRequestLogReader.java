package com.cym.service;

import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * 讀 nginx access log（log_format main）尾端，挑出 444（CrowdSec 封鎖）、403（WAF／黑名單／國家）、
 * 503（防護服務暫停）的請求，依 IP＋站台彙總。只讀最後 maxBytes，避免大檔吃記憶體。
 */
public final class BlockedRequestLogReader {
	private static final Logger logger = LoggerFactory.getLogger(BlockedRequestLogReader.class);
	public static final long DEFAULT_MAX_BYTES = 8L * 1024 * 1024;
	/** maxBytes 的上限；傳入更大的值以此為準 */
	public static final long MAX_READ_BYTES = 64L * 1024 * 1024;
	public static final int MAX_ROWS = 200;
	public static final Set<Integer> BLOCKED = Set.of(444, 403, 503);

	// $remote_addr - $remote_user [$time_local] "$request" $status $bytes "$referer" "$ua" 之後的引號欄位數只認 0、1、4、5：
	// 5 = 內建格式（4 個 GeoIP + "$host"），只有這種的第 5 個是站台；0、1、4 沒有站台欄位（單一欄位可能是自訂的 X-Forwarded-For）
	private static final Pattern MAIN = Pattern.compile("^(\\S+) \\S+ \\S+ \\[([^\\]]+)\\] \"([^\"]*)\" (\\d{3}) \\S+ \"[^\"]*\" \"([^\"]*)\""
			+ "(?:(?: \"[^\"]*\"){4}(?: \"([^\"]*)\")?| \"[^\"]*\")?\\s*$");
	private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("dd/MMM/yyyy:HH:mm:ss Z", Locale.ENGLISH);

	private BlockedRequestLogReader() {
	}

	/** hostLogged：這行有沒有 "$host" 欄位（值為空或 "-" 也算有） */
	public record Line(String ip, Instant time, int status, String request, String userAgent, String host, boolean hostLogged) {
		/** host 不為 null 表示有站台欄位 */
		public Line(String ip, Instant time, int status, String request, String userAgent, String host) {
			this(ip, time, status, request, userAgent, host, host != null);
		}
	}

	/** statuses：狀態碼 → 次數，依狀態碼排序，不可修改 */
	public record Row(String ip, String host, int count, Instant lastTime, Map<Integer, Integer> statuses) {
	}

	/**
	 * truncated：檔案比 maxBytes 大，只讀了尾端；readable：檔案存在且讀得到（false 時其他欄位都是空的）；
	 * rowsTruncated：彙總結果超過 MAX_ROWS，rows 只留次數最多的 MAX_ROWS 列。
	 */
	public record Result(List<Row> rows, boolean hostSupported, Instant coverFrom, Instant coverTo, boolean truncated,
			boolean readable, boolean rowsTruncated) {
	}

	/** 解析一行；格式不符回 null。host 欄位不存在、為空或為 "-" 時 host 為 null，有沒有欄位看 hostLogged */
	public static Line parse(String text) {
		if (text == null) {
			return null;
		}
		Matcher m = MAIN.matcher(text);
		if (!m.matches()) {
			return null;
		}
		Instant time;
		try {
			time = OffsetDateTime.parse(m.group(2), TIME).toInstant();
		} catch (RuntimeException e) {
			return null;
		}
		int status;
		try {
			status = Integer.parseInt(m.group(4));
		} catch (NumberFormatException e) {
			return null;
		}
		String host = m.group(6);
		boolean hostLogged = host != null;
		if (host != null && (host.isEmpty() || "-".equals(host))) {
			host = null;
		}
		return new Line(m.group(1), time, status, m.group(3), m.group(5), host, hostLogged);
	}

	/**
	 * @param hosts 只算這些站台（小寫比對）；null 或空表示不篩
	 * @param since 只算這個時間之後；null 表示不篩
	 */
	public static Result read(Path file, long maxBytes, Set<String> hosts, Instant since) {
		Predicate<String> filter = hosts == null || hosts.isEmpty() ? null : h -> hosts.contains(h.toLowerCase(Locale.ROOT));
		return readMatching(file, maxBytes, filter, since);
	}

	/**
	 * @param maxBytes   最多讀檔案尾端幾個位元組；0 或負數用 DEFAULT_MAX_BYTES，超過 MAX_READ_BYTES 以 MAX_READ_BYTES 為準
	 * @param hostFilter 只算 host 符合的行（傳入原始 host，不為 null）；null 表示不篩，非 null 時沒有 host 的行一律不算
	 * @param since      只算這個時間之後；null 表示不篩
	 */
	public static Result readMatching(Path file, long maxBytes, Predicate<String> hostFilter, Instant since) {
		return readMatching(file, maxBytes, hostFilter, false, since);
	}

	/**
	 * 同 {@link #readMatching(Path, long, Predicate, Instant)}，另可決定篩站台時沒有 Host 的行算不算。
	 *
	 * @param includeNoHost hostFilter 非 null 時，有站台欄位但值為空或 "-" 的行要不要計入（不傳進篩選器）；
	 *                      沒有站台欄位的行不計入。hostFilter 為 null 時沒有作用，全部計入
	 */
	public static Result readMatching(Path file, long maxBytes, Predicate<String> hostFilter, boolean includeNoHost, Instant since) {
		List<String> lines = new ArrayList<>();
		boolean truncated = false;
		boolean readable = false;
		long limit = maxBytes <= 0 ? DEFAULT_MAX_BYTES : Math.min(maxBytes, MAX_READ_BYTES);
		if (file != null && Files.isRegularFile(file)) {
			try (RandomAccessFile raf = new RandomAccessFile(file.toFile(), "r")) {
				long len = raf.length();
				long start = Math.max(0, len - limit);
				truncated = start > 0;
				byte[] buf = new byte[(int) (len - start)];
				raf.seek(start);
				raf.readFully(buf);
				String[] split = new String(buf, StandardCharsets.UTF_8).split("\r?\n");
				for (int i = truncated ? 1 : 0; i < split.length; i++) {
					lines.add(split[i]);
				}
				readable = true;
			} catch (IOException e) {
				logger.warn("access log {} cannot be read: {}", file, e.getMessage());
				lines.clear();
				truncated = false;
			}
		}
		boolean hostSupported = false;
		Instant from = null;
		Instant to = null;
		Map<String, Agg> agg = new LinkedHashMap<>();
		for (String text : lines) {
			Line l = parse(text);
			if (l == null) {
				continue;
			}
			if (l.hostLogged()) {
				hostSupported = true;
			}
			from = from == null || l.time().isBefore(from) ? l.time() : from;
			to = to == null || l.time().isAfter(to) ? l.time() : to;
			if (!BLOCKED.contains(l.status()) || (since != null && l.time().isBefore(since))) {
				continue;
			}
			if (hostFilter != null) {
				boolean matches = l.host() == null ? includeNoHost && l.hostLogged() : hostFilter.test(l.host());
				if (!matches) {
					continue;
				}
			}
			String key = l.ip() + "\u0000" + (l.host() == null ? "" : l.host().toLowerCase(Locale.ROOT));
			agg.computeIfAbsent(key, k -> new Agg(l.ip(), l.host())).add(l);
		}
		List<Row> rows = new ArrayList<>();
		for (Agg a : agg.values()) {
			rows.add(new Row(a.ip, a.host, a.count, a.last, Collections.unmodifiableMap(a.statuses)));
		}
		rows.sort(Comparator.comparingInt(Row::count).reversed().thenComparing(Row::lastTime, Comparator.reverseOrder()));
		boolean rowsTruncated = rows.size() > MAX_ROWS;
		if (rowsTruncated) {
			rows = new ArrayList<>(rows.subList(0, MAX_ROWS));
		}
		return new Result(rows, hostSupported, from, to, truncated, readable, rowsTruncated);
	}

	private static final class Agg {
		final String ip;
		final String host;
		int count;
		Instant last;
		final Map<Integer, Integer> statuses = new TreeMap<>();

		Agg(String ip, String host) {
			this.ip = ip;
			this.host = host;
		}

		void add(Line l) {
			count++;
			last = last == null || l.time().isAfter(last) ? l.time() : last;
			statuses.merge(l.status(), 1, Integer::sum);
		}
	}
}
