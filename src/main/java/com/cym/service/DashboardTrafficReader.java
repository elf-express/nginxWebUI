package com.cym.service;

import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * 首頁儀表板用：讀 access.log 尾端最多 maxBytes（不超過 MAX_BYTES），回時間落在 [from, to) 的行。
 * 只讀開檔當下的長度以內（之後追加的留給下次）；截斷時丟掉第一段半行，沒寫完的最後一行不算。
 * 缺檔與讀取錯誤以 error 回報，不當成空的成功結果。
 */
public final class DashboardTrafficReader {
	public static final int MAX_BYTES = 8 * 1024 * 1024;
	public static final String ERROR_MISSING = "missing";
	public static final String ERROR_READ = "read_error";

	private DashboardTrafficReader() {
	}

	/**
	 * @param lines        時間在 [from, to) 的行
	 * @param truncated    檔案比 maxBytes 大，只讀了尾端
	 * @param invalidLines 讀到但格式不符的行數
	 * @param error        null、{@link #ERROR_MISSING} 或 {@link #ERROR_READ}
	 */
	public record Scan(List<BlockedRequestLogReader.Line> lines, boolean truncated, int invalidLines, String error) {
	}

	public static Scan read(Path path, Instant from, Instant to, int maxBytes) {
		return read(path, from, to, maxBytes, null);
	}

	/** afterOpen 在取得檔案長度之後、讀取之前執行（測試用來模擬讀取中追加） */
	static Scan read(Path path, Instant from, Instant to, int maxBytes, Runnable afterOpen) {
		Objects.requireNonNull(from, "from");
		Objects.requireNonNull(to, "to");
		// 讀取量夾在 [0, MAX_BYTES]
		int limit = Math.min(Math.max(0, maxBytes), MAX_BYTES);
		if (path == null || !Files.isRegularFile(path)) {
			return new Scan(List.of(), false, 0, ERROR_MISSING);
		}
		byte[] buf;
		boolean truncated;
		try (RandomAccessFile raf = new RandomAccessFile(path.toFile(), "r")) {
			long len = raf.length();
			if (afterOpen != null) {
				afterOpen.run();
			}
			long start = Math.max(0, len - limit);
			truncated = start > 0;
			buf = new byte[(int) (len - start)];
			raf.seek(start);
			// 檔案在讀取中被縮短時 readFully 丟 EOFException，回報為讀取錯誤
			raf.readFully(buf);
		} catch (IOException | RuntimeException e) {
			return new Scan(List.of(), false, 0, ERROR_READ);
		}
		int begin = 0;
		if (truncated) {
			begin = indexOf(buf, 0) + 1;
			if (begin == 0) {
				return new Scan(List.of(), true, 0, null);
			}
		}
		List<BlockedRequestLogReader.Line> lines = new ArrayList<>();
		int invalid = 0;
		while (begin < buf.length) {
			int end = indexOf(buf, begin);
			if (end < 0) {
				break;
			}
			int stop = end > begin && buf[end - 1] == '\r' ? end - 1 : end;
			if (stop > begin) {
				BlockedRequestLogReader.Line line = BlockedRequestLogReader.parse(new String(buf, begin, stop - begin, StandardCharsets.UTF_8));
				if (line == null) {
					invalid++;
				} else if (!line.time().isBefore(from) && line.time().isBefore(to)) {
					lines.add(line);
				}
			}
			begin = end + 1;
		}
		return new Scan(lines, truncated, invalid, null);
	}

	private static int indexOf(byte[] buf, int from) {
		for (int i = from; i < buf.length; i++) {
			if (buf[i] == '\n') {
				return i;
			}
		}
		return -1;
	}
}
