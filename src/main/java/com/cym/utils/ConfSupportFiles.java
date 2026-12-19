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
		List<String> written = new ArrayList<>();
		try {
			// 較舊的 Java 17 對「指向既有目錄的符號連結」呼叫 createDirectories 會丟 FileAlreadyExistsException，先判斷（會跟隨連結）
			if (!Files.isDirectory(targetDir.toPath())) {
				Files.createDirectories(targetDir.toPath());
			}
			try (InputStream in = ConfSupportFiles.class.getClassLoader().getResourceAsStream("conf.zip")) {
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
					Path target = targetDir.toPath().resolve(name);
					if (Files.exists(target, LinkOption.NOFOLLOW_LINKS)) {
						continue;
					}
					try {
						Files.copy(zip, target);
						written.add(name);
					} catch (FileAlreadyExistsException e) {
						// 同時被別處建立，當成已存在
					}
				}
			}
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		}
		return written;
	}
}
