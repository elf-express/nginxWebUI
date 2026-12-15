package com.cym.utils;

import java.math.BigInteger;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Pattern;

import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;

import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/**
 * E-581：upstream 節點欄位的輸入檢查。
 *
 * <p>hutool 的寬鬆轉型會把 {@code "80abc"} 靜默轉成 80、把 {@code "abc"} 轉成 null，
 * 所以 JSON 版本必須在 {@code JSONUtil.toList} 之前對原始值檢查。數值只接受十進位整數字串
 * 或 JSON 整數；浮點、空白、正負號都拒絕。</p>
 *
 * <p>E-586：字串欄位（name、tactics、descr、server、status、param）會原樣進到 nginx.conf，
 * 必須先正規化（只去 U+0020 等明列的做法）再以白名單檢查，不做靜默刪字。</p>
 */
public final class UpstreamInputValidator {

	private static final Pattern DIGITS = Pattern.compile("^\\d+$");

	private static final long PORT_MIN = 1;
	private static final long PORT_MAX = 65535;
	private static final long OPTIONAL_MIN = 0;
	private static final long OPTIONAL_MAX = Integer.MAX_VALUE;

	private static final String[] OPTIONAL_KEYS = { "weight", "maxFails", "maxConns", "failTimeout" };

	private static final Pattern SERVER = Pattern.compile("^[A-Za-z0-9._:\\[\\]-]{1,255}$");
	private static final Pattern NAME = Pattern.compile("^[\\p{L}\\p{N}._-]{1,255}$");
	private static final Pattern PARAM_SEGMENT = Pattern.compile("^[a-z_]+(=[A-Za-z0-9._:/+,-]+)?$");
	private static final Set<String> STATUSES = new HashSet<>(Arrays.asList("none", "down", "backup"));
	// 與前端 frontend/src/pages/upstream/servers.ts 的 TACTICS 一致
	private static final Set<String> TACTICS = new HashSet<>(
			Arrays.asList("", "sticky", "ip_hash", "least_conn", "least_time", "fair", "url_hash"));
	private static final int PARAM_MAX = 255;
	private static final int DESCR_MAX = 1000;

	private UpstreamInputValidator() {
	}

	/**
	 * 依 port、weight、maxFails、maxConns、failTimeout 的順序檢查原始 JSON 節點。
	 *
	 * @return 第一個不合格的欄位名稱；全部合格回傳 null
	 */
	public static String firstInvalidNumericField(JSONObject rawServer) {
		Object port = rawServer.get("port");
		if (isAbsent(port) || !isIntegerInRange(port, PORT_MIN, PORT_MAX)) {
			return "port";
		}
		for (String key : OPTIONAL_KEYS) {
			Object value = rawServer.get(key);
			if (isAbsent(value) || "".equals(value)) {
				continue;
			}
			if (!isIntegerInRange(value, OPTIONAL_MIN, OPTIONAL_MAX)) {
				return key;
			}
		}
		return null;
	}

	/**
	 * 只檢查已綁定節點的範圍（port 為 null 也算不合格）。
	 *
	 * @return 第一個不合格的欄位名稱；全部合格回傳 null
	 */
	public static String firstInvalidNumericField(UpstreamServer server) {
		if (!inRange(server.getPort(), PORT_MIN, PORT_MAX)) {
			return "port";
		}
		Integer[] values = { server.getWeight(), server.getMaxFails(), server.getMaxConns(), server.getFailTimeout() };
		for (int i = 0; i < OPTIONAL_KEYS.length; i++) {
			if (values[i] != null && !inRange(values[i], OPTIONAL_MIN, OPTIONAL_MAX)) {
				return OPTIONAL_KEYS[i];
			}
		}
		return null;
	}

	private static boolean isAbsent(Object value) {
		return value == null || JSONUtil.isNull(value);
	}

