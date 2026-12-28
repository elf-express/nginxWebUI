package com.cym.service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.Server;

import cn.hutool.core.util.StrUtil;

/**
 * 依 nginx 選 server 的規則，判斷一個 Host 會落到哪個 HTTP 站台。
 * <p>
 * 比對順序：完全相同的名稱 → 最長的前置萬用字元（{@code *.example.com}；{@code .example.com} 另涵蓋 {@code example.com}）
 * → 最長的後置萬用字元（{@code www.example.*}）→ 依站台順序第一個符合的正規式（{@code ~}，{@code ~*} 不分大小寫）
 * → 預設站台（{@code def == 1} 的站台，沒有就用第一個站台）。
 * 只看啟用的站台；無效的正規式與萬用字元、{@code _}、空字串、變數不參與比對。
 * 同一個 listen 端點上重複的名稱只算第一個站台（nginx 會警告 conflicting server name 並忽略後面的）。
 * 正規式含大寫字母時不分大小寫（與 nginx 相同）；host 超過 253 個字元時不做正規式比對。
 * <p>
 * access log 只有 $host，分不出 listen 端點：{@link #candidates} 合併各 listen 端點的可能站台，
 * {@link #select} 依站台順序回傳第一個。
 */
public final class HttpServerSelector {
	private static final Logger logger = LoggerFactory.getLogger(HttpServerSelector.class);

	/** coversBare：.example.com 形式，另外涵蓋 example.com 本身 */
	private record Wildcard(String part, String serverId, boolean coversBare) {
	}

	private record Regex(Pattern pattern, String serverId) {
	}

	/** DNS 名稱長度上限；更長的 host 不做正規式比對 */
	static final int MAX_HOST_LENGTH = 253;
	/** PCRE 的具名群組與具名反向參照：(?P<n>、(?<n>、(?'n'、(?P=n)、\k<n>、\k{n}、\k'n' */
	private static final Pattern GROUP_NAME = Pattern.compile("\\(\\?P?<([A-Za-z_][A-Za-z0-9_]*)>|\\(\\?'([A-Za-z_][A-Za-z0-9_]*)'"
			+ "|\\(\\?P=([A-Za-z_][A-Za-z0-9_]*)\\)|\\\\k[<{']([A-Za-z_][A-Za-z0-9_]*)[>}']");

	private final Map<String, String> exact = new HashMap<>();
	private final List<Wildcard> heads = new ArrayList<>();
	private final List<Wildcard> tails = new ArrayList<>();
	private final List<Regex> regexes = new ArrayList<>();
	private final List<String> defaultIds;
	private final Map<String, List<String>> cache = new HashMap<>();
	private final List<HttpServerSelector> listenGroups;
	private final List<String> serverOrder;

	/** @param servers HTTP 站台，順序與 ConfService 產生設定時相同（ServerService.getListByProxyType） */
	public HttpServerSelector(List<Server> servers) {
		Map<String, List<Server>> groups = new LinkedHashMap<>();
		serverOrder = new ArrayList<>();
		for (Server server : servers) {
			if (server == null || server.getEnable() == null || !server.getEnable()) {
				continue;
			}
			if (!serverOrder.contains(server.getId())) {
				serverOrder.add(server.getId());
			}
			for (String listener : listenerGroups(server)) {
				groups.computeIfAbsent(listener, k -> new ArrayList<>()).add(server);
			}
		}
		listenGroups = groups.values().stream().map(HttpServerSelector::newGroup).toList();
		defaultIds = List.of();
	}

	private static HttpServerSelector newGroup(List<Server> servers) {
		return new HttpServerSelector(servers, true);
	}

	private HttpServerSelector(List<Server> servers, boolean listenGroup) {
		listenGroups = List.of();
		serverOrder = List.of();
		String first = null;
		List<String> defs = new ArrayList<>();
		for (Server s : servers) {
			if (s == null || s.getEnable() == null || !s.getEnable()) {
				continue;
			}
			if (first == null) {
				first = s.getId();
			}
			if (s.getDef() != null && s.getDef() == 1) {
				defs.add(s.getId());
			}
			if (StrUtil.isNotBlank(s.getServerName())) {
				for (String name : s.getServerName().trim().split("\\s+")) {
					addName(unquote(name), s.getId());
				}
			}
		}
		defaultIds = !defs.isEmpty() ? List.copyOf(defs) : first != null ? List.of(first) : List.of();
	}

	private static List<String> listenerGroups(Server server) {
		String listen = StrUtil.trim(server.getListen());
		if (StrUtil.isBlank(listen)) {
			return List.of("");
		}
		int separator = listen.lastIndexOf(':');
		String address = separator < 0 ? "*" : listen.substring(0, separator).trim().toLowerCase(Locale.ROOT);
		String portSpec = separator < 0 ? listen : listen.substring(separator + 1);
		Set<String> listeners = new LinkedHashSet<>();
		for (String part : portSpec.split(",", -1)) {
			String[] range = part.trim().split("-", -1);
			try {
				int start = Integer.parseInt(range[0].trim());
				int end = range.length == 1 ? start : Integer.parseInt(range[1].trim());
				if (range.length > 2 || start < 1 || end < 1 || start > 65535 || end > 65535) {
					return List.of(listen.toLowerCase(Locale.ROOT));
				}
				int step = start <= end ? 1 : -1;
				for (int port = start;; port += step) {
					listeners.add(address + ":" + port);
					if (Integer.valueOf(1).equals(server.getIpv6())) {
						listeners.add("[::]:" + port);
					}
					if (port == end) {
						break;
					}
				}
			} catch (NumberFormatException e) {
				return List.of(listen.toLowerCase(Locale.ROOT));
			}
		}
		return List.copyOf(listeners);
	}

