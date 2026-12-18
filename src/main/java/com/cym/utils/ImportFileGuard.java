package com.cym.utils;

import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.List;
import java.util.regex.Pattern;

import com.cym.ext.AsycPack;
import com.cym.model.Password;
import com.cym.model.Server;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.StrUtil;

/**
 * Path rules for files written by imported packs: only fixed directories under home may be written.
 * Stateless; the symlink check walks each level below the fixed directory (the fixed directory and its parents are not checked).
 */
public final class ImportFileGuard {
	public static final List<String> CERT_DIRS = List.of("cert/", ".acme.sh/", "importCert/");
	public static final String PASSWORD_DIR = "password/";
	public static final String IMPORT_CERT_DIR = "importCert/";

	/** Control chars, Java \s, the chars ToolUtils.handlePath deletes, and { } $. */
	private static final Pattern FORBIDDEN = Pattern.compile("[\\x00-\\x1F\\x7F\\s?<>|\"#&;'`{}$]");
	private static final Pattern SERVER_ID = Pattern.compile("^[0-9A-Za-z_-]{1,64}$");

	private ImportFileGuard() {
	}

	/**
	 * Absolute normalized path of a path string, resolved the way the rest of the program reads and writes it (hutool).
	 * Absolute paths are used as they are; a relative path is resolved by hutool (working directory, or the class path root when it is a directory).
	 * Callers rule out null and empty strings first; an InvalidPathException is not caught here.
	 */
	public static Path resolve(String path) {
		String unified = path.replace('\\', '/');
		Path plain = Paths.get(unified);
		if (plain.isAbsolute()) {
			return plain.normalize();
		}
		return Paths.get(FileUtil.getAbsolutePath(unified)).toAbsolutePath().normalize();
	}

	/**
	 * Normalized absolute target when it lies inside one of the fixed dirs, otherwise null.
	 * For certificate paths: they end up in nginx.conf, so special characters count as outside.
	 */
	public static Path insideTarget(String home, String path, List<String> dirs) {
		if (StrUtil.isEmpty(path) || FORBIDDEN.matcher(path).find()) {
			return null;
		}
		return insideTargetAnyChars(home, path, dirs);
	}

	/** Same as insideTarget without the character rule: password names may contain { } $, and those files must stay deletable. */
	public static Path insideTargetAnyChars(String home, String path, List<String> dirs) {
		if (StrUtil.isEmpty(path) || home == null || dirs == null) {
			return null;
		}
		try {
			Path target = resolve(path);
			for (String dir : dirs) {
				Path fixed = resolve(home + dir);
				if (!target.startsWith(fixed) || target.equals(fixed)) {
					continue;
				}
				Path current = fixed;
				for (Path part : fixed.relativize(target)) {
					current = current.resolve(part);
					if (Files.isSymbolicLink(current)) {
						return null;
					}
				}
				return target;
			}
			return null;
		} catch (InvalidPathException e) {
			return null;
		}
	}

	/** Windows replaces '*' with '_' before the path is used; other systems keep it. */
	public static String certWritePath(String path) {
		if (path != null && SystemTool.isWindows()) {
			return path.replace('*', '_');
		}
		return path;
	}

	public static boolean needsRelocation(String home, String path, String content) {
		return StrUtil.isNotEmpty(path) && StrUtil.isNotEmpty(content)
				&& insideTarget(home, certWritePath(path), CERT_DIRS) == null;
	}

	public static boolean validServerId(String id) {
		return id != null && SERVER_ID.matcher(id).matches();
	}

	public static boolean validPasswordName(String name) {
		if (StrUtil.isEmpty(name) || name.contains("..") || name.contains("/") || name.contains("\\")) {
			return false;
		}
		// Same filter as PasswordController.addOver
		return name.replaceAll("[\\s?<>|\"#&;'`]", "").equals(name);
	}

	/** Where the password file of this name is read and written; check and write must use this same path. */
	public static Path passwordTarget(String home, String name) {
		return resolve(home + PASSWORD_DIR + name);
	}

	public static boolean passwordTargetIsSymlink(String home, String name) {
		try {
			return Files.isSymbolicLink(passwordTarget(home, name));
		} catch (InvalidPathException e) {
			return false;
		}
	}

	/** First rejected item (one-based index), or null when the whole pack is acceptable. Does not change data. */
	public static UpstreamPackValidator.Rejection check(String home, AsycPack pack) {
		if (pack.getServerList() != null) {
			int i = 0;
			for (Server server : pack.getServerList()) {
				i++;
				if (server == null) {
					return new UpstreamPackValidator.Rejection("serverList", i, "id");
				}
				boolean relocate = needsRelocation(home, server.getPem(), server.getPemStr())
						|| needsRelocation(home, server.getKey(), server.getKeyStr());
				if (relocate && !validServerId(server.getId())) {
					return new UpstreamPackValidator.Rejection("serverList", i, "id");
				}
			}
		}
		if (pack.getPasswordList() != null) {
			int i = 0;
			for (Password password : pack.getPasswordList()) {
				i++;
				if (password == null || !validPasswordName(password.getName())
						|| StrUtil.isNotEmpty(password.getPathStr()) && passwordTargetIsSymlink(home, password.getName())) {
					return new UpstreamPackValidator.Rejection("passwordList", i, "name");
				}
			}
		}
		return null;
	}

	public static String message(MessageUtils m, UpstreamPackValidator.Rejection r) {
		return MessageArgs.fillArgs(m.get("exportStr.packFileInvalid"), r.list(), r.index(), r.field());
	}
}
