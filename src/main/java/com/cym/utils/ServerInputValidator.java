package com.cym.utils;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Pattern;

import com.cym.model.Location;
import com.cym.model.Server;

/**
 * E-628：反向代理 server／location 文字欄位的靜態規則。這些欄位會直接字串相加進 nginx 設定，
 * 寫入前要擋下會改變設定結構的值。不碰資料庫、不改傳入的物件，訊息由呼叫端組。
 */
public final class ServerInputValidator {

	private static final int FIELD_MAX = 4096;

	private static final Pattern SERVER_ID = Pattern.compile("^[0-9A-Za-z_-]{1,64}$");
	private static final Pattern VAR_REF = Pattern.compile("\\$\\{[A-Za-z0-9_]+\\}");
	private static final Pattern HOST_NAME = Pattern.compile("[A-Za-z0-9._-]{1,253}");
	private static final Pattern HOST_IPV6 = Pattern.compile("\\[[0-9A-Fa-f:.]{2,45}(%[A-Za-z0-9._-]{1,32})?\\]");
	private static final Set<String> PROTOCOLS = new HashSet<>(
			Arrays.asList("SSLv2", "SSLv3", "TLSv1", "TLSv1.1", "TLSv1.2", "TLSv1.3"));
	private static final Set<String> PATH_MODIFIERS = new HashSet<>(Arrays.asList("=", "~", "~*", "^~"));

	private ServerInputValidator() {
	}

	/**
	 * 依 id、serverName、listen、rewriteListen、protocols、pem、key、descr 的順序檢查；null 欄位一律通過。
	 *
	 * @param rewriteActive 轉址埠啟用時，rewriteListen 另外要通過主機段檢查
	 * @return 第一個不合格的欄位名稱；全部合格回傳 null
	 */
	public static String firstInvalidServerField(Server server, boolean rewriteActive) {
		String id = server.getId();
		if (id != null && !id.isEmpty() && !isValidServerId(id)) {
			return "id";
		}
		if (!isValidServerName(server.getServerName())) {
			return "serverName";
		}
		if (!generalOk(server.getListen()) || !isValidListenHost(server.getListen())) {
			return "listen";
		}
		String rewriteListen = server.getRewriteListen();
		if (!isValidWordField(rewriteListen) || (rewriteActive && !isValidListenHost(rewriteListen))) {
			return "rewriteListen";
		}
		if (!generalOk(server.getProtocols()) || !isValidProtocols(server.getProtocols())) {
			return "protocols";
		}
		if (!isValidBraceFree(server.getPem())) {
			return "pem";
		}
		if (!isValidBraceFree(server.getKey())) {
			return "key";
		}
		if (!isValidServerDescr(server.getDescr())) {
			return "descr";
		}
		return null;
	}

	/** proxyType 為 0、ssl 為 1、rewrite 為 1 才會產生轉址埠；任一為 null 回 false。 */
	public static boolean rewriteActive(Server server) {
		return server != null && Integer.valueOf(0).equals(server.getProxyType()) && Integer.valueOf(1).equals(server.getSsl())
				&& Integer.valueOf(1).equals(server.getRewrite());
	}

	/**
	 * 依 path、value、upstreamType、upstreamPath、headerHost、returnUrl、rootType、rootPath、rootPage
	 * （與選擇性的 descr）的順序檢查；不看 type，有值就檢查。
	 *
	 * @return 第一個不合格的欄位名稱（不帶前綴）；全部合格回傳 null
	 */
	public static String firstInvalidLocationField(Location location, boolean withDescr) {
		if (location == null || !isValidLocationPath(location.getPath())) {
			return "path";
		}
		if (!isValidWordField(location.getValue())) {
			return "value";
		}
		String upstreamType = location.getUpstreamType();
		if (!isBlank(upstreamType) && !"http".equals(upstreamType) && !"https".equals(upstreamType)) {
			return "upstreamType";
		}
		if (!isValidWordField(location.getUpstreamPath())) {
			return "upstreamPath";
		}
		if (!isValidWordField(location.getHeaderHost())) {
			return "headerHost";
		}
		if (!isValidWordField(location.getReturnUrl())) {
			return "returnUrl";
		}
		String rootType = location.getRootType();
		if (!isBlank(rootType) && !"root".equals(rootType) && !"alias".equals(rootType)) {
			return "rootType";
		}
		if (!isValidBraceFree(location.getRootPath())) {
			return "rootPath";
		}
		if (!isValidRootPage(location.getRootPage())) {
			return "rootPage";
		}
		if (withDescr && !isValidServerDescr(location.getDescr())) {
			return "descr";
		}
		return null;
	}

	/** 不含空白、控制字元、分號；`${名稱}` 取代一次後不得再有大括號；不以引號或 # 開頭、不以 \ 或 } 結尾。 */
	public static boolean isSafeWord(String value) {
		if (value == null || value.isEmpty()) {
			return false;
		}
		for (int i = 0; i < value.length(); i++) {
			char c = value.charAt(i);
			if (Character.isWhitespace(c) || isControl(c) || c == ';') {
				return false;
			}
		}
		String rest = VAR_REF.matcher(value).replaceAll("");
		if (rest.indexOf('{') >= 0 || rest.indexOf('}') >= 0) {
			return false;
		}
		char first = value.charAt(0);
		if (first == '"' || first == '\'' || first == '#') {
			return false;
		}
		char last = value.charAt(value.length() - 1);
		return last != '\\' && last != '}';
	}

