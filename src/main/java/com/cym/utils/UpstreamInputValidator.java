package com.cym.utils;

import java.math.BigInteger;
import java.util.regex.Pattern;

import com.cym.model.UpstreamServer;

import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/**
 * E-581：upstream 節點欄位的輸入檢查。
 *
 * <p>hutool 的寬鬆轉型會把 {@code "80abc"} 靜默轉成 80、把 {@code "abc"} 轉成 null，
 * 所以 JSON 版本必須在 {@code JSONUtil.toList} 之前對原始值檢查。數值只接受十進位整數字串
 * 或 JSON 整數；浮點、空白、正負號都拒絕。</p>
 */
public final class UpstreamInputValidator {

	private static final Pattern DIGITS = Pattern.compile("^\\d+$");

	private static final long PORT_MIN = 1;
	private static final long PORT_MAX = 65535;
	private static final long OPTIONAL_MIN = 0;
	private static final long OPTIONAL_MAX = Integer.MAX_VALUE;

	private static final String[] OPTIONAL_KEYS = { "weight", "maxFails", "maxConns", "failTimeout" };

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
}
