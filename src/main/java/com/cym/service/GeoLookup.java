package com.cym.service;

import java.io.File;
import java.io.IOException;
import java.net.InetAddress;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.LongSupplier;

import org.noear.solon.annotation.Component;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.utils.IpMatch;
import com.maxmind.db.Reader;

/**
 * 查 IP 的國家與 ASN（GeoLite2 Country／ASN mmdb，與 nginx geoip2 同一份）。
 * Reader 用 FileMode.MEMORY 把整個檔案讀進 heap（與 GeoipService.readBuildDate() 相同），讀完即關檔，
 * 不會鎖住 mmdb，GeoipService 下載後可以直接換檔；Country＋ASN 兩檔約 20 MB 常駐 heap。
 * Reader 依檔名與修改時間快取。讀取失敗後等 60 秒再試，修改時間或大小變更則立即重讀。
 * 換掉的舊 Reader 不主動關閉：FileMode.MEMORY 沒有佔用檔案，正在用它的查詢結束後由 GC 回收。
 * 國家查詢分三種結果：資料庫不可用、沒有國家記錄、國家代碼（見 {@link Country}）。
 */
@Component
public class GeoLookup {
	private static final Logger logger = LoggerFactory.getLogger(GeoLookup.class);

	public record Asn(long number, String org) {
	}

	static final long UNREADABLE_RETRY_MS = 60_000;

	@FunctionalInterface
	interface ReaderOpener {
		Reader open(File file) throws IOException;
	}

	LongSupplier clock = System::currentTimeMillis;
	ReaderOpener opener = f -> new Reader(f, Reader.FileMode.MEMORY);

	static final class DatabaseUnavailable extends RuntimeException {
		private static final long serialVersionUID = 1L;
	}

	private sealed interface Cached permits Loaded, Failed {
	}

	private record Loaded(long mtime, Reader reader) implements Cached {
	}

	private record Failed(long mtime, long size, long failedAt) implements Cached {
	}

	String dir = GeoipService.GEOIP_DIR;
	private final Map<String, Cached> readers = new ConcurrentHashMap<>();

	/**
	 * 國家查詢結果。available 為 false 表示資料庫不存在或讀不了；
	 * available 為 true 而 code 為 null 表示資料庫有、但這個 IP 沒有國家記錄（nginx 的國家代碼變數為空字串）。
	 */
	public record Country(boolean available, String code) {
		public static Country unavailable() {
			return new Country(false, null);
		}

		public static Country none() {
			return new Country(true, null);
		}

		public static Country of(String code) {
			return new Country(true, code);
		}
	}

	/** 資料庫是否可用，以及查到的資料（可用但沒有記錄時 data 為 null） */
	private record Found(boolean available, Map<?, ?> data) {
	}

	private static final Found UNAVAILABLE = new Found(false, null);

	public Country country(String ip) {
		Found found = lookup("GeoLite2-Country.mmdb", ip);
		if (!found.available()) {
			return Country.unavailable();
		}
		Map<?, ?> rec = found.data();
		if (rec == null || !(rec.get("country") instanceof Map<?, ?> c) || c.get("iso_code") == null) {
			return Country.none();
		}
		return Country.of(String.valueOf(c.get("iso_code")));
	}

	public Optional<Asn> asn(String ip) {
		Map<?, ?> rec = lookup("GeoLite2-ASN.mmdb", ip).data();
		if (rec == null || !(rec.get("autonomous_system_number") instanceof Number n)) {
			return Optional.empty();
		}
		Object org = rec.get("autonomous_system_organization");
		return Optional.of(new Asn(n.longValue(), org == null ? "" : String.valueOf(org)));
	}

	private Found lookup(String file, String ip) {
		if (!IpMatch.isSingleIp(ip)) {
			return UNAVAILABLE;
		}
		File f = new File(dir, file);
		if (!f.isFile()) {
			return UNAVAILABLE;
		}
		try {
			return new Found(true, readerFor(file, f).get(InetAddress.getByName(ip.trim()), Map.class));
		} catch (DatabaseUnavailable e) {
			return UNAVAILABLE;
		} catch (Exception e) {
			logger.warn("geo lookup failed for {} in {}: {}", ip, file, e.getMessage());
			return UNAVAILABLE;
		}
	}

	/** 每個檔名只留最新結果。壞檔的時間與大小都沒變時，間隔滿 60 秒才重試。 */
	private Reader readerFor(String file, File f) {
		Cached cached = readers.compute(file, (key, old) -> {
			long mtime = f.lastModified();
			if (old instanceof Loaded loaded && loaded.mtime == mtime) {
				return old;
			}
			long size = f.length();
			if (old instanceof Failed failed && failed.mtime == mtime && failed.size == size
					&& clock.getAsLong() - failed.failedAt < UNREADABLE_RETRY_MS) {
				return old;
			}
			try {
				return new Loaded(mtime, opener.open(f));
			} catch (Exception e) {
				logger.warn("geo database {} cannot be loaded: {}", file, e.getMessage());
				return new Failed(mtime, size, clock.getAsLong());
			}
		});
		if (cached instanceof Loaded loaded) {
			return loaded.reader;
		}
		throw new DatabaseUnavailable();
	}

	/** 關閉並清掉所有快取的 Reader */
	public void close() {
		readers.values().forEach(GeoLookup::closeQuietly);
		readers.clear();
	}

	private static void closeQuietly(Cached c) {
		if (c instanceof Loaded loaded) {
			try {
				loaded.reader.close();
			} catch (Exception ignored) {
				// 舊 reader 關閉失敗不影響查詢
			}
		}
	}
}
