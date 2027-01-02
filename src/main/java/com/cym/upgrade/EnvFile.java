package com.cym.upgrade;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFileAttributes;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.regex.MatchResult;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 改部署用的 .env：只動 NGINX_WEBUI_VERSION 那一行，其他位元組、擁有者與權限都不變。 */
final class EnvFile {
	private static final String KEY = "NGINX_WEBUI_VERSION";
	// 一個位元組對一個字元，讀進來再寫回去不會變
	private static final Charset RAW = StandardCharsets.ISO_8859_1;
	// 1 是值之前（可能有 BOM、export），2 是行尾註解，3 是 CRLF 的 CR。UNIX_LINES：不然中文裡的 0x85 會被當成換行
	private static final Pattern LINE = Pattern.compile("^((?:\\A\u00EF\u00BB\u00BF)?[ \\t]*(?:export[ \\t]+)?" + KEY
			+ "[ \\t]*[=:])[^\\n]*?([ \\t]+#[^\\n\\r]*)?(\\r?)$", Pattern.MULTILINE | Pattern.UNIX_LINES);
	private static final Set<PosixFilePermission> NEW_FILE = PosixFilePermissions.fromString("rw-r--r--");

	private EnvFile() {
	}

	/** 有多個 env 檔時後面的蓋過前面的：改最後一個有寫版號的，都沒寫就改最後一個。 */
	static void setVersion(List<Path> files, String version) throws IOException {
		Path chosen = files.get(files.size() - 1);
		for (Path file : files) {
			if (Files.exists(file) && effective(Files.readString(file, RAW)) != null) {
				chosen = file;
			}
		}
		setVersion(chosen, version);
	}

	/** 沒有那一行就加在最後，沒有檔案就建一個。檔案是符號連結時改它指向的檔，連不到就丟例外。 */
	static void setVersion(Path file, String version) throws IOException {
		if (version == null || !UpgradeRequest.VERSION.matcher(version).matches()) {
			throw new IOException("unexpected version");
		}
		if (!Files.exists(file, LinkOption.NOFOLLOW_LINKS)) {
			PosixFileAttributes folder = Files.readAttributes(file.toAbsolutePath().getParent(), PosixFileAttributes.class);
			replace(file, changed("", version).getBytes(RAW), folder, NEW_FILE);
			return;
		}
		Path real = file.toRealPath();
		PosixFileAttributes attributes = Files.readAttributes(real, PosixFileAttributes.class);
		if (!attributes.isRegularFile()) {
			throw new IOException("the env file is not a regular file");
		}
		replace(real, changed(Files.readString(real, RAW), version).getBytes(RAW), attributes, attributes.permissions());
	}

	private static String changed(String text, String version) {
		MatchResult line = effective(text);
		if (line != null) {
			String comment = line.group(2) == null ? "" : line.group(2);
			return text.substring(0, line.end(1)) + version + comment + line.group(3) + text.substring(line.end());
		}
		String newline = text.contains("\r\n") ? "\r\n" : "\n";
		return text + (text.isEmpty() || text.endsWith("\n") ? "" : newline) + KEY + "=" + version + newline;
	}

	/** 同名的有好幾行時，生效的是最後一行。 */
	private static MatchResult effective(String text) {
		MatchResult last = null;
		for (Matcher matcher = LINE.matcher(text); matcher.find();) {
			last = matcher.toMatchResult();
		}
		return last;
	}

	/** 先寫同資料夾的暫存檔再改名；裡面有密碼，所以一開始就是 0600，失敗時不留下。 */
	static void replace(Path file, byte[] content, PosixFileAttributes owner, Set<PosixFilePermission> mode) throws IOException {
		Path temp = file.resolveSibling("." + file.getFileName() + "." + UUID.randomUUID() + ".tmp");
		try {
			try (FileChannel channel = FileChannel.open(temp, Set.of(StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE),
					PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")))) {
				for (ByteBuffer buffer = ByteBuffer.wrap(content); buffer.hasRemaining();) {
					channel.write(buffer);
				}
				channel.force(true);
			}
			PosixFileAttributeView view = Files.getFileAttributeView(temp, PosixFileAttributeView.class, LinkOption.NOFOLLOW_LINKS);
			view.setOwner(owner.owner());
			view.setGroup(owner.group());
			view.setPermissions(mode);
			Files.move(temp, file, StandardCopyOption.ATOMIC_MOVE);
		} catch (IOException | RuntimeException e) {
			try {
				Files.deleteIfExists(temp);
			} catch (IOException left) {
				e.addSuppressed(left);
			}
			throw e;
		}
	}
}