	private static String unquote(String name) {
		if (name.length() >= 2 && (name.startsWith("\"") && name.endsWith("\"") || name.startsWith("'") && name.endsWith("'"))) {
			return name.substring(1, name.length() - 1);
		}
		return name;
	}

	private void addName(String raw, String serverId) {
		if (raw.startsWith("~")) {
			addRegex(raw, serverId);
			return;
		}
		if (raw.isEmpty() || "_".equals(raw) || raw.indexOf('$') >= 0) {
			return;
		}
		String name = normalize(raw);
		int star = name.indexOf('*');
		if (star < 0) {
			if (name.startsWith(".")) {
				if (name.length() > 1) {
					heads.add(new Wildcard(name, serverId, true));
				}
			} else if (!name.isEmpty()) {
				exact.putIfAbsent(name, serverId);
			}
			return;
		}
		if (star != name.lastIndexOf('*')) {
			return;
		}
		if (name.startsWith("*.") && name.length() > 2) {
			heads.add(new Wildcard(name.substring(1), serverId, false));
		} else if (name.endsWith(".*") && name.length() > 2) {
			tails.add(new Wildcard(name.substring(0, name.length() - 1), serverId, false));
		}
	}

	private void addRegex(String raw, String serverId) {
		boolean insensitive = raw.startsWith("~*");
		String source = raw.substring(insensitive ? 2 : 1);
		if (source.isEmpty()) {
			return;
		}
		// nginx：式子裡有大寫字母就不分大小寫
		boolean caseless = insensitive || source.chars().anyMatch(c -> c >= 'A' && c <= 'Z');
		try {
			Pattern pattern = Pattern.compile(javaGroupNames(source), caseless ? Pattern.CASE_INSENSITIVE : 0);
			regexes.add(new Regex(pattern, serverId));
		} catch (PatternSyntaxException e) {
			logger.warn("server_name regex skipped (server {}): {}", serverId, e.getDescription());
		}
	}

	/**
	 * PCRE 具名群組寫法轉成 Java 的 (?<n> 與 \k<n>。Java 的群組名稱不收底線：以 U 當跳脫字元，
	 * U 改成 UU、底線改成 U5F，不同名稱轉完不會撞名（sub_domain 與 subU5Fdomain 分開）。
	 */
	static String javaGroupNames(String expr) {
		return GROUP_NAME.matcher(expr).replaceAll(m -> {
			String defined = m.group(1) != null ? m.group(1) : m.group(2);
			String referenced = m.group(3) != null ? m.group(3) : m.group(4);
			String name = (defined != null ? defined : referenced).replace("U", "UU").replace("_", "U5F");
			return Matcher.quoteReplacement((defined != null ? "(?<" : "\\k<") + name + ">");
		});
	}

	private static String normalize(String host) {
		String h = host.toLowerCase(Locale.ROOT);
		while (h.endsWith(".") && h.length() > 1) {
			h = h.substring(0, h.length() - 1);
		}
		return h;
	}

	/** 沒有 Host 的請求落到的站台 id：各 listen 端點的預設站台，依站台順序；沒有任何啟用站台時回空清單 */
	public List<String> defaultCandidates() {
		Set<String> possible = new LinkedHashSet<>();
		for (HttpServerSelector group : listenGroups) {
			possible.addAll(group.defaultIds);
		}
		return serverOrder.stream().filter(possible::contains).toList();
	}

	/** 這個 Host 落到的站台 id（候選有多個時為第一個）；沒有任何啟用站台或 host 為 null 時回 null */
	public String select(String host) {
		List<String> ids = candidates(host);
		return ids.isEmpty() ? null : ids.get(0);
	}

	/** 各 listen 端點上接得到這個 Host 的站台 id（每個端點一個），依站台順序；沒有任何啟用站台或 host 為 null 時回空清單 */
	public List<String> candidates(String host) {
		if (host == null || listenGroups.isEmpty() && defaultIds.isEmpty()) {
			return List.of();
		}
		return cache.computeIfAbsent(normalize(host.trim()), this::resolve);
	}

	private List<String> resolve(String host) {
		if (!listenGroups.isEmpty()) {
			Set<String> possible = new LinkedHashSet<>();
			for (HttpServerSelector group : listenGroups) {
				possible.addAll(group.candidates(host));
			}
			return serverOrder.stream().filter(possible::contains).toList();
		}
		String id = exact.get(host);
		if (id != null) {
			return List.of(id);
		}
		List<String> wild = longest(heads, host, true);
		if (!wild.isEmpty()) {
			return wild;
		}
		wild = longest(tails, host, false);
		if (!wild.isEmpty()) {
			return wild;
		}
		if (host.length() <= MAX_HOST_LENGTH) {
			for (Regex r : regexes) {
				if (r.pattern().matcher(host).find()) {
					return List.of(r.serverId());
				}
			}
		}
		return defaultIds;
	}

	/** 前置萬用字元 part 為 ".example.com"，後置萬用字元 part 為 "www.example."；最長的 part 勝出，同長度（同一個名稱）取第一個站台 */
	private static List<String> longest(List<Wildcard> list, String host, boolean head) {
		int best = -1;
		String id = null;
		for (Wildcard w : list) {
			String p = w.part();
			boolean match = head
					? host.endsWith(p) && host.length() > p.length() || w.coversBare() && host.equals(p.substring(1))
					: host.startsWith(p) && host.length() > p.length();
			if (match && p.length() > best) {
				best = p.length();
				id = w.serverId();
			}
		}
		return id == null ? List.of() : List.of(id);
	}
}
