package com.cym.service;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.PatternSyntaxException;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.LogEntry;
import com.cym.utils.NginxPathGuard;
import com.cym.utils.NginxPathGuard.Kind;
import com.github.odiszapc.nginxparser.NgxBlock;
import com.github.odiszapc.nginxparser.NgxConfig;
import com.github.odiszapc.nginxparser.NgxEntry;
import com.github.odiszapc.nginxparser.NgxParam;

import cn.hutool.core.util.StrUtil;
import cn.hutool.crypto.digest.DigestUtil;

/** 從 nginxPath 指向的設定檔與它 include 的檔找出 access_log、error_log 的檔案路徑；只讀檔，不寫資料庫。 */
@Component
public class LogDiscoveryService {
	private static final int MAX_FILES = 200;
	private static final String LUA_BLOCK_SUFFIX = "_by_lua_block";

	Logger logger = LoggerFactory.getLogger(this.getClass());

	@Inject
	SettingService settingService;

	/** 自動日誌：先全部 access、再全部 error，各依設定檔出現順序；正規化後相同的路徑只留第一筆。 */
	public List<LogEntry> discover() {
		String confPath = NginxPathGuard.check(Kind.CONF, settingService.get("nginxPath")).orElse(null);
		if (confPath == null) {
			return List.of();
		}
		String nginxDir = NginxPathGuard.check(Kind.DIR, settingService.get("nginxDir")).orElse("");

		Path main = Path.of(confPath).toAbsolutePath();
		Scan scan = new Scan(main.getParent());
		scan.readFile(main);

		Map<String, LogEntry> entries = new LinkedHashMap<>();
		addEntries(entries, scan.accessLogs, "access", nginxDir);
		addEntries(entries, scan.errorLogs, "error", nginxDir);
		return List.copyOf(entries.values());
	}

	public static String normalize(String path) {
		return Path.of(path).normalize().toString();
	}

	private void addEntries(Map<String, LogEntry> entries, List<String> values, String role, String nginxDir) {
		for (String value : values) {
			String path = toFilePath(value, nginxDir);
			if (path != null) {
				entries.putIfAbsent(path, new LogEntry("auto-" + DigestUtil.sha256Hex(path).substring(0, 16), path, "auto", role));
			}
		}
	}

	/** 正規化後的絕對路徑；不是檔案、含變數，或相對路徑而 nginxDir 沒設時回 null */
	private String toFilePath(String value, String nginxDir) {
		if (value.isEmpty() || value.equals("off") || value.equals("stderr") || value.startsWith("syslog:") || value.startsWith("memory:")
				|| value.contains("$")) {
			return null;
		}
		try {
			if (Path.of(value).isAbsolute()) {
				return normalize(value);
			}
			return nginxDir.isEmpty() ? null : normalize(nginxDir + "/" + value);
		} catch (InvalidPathException e) {
			logger.debug("skip log path {}: {}", value, e.getMessage());
			return null;
		}
	}

	/** 一次走訪的狀態；include 的內容在 include 出現的位置展開 */
	private final class Scan {
		/** 相對的 include 一律以主檔所在目錄為基準，巢狀的也是 */
		private final Path baseDir;
		private final Set<Path> visited = new HashSet<>();
		final List<String> accessLogs = new ArrayList<>();
		final List<String> errorLogs = new ArrayList<>();

		Scan(Path baseDir) {
			this.baseDir = baseDir;
		}

		void readFile(Path file) {
			NgxConfig config;
			try {
				if (visited.size() >= MAX_FILES || !Files.isRegularFile(file) || !visited.add(file.toRealPath())) {
					return;
				}
				String content = removeCommentsAndLua(new String(Files.readAllBytes(file), StandardCharsets.UTF_8));
				if (content.isBlank()) {
					// 整份都是註解的檔；空內容會讓解析器在 stderr 印錯誤
					return;
				}
				// 語法有錯時解析器多半不丟例外，只回它認得的部分
				config = NgxConfig.read(new ByteArrayInputStream(content.getBytes(StandardCharsets.UTF_8)));
			} catch (IOException | RuntimeException e) {
				logger.debug("skip nginx conf {}: {}", file, e.getMessage());
				return;
			}
			walk(config);
		}

		private void walk(NgxBlock block) {
			for (NgxEntry entry : block.getEntries()) {
				if (entry instanceof NgxBlock child) {
					walk(child);
				} else if (entry instanceof NgxParam param && !param.getValues().isEmpty()) {
					String value = unquote(param.getValues().get(0));
					switch (param.getName()) {
						case "access_log" -> accessLogs.add(value);
						case "error_log" -> errorLogs.add(value);
						case "include" -> expandInclude(value).forEach(this::readFile);
						default -> { }
					}
				}
			}
		}

