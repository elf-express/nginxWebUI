package com.cym.upgrade;

import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** socket 收到的一行要求。只認得固定的幾個欄位，其他一律拒絕。 */
public record UpgradeRequest(Op op, String jobId, String version, boolean health) {
	/** 一行的上限，不含換行。 */
	public static final int MAX_BYTES = 4096;
	static final Pattern JOB_ID = Pattern.compile("[A-Za-z0-9-]{1,64}");
	static final Pattern VERSION = Pattern.compile("\\d{1,9}\\.\\d{1,9}\\.\\d{1,9}");
	// 一般 JSON 函式庫會放過重複欄位與結尾多餘的字，所以自己比對這種單層格式。
	private static final Pattern FIELD = Pattern.compile("\\s*+\"([A-Za-z]++)\"\\s*+:\\s*+(\"[^\"\\\\\\p{Cntrl}]*+\"|[a-z0-9]++)\\s*+");

	public enum Op {
		prepare, execute, confirm, rollback, status
	}

	/** 拒絕的要求，code 是回應裡的 refused。 */
	public static class Refused extends Exception {
		public final String code;

		Refused(String code) {
			super(code, null, false, false);
			this.code = code;
		}
	}

	public static UpgradeRequest parse(String line) throws Refused {
		Map<String, String> fields = fields(line);
		Op op = op(string(fields.remove("op")));
		String jobId = string(fields.remove("jobId"));
		String version = string(fields.remove("version"));
		String health = op == Op.status ? fields.remove("health") : null;
		boolean validJob = jobId == null ? op == Op.status : JOB_ID.matcher(jobId).matches();
		if (!"1".equals(fields.remove("v")) || !validJob || health != null && !health.equals("true") || !fields.isEmpty()) {
			throw broken();
		}
		return new UpgradeRequest(op, jobId, version, health != null);
	}

	private static Map<String, String> fields(String line) throws Refused {
		if (line == null || line.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) {
			throw broken();
		}
		String json = line.strip();
		if (json.length() < 2 || json.charAt(0) != '{' || json.charAt(json.length() - 1) != '}') {
			throw broken();
		}
		Map<String, String> fields = new HashMap<>();
		Matcher matcher = FIELD.matcher(json);
		int end = json.length() - 1;
		int at = 1;
		while (true) {
			if (!matcher.region(at, end).lookingAt() || fields.put(matcher.group(1), matcher.group(2)) != null) {
				throw broken();
			}
			at = matcher.end();
			if (at == end) {
				return fields;
			}
			if (json.charAt(at++) != ',') {
				throw broken();
			}
		}
	}

	private static String string(String raw) throws Refused {
		if (raw == null) {
			return null;
		}
		if (raw.charAt(0) != '"') {
			throw broken();
		}
		return raw.substring(1, raw.length() - 1);
	}

	private static Op op(String name) throws Refused {
		for (Op op : Op.values()) {
			if (op.name().equals(name)) {
				return op;
			}
		}
		throw broken();
	}

	private static Refused broken() {
		return new Refused("request");
	}
}
