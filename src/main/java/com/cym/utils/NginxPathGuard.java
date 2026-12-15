package com.cym.utils;

import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.Optional;
import java.util.function.Predicate;

import cn.hutool.core.io.FileUtil;

public final class NginxPathGuard {
	private static final String FORBIDDEN = "$`(){}[]*?!~<>|&;'\"#%^";

	public enum Kind { EXE, CONF, DIR }

	private NginxPathGuard() {}

	public static Optional<String> check(Kind kind, String raw) {
		return check(kind, raw, NginxPathGuard::existsFileOrDir);
	}

	static Optional<String> check(Kind kind, String raw, Predicate<String> exists) {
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
		boolean valid = kind == Kind.EXE
				? isSafeCmd(value) || (exists.test(value) && isSafeEnd(value))
				: exists.test(value);
		return valid ? Optional.of(value) : Optional.empty();
	}

	public static boolean isSafeCmd(String value) {
		return value.equals("nginx") || value.equals("openresty") || value.equals("nginx.exe") || value.equals("openrestys.exe");
	}

	public static boolean isSafeEnd(String value) {
		return value.endsWith("nginx") || value.endsWith("openresty") || value.endsWith("nginx.exe") || value.endsWith("openrestys.exe");
	}

	static boolean existsFileOrDir(String value) {
		return FileUtil.isDirectory(value) || FileUtil.isFile(value);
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