		/** 逐段展開 *，同一層依檔名排序（同 nginx） */
		private List<Path> expandInclude(String pattern) {
			try {
				// 沒有 * 的開頭（含根目錄）直接接上；resolve 遇到絕對路徑會取代 baseDir
				int star = pattern.indexOf('*');
				int split = star < 0 ? pattern.length() : pattern.lastIndexOf('/', star) + 1;
				List<Path> found = List.of(baseDir.resolve(pattern.substring(0, split)));
				for (String segment : StrUtil.splitTrim(pattern.substring(split), '/')) {
					List<Path> next = new ArrayList<>();
					for (Path dir : found) {
						if (segment.contains("*")) {
							next.addAll(list(dir, segment));
						} else {
							next.add(dir.resolve(segment));
						}
					}
					found = next;
				}
				return found;
			} catch (InvalidPathException | PatternSyntaxException e) {
				logger.debug("skip include {}: {}", pattern, e.getMessage());
				return List.of();
			}
		}

		private List<Path> list(Path dir, String glob) {
			List<Path> children = new ArrayList<>();
			try (DirectoryStream<Path> stream = Files.newDirectoryStream(dir, glob)) {
				stream.forEach(children::add);
			} catch (IOException | DirectoryIteratorException e) {
				logger.debug("skip include directory {}: {}", dir, e.getMessage());
			}
			Collections.sort(children);
			return children;
		}
	}

	private static String unquote(String value) {
		return StrUtil.unWrap(StrUtil.unWrap(value, '"'), '\'');
	}

	/**
	 * 解析器不認得 Lua，先拿掉註解與整個 *_by_lua_block 指令。
	 * 依 nginx 的規則切詞，引號或註解裡的大括號與指令名稱不算；Lua 區塊沒有結尾時保留原文，交給解析器處理。
	 */
	private static String removeCommentsAndLua(String conf) {
		StringBuilder out = new StringBuilder(conf.length());
		boolean atDirective = true;
		int i = 0;
		while (i < conf.length()) {
			char c = conf.charAt(i);
			if (c == '#') {
				i = lineEnd(conf, i);
			} else if (Character.isWhitespace(c)) {
				out.append(c);
				i++;
			} else if (c == ';' || c == '{' || c == '}') {
				out.append(c);
				atDirective = true;
				i++;
			} else {
				int end = wordEnd(conf, i);
				if (atDirective && conf.substring(i, end).endsWith(LUA_BLOCK_SUFFIX)) {
					int blockEnd = luaBlockEnd(conf, end);
					if (blockEnd < 0) {
						return out.append(conf, i, conf.length()).toString();
					}
					i = blockEnd;
				} else {
					out.append(conf, i, end);
					atDirective = false;
					i = end;
				}
			}
		}
		return out.toString();
	}

	/** nginx 的一個詞：引號字串，或到空白、分號、左大括號為止（${var} 的大括號屬於詞） */
	private static int wordEnd(String s, int start) {
		if (s.charAt(start) == '"' || s.charAt(start) == '\'') {
			return quotedEnd(s, start);
		}
		int i = start;
		while (i < s.length()) {
			char c = s.charAt(i);
			if (c == '\\' || s.startsWith("${", i)) {
				i += 2;
			} else if (Character.isWhitespace(c) || c == ';' || c == '{') {
				return i;
			} else {
				i++;
			}
		}
		return s.length();
	}

	/** 從 from 之後的第一個 { 起依大括號配對，回結尾 } 的下一個位置；沒有配對回 -1。Lua 字串與註解裡的大括號不算。 */
	private static int luaBlockEnd(String s, int from) {
		int i = s.indexOf('{', from);
		if (i < 0) {
			return -1;
		}
		int depth = 0;
		while (i < s.length()) {
			char c = s.charAt(i);
			boolean comment = s.startsWith("--", i);
			int longEnd = longBracketEnd(s, comment ? i + 2 : i);
			if (longEnd > 0) {
				i = longEnd;
			} else if (comment) {
				i = lineEnd(s, i);
			} else if (c == '"' || c == '\'') {
				i = quotedEnd(s, i);
			} else {
				if (c == '{') {
					depth++;
				} else if (c == '}' && --depth == 0) {
					return i + 1;
				}
				i++;
			}
		}
		return -1;
	}

	/** Lua 長括號 [[ ]]、[=[ ]=] 的結尾；start 不是長括號或沒有結尾時回 -1 */
	private static int longBracketEnd(String s, int start) {
		if (!s.startsWith("[", start)) {
			return -1;
		}
		int i = start + 1;
		while (s.startsWith("=", i)) {
			i++;
		}
		if (!s.startsWith("[", i)) {
			return -1;
		}
		String close = "]" + "=".repeat(i - start - 1) + "]";
		int end = s.indexOf(close, i + 1);
		return end < 0 ? -1 : end + close.length();
	}

	/** 引號字串結尾的下一個位置；反斜線跳過下一個字元 */
	private static int quotedEnd(String s, int start) {
		char quote = s.charAt(start);
		for (int i = start + 1; i < s.length(); i++) {
			if (s.charAt(i) == '\\') {
				i++;
			} else if (s.charAt(i) == quote) {
				return i + 1;
			}
		}
		return s.length();
	}

	private static int lineEnd(String s, int start) {
		int end = s.indexOf('\n', start);
		return end < 0 ? s.length() : end;
	}
}
