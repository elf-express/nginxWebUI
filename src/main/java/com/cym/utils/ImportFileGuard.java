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

	/** Normalized absolute target when it lies inside one of the fixed dirs, otherwise null. */
	public static Path insideTarget(String home, String path, List<String> dirs) {
		if (StrUtil.isEmpty(path) || home == null || dirs == null) {
			return null;
		}
		if (FORBIDDEN.matcher(path).find()) {
			return null;
		}
		try {
			Path target = Paths.get(path.replace('\\', '/'));
			if (!target.isAbsolute()) {
				return null;
			}
			target = target.normalize();
			for (String dir : dirs) {
				Path fixed = Paths.get(home + dir).toAbsolutePath().normalize();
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

	public static boolean passwordTargetIsSymlink(String home, String name) {
		try {
			return Files.isSymbolicLink(Paths.get(home + PASSWORD_DIR + name));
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
				if (!validPasswordName(password.getName())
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
