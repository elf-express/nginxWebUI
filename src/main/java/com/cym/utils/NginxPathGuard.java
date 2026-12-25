package com.cym.utils;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.function.Function;
import java.util.function.Predicate;

import cn.hutool.core.io.FileUtil;

public final class NginxPathGuard {
	private static final String FORBIDDEN = "$`(){}[]*?!~<>|&;'\"#%^";

	public enum Kind { EXE, CONF, DIR }

	/** 設定檔不可位於其內的校驗暫存目錄；null＝沒有限制。只存路徑，每次檢查才取真實路徑。 */
	private static volatile Path checkTempDir;
	/** 執行檔不可位於其內的目錄；預設只有系統暫存目錄。 */
	private static volatile List<Path> exeForbiddenDirs = defaultForbiddenDirs();

	private NginxPathGuard() {}

	private static List<Path> defaultForbiddenDirs() {
		return List.of(Path.of(System.getProperty("java.io.tmpdir")));
	}

	/** 啟動時設定一次；測試各自指定，結束時要呼叫 {@link #resetDefaults()}。 */
	public static void configure(Path checkTempDir, List<Path> exeForbiddenDirs) {
		NginxPathGuard.checkTempDir = checkTempDir;
		NginxPathGuard.exeForbiddenDirs = List.copyOf(exeForbiddenDirs);
	}

	public static void resetDefaults() {
		checkTempDir = null;
		exeForbiddenDirs = defaultForbiddenDirs();
	}

	private static Path realPathOrNull(String p) {
		try {
			return Path.of(p).toRealPath();
		} catch (IOException | InvalidPathException | SecurityException e) {
			return null;
		}
	}

	public static Optional<String> check(Kind kind, String raw) {
		return check(kind, raw, kind == Kind.DIR ? FileUtil::isDirectory : FileUtil::isFile);
	}

	static Optional<String> check(Kind kind, String raw, Predicate<String> matchesType) {
		return check(kind, raw, matchesType, p -> {
			try {
				return Files.isExecutable(Path.of(p));
			} catch (InvalidPathException | SecurityException e) {
				return false;
			}
		}, NginxPathGuard::realPathOrNull);
	}

	static Optional<String> check(Kind kind, String raw, Predicate<String> matchesType, Predicate<String> executable,
			Function<String, Path> realPath) {
		if (raw == null) {
			return Optional.empty();
		}
		String value = raw.replace('\\', '/');
		if (value.isEmpty()) {
			return kind == Kind.DIR ? Optional.of("") : Optional.empty();
		}
		if (value.chars().anyMatch(c -> FORBIDDEN.indexOf(c) >= 0 || Character.isWhitespace(c) || Character.isISOControl(c))) {
			return Optional.empty();
		}
		boolean valid;
		if (kind == Kind.EXE) {
			valid = isSafeCmd(value) || (matchesType.test(value) && isSafeEnd(value) && executable.test(value)
					&& outsideForbiddenDirs(value, realPath));
		} else if (kind == Kind.CONF) {
			valid = matchesType.test(value) && hasConfSuffix(value) && outsideCheckTempDir(value, realPath);
		} else {
			valid = matchesType.test(value);
		}
		return valid ? Optional.of(value) : Optional.empty();
	}

	private static boolean hasConfSuffix(String value) {
		String last = value.substring(value.lastIndexOf('/') + 1);
		return last.length() > 5 && last.toLowerCase(java.util.Locale.ROOT).endsWith(".conf");
	}

	private static boolean outsideForbiddenDirs(String value, Function<String, Path> realPath) {
		Path real = realPath.apply(value);
		if (real == null) {
			return false;
		}
		for (Path d : exeForbiddenDirs) {
			Path realDir = realPath.apply(d.toString());
			if (realDir != null && real.startsWith(realDir)) {
				return false;
			}
		}
		return true;
	}

	private static boolean outsideCheckTempDir(String value, Function<String, Path> realPath) {
		Path dir = checkTempDir;
		if (dir == null) {
			return true;
		}
		Path realDir = realPath.apply(dir.toString());
		if (realDir == null) {
			return true;
		}
		Path real = realPath.apply(value);
		return real != null && !real.startsWith(realDir);
	}

	public static boolean isSafeCmd(String value) {
		return value.equals("nginx") || value.equals("openresty") || value.equals("nginx.exe") || value.equals("openrestys.exe");
	}

	public static boolean isSafeEnd(String value) {
		return isSafeCmd(value.substring(value.lastIndexOf('/') + 1));
	}

	public static boolean isConfdChild(String parentDir, String subName) {
		if (parentDir == null || subName == null || subName.isEmpty() || subName.contains("/") || subName.contains("\\")) {
			return false;
		}
		try {
			Path confd = Path.of(parentDir, "conf.d").normalize();
			return confd.equals(confd.resolve(subName.replace(' ', '_')).normalize().getParent());
		} catch (InvalidPathException e) {
			return false;
		}
	}
}