	/** 以同一種引號包住、中間不含該引號、空白、控制字元、分號，且中間不以 \ 結尾；中間可以有大括號。 */
	public static boolean isQuotedWord(String value) {
		if (value == null || value.length() < 3) {
			return false;
		}
		char quote = value.charAt(0);
		if ((quote != '"' && quote != '\'') || value.charAt(value.length() - 1) != quote) {
			return false;
		}
		String inner = value.substring(1, value.length() - 1);
		for (int i = 0; i < inner.length(); i++) {
			char c = inner.charAt(i);
			if (c == quote || Character.isWhitespace(c) || isControl(c) || c == ';') {
				return false;
			}
		}
		return inner.charAt(inner.length() - 1) != '\\';
	}

	/** listen 含 : 時，最後一個 : 之前的主機段要是 *、主機名或方括號 IPv6。 */
	public static boolean isValidListenHost(String listen) {
		if (listen == null) {
			return true;
		}
		int idx = listen.lastIndexOf(':');
		if (idx < 0) {
			return true;
		}
		String host = listen.substring(0, idx);
		return "*".equals(host) || HOST_NAME.matcher(host).matches() || HOST_IPV6.matcher(host).matches();
	}

	public static boolean isValidServerId(String id) {
		return id != null && SERVER_ID.matcher(id).matches();
	}

	/** 先正規化換行；null、空字串通過；只有空格不通過；其餘依 UpstreamInputValidator.isValidDescr。 */
	public static boolean isValidServerDescr(String descr) {
		if (descr == null) {
			return true;
		}
		String normalized = UpstreamInputValidator.normalizeDescr(descr);
		if (!UpstreamInputValidator.isValidDescr(normalized)) {
			return false;
		}
		return normalized.isEmpty() || !onlySpaces(normalized);
	}

	private static boolean isValidServerName(String raw) {
		String name = ConfValueUtils.normalizeServerName(raw);
		if (name.length() > FIELD_MAX) {
			return false;
		}
		if (name.isEmpty()) {
			return true;
		}
		for (String part : name.split(" ")) {
			if (!isSafeWord(part) && !isQuotedWord(part)) {
				return false;
			}
		}
		return true;
	}

	private static boolean isValidProtocols(String protocols) {
		if (isBlank(protocols)) {
			return true;
		}
		for (String part : protocols.split(" ", -1)) {
			if (!PROTOCOLS.contains(part)) {
				return false;
			}
		}
		return true;
	}

	private static boolean isValidLocationPath(String path) {
		if (isBlank(path) || hasControl(path) || path.length() > FIELD_MAX) {
			return false;
		}
		String trimmed = trimSpaces(path);
		if (trimmed.isEmpty()) {
			return false;
		}
		String[] parts = trimmed.split(" +");
		if (parts.length == 1) {
			return isSafeWord(parts[0]) || isQuotedWord(parts[0]);
		}
		return parts.length == 2 && PATH_MODIFIERS.contains(parts[0]) && (isSafeWord(parts[1]) || isQuotedWord(parts[1]));
	}

	private static boolean isValidWordField(String value) {
		return generalOk(value) && (isBlank(value) || isSafeWord(value));
	}

	private static boolean isValidBraceFree(String value) {
		return generalOk(value) && (isBlank(value) || value.indexOf('{') < 0 && value.indexOf('}') < 0);
	}

	private static boolean isValidRootPage(String value) {
		if (!generalOk(value)) {
			return false;
		}
		if (isBlank(value)) {
			return true;
		}
		for (String part : trimSpaces(value).split(" +")) {
			if (!isSafeWord(part)) {
				return false;
			}
		}
		return true;
	}

	/** 一般檢查的前三項：不含控制字元、不超過 4,096、只有空格不通過；空白（null、空字串）通過。 */
	private static boolean generalOk(String value) {
		if (isBlank(value)) {
			return true;
		}
		return !hasControl(value) && value.length() <= FIELD_MAX && !onlySpaces(value);
	}

	private static boolean isBlank(String value) {
		return value == null || value.isEmpty();
	}

	private static boolean onlySpaces(String value) {
		for (int i = 0; i < value.length(); i++) {
			if (value.charAt(i) != ' ') {
				return false;
			}
		}
		return !value.isEmpty();
	}

	private static boolean hasControl(String value) {
		for (int i = 0; i < value.length(); i++) {
			if (isControl(value.charAt(i))) {
				return true;
			}
		}
		return false;
	}

	private static boolean isControl(char c) {
		return c <= 0x1f || c == 0x7f;
	}

	private static String trimSpaces(String value) {
		int start = 0;
		int end = value.length();
		while (start < end && value.charAt(start) == ' ') {
			start++;
		}
		while (end > start && value.charAt(end - 1) == ' ') {
			end--;
		}
		return value.substring(start, end);
	}
}