	private static boolean isIntegerInRange(Object value, long min, long max) {
		// JSON 數字只接受整數型別：hutool 把含 . 或 e 的數字解析成 BigDecimal，
		// 而 80e0、80. 的 BigDecimal.toString() 是 "80"，不能只看字面值
		boolean integral = value instanceof Integer || value instanceof Long || value instanceof BigInteger;
		if (!(value instanceof CharSequence) && !integral) {
			return false;
		}
		// 字串與整數都用字面值檢查：-1、" 80"、"80.5" 的字面值都不是純數字
		String text = value.toString();
		if (!DIGITS.matcher(text).matches()) {
			return false;
		}
		BigInteger n = new BigInteger(text);
		return n.compareTo(BigInteger.valueOf(min)) >= 0 && n.compareTo(BigInteger.valueOf(max)) <= 0;
	}

	private static boolean inRange(Integer value, long min, long max) {
		return value != null && value >= min && value <= max;
	}

	// ---- E-586：字串欄位 ----

	/** 就地正規化 name（去前後 U+0020）與 descr（\\r\\n 改 \\n）；null 欄位不動。 */
	public static void normalize(Upstream upstream) {
		if (upstream.getName() != null) {
			upstream.setName(stripSpaces(upstream.getName()));
		}
		upstream.setDescr(normalizeDescr(upstream.getDescr()));
	}

	/** 就地正規化 status（空字串改 none）與 param（去前後 U+0020、中間連續 U+0020 併成一個）；null 欄位不動。 */
	public static void normalize(UpstreamServer server) {
		if ("".equals(server.getStatus())) {
			server.setStatus("none");
		}
		if (server.getParam() != null) {
			server.setParam(stripSpaces(server.getParam()).replaceAll(" {2,}", " "));
		}
	}

	public static String normalizeDescr(String descr) {
		return descr == null ? null : descr.replace("\r\n", "\n");
	}

	/**
	 * 依 name、tactics、descr 的順序檢查已正規化的 upstream。
	 *
	 * @param partial 為 true 時 null 欄位略過；為 false 時 name 為 null 算不合格
	 * @return 第一個不合格的欄位名稱；全部合格回傳 null
	 */
	public static String firstInvalidTextField(Upstream upstream, boolean partial) {
		String name = upstream.getName();
		if (name == null ? !partial : !NAME.matcher(name).matches()) {
			return "name";
		}
		if (upstream.getTactics() != null && !TACTICS.contains(upstream.getTactics())) {
			return "tactics";
		}
		if (!isValidDescr(upstream.getDescr())) {
			return "descr";
		}
		return null;
	}

	/**
	 * 依 server、status、param 的順序檢查已正規化的節點。
	 *
	 * @return 第一個不合格的欄位名稱；全部合格回傳 null
	 */
	public static String firstInvalidTextField(UpstreamServer server) {
		if (server.getServer() == null || !SERVER.matcher(server.getServer()).matches()) {
			return "server";
		}
		if (server.getStatus() != null && !STATUSES.contains(server.getStatus())) {
			return "status";
		}
		if (!isValidParam(server.getParam())) {
			return "param";
		}
		return null;
	}

	/** descr 允許 \\n 與 tab，其餘控制字元（含 U+007F）拒絕；總長不超過 1000。 */
	public static boolean isValidDescr(String descr) {
		if (descr == null) {
			return true;
		}
		if (descr.length() > DESCR_MAX) {
			return false;
		}
		for (int i = 0; i < descr.length(); i++) {
			char c = descr.charAt(i);
			if ((c < 0x20 && c != '\n' && c != '\t') || c == 0x7f) {
				return false;
			}
		}
		return true;
	}

	private static boolean isValidParam(String param) {
		if (param == null || param.isEmpty()) {
			return true;
		}
		if (param.length() > PARAM_MAX) {
			return false;
		}
		for (String segment : param.split(" ", -1)) {
			if (!PARAM_SEGMENT.matcher(segment).matches()) {
				return false;
			}
		}
		return true;
	}

	/** 只去掉前後的 U+0020；不可用 String.trim()，它會連 tab、換行、NUL 一起刪掉。 */
	private static String stripSpaces(String value) {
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
