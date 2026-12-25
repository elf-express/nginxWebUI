package com.cym.utils;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * E-634：nginx 周邊設定檔（fastcgi.conf、mime.types 等 8 個，來自 classpath 的 conf.zip）只在不存在時建立，
 * 不覆寫使用者自己改過的內容。符號連結不論指到哪都算存在，不沿著連結寫到別處。
 */
public final class ConfSupportFiles {
	private ConfSupportFiles() {
	}

	/** 補齊 targetDir 缺少的周邊檔，回傳這次寫出的檔名（照壓縮檔內的順序）。 */
	public static List<String> writeMissing(File targetDir) {
		return writeMissing(targetDir, () -> ConfSupportFiles.class.getClassLoader().getResourceAsStream("conf.zip"));
	}

	/** 開啟壓縮檔串流的來源；回傳 null 代表找不到。測試用來注入會中途失敗的串流。 */
	@FunctionalInterface
	interface ZipSource {
		InputStream open() throws IOException;
	}

	static List<String> writeMissing(File targetDir, ZipSource source) {
		List<String> written = new ArrayList<>();
		try {
			Path dir = targetDir.toPath().toAbsolutePath();
			// 較舊的 Java 17 對「指向既有目錄的符號連結」呼叫 createDirectories 會丟 FileAlreadyExistsException，先判斷（會跟隨連結）
			if (!Files.isDirectory(dir)) {
				Files.createDirectories(dir);
			}
			try (InputStream in = source.open()) {
				if (in == null) {
					throw new IOException("conf.zip not found on classpath");
				}
				ZipInputStream zip = new ZipInputStream(in);
				ZipEntry entry;
				while ((entry = zip.getNextEntry()) != null) {
					String name = entry.getName();
					if (entry.isDirectory() || name.contains("/") || name.contains("\\")) {
						continue;
					}
					Path target = dir.resolve(name);
					// 項目名稱帶 ".." 時會跑到目標目錄之外，略過（zip slip）；只拿正規化路徑比對，寫入仍用原路徑
					if (!target.normalize().startsWith(dir.normalize())) {
						continue;
					}
					if (Files.exists(target, LinkOption.NOFOLLOW_LINKS)) {
						continue;
					}
					try {
						Files.copy(zip, target);
						written.add(name);
					} catch (FileAlreadyExistsException e) {
						// 同時被別處建立，當成已存在（不是我們建的，不可刪）
					} catch (IOException | RuntimeException e) {
						// 寫到一半失敗（例如磁碟滿）：刪掉這次建立的殘檔，否則下次因為「已存在」永遠不再補寫
						try {
							Files.deleteIfExists(target);
						} catch (IOException deleteFailure) {
							e.addSuppressed(deleteFailure);
						}
						throw e;
					}
				}
			}
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
		return written;
	}
}
