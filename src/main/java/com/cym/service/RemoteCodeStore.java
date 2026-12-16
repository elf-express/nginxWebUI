package com.cym.service;

import java.util.LinkedHashMap;
import java.util.function.LongSupplier;
import java.util.regex.Pattern;

import org.noear.solon.annotation.Component;

/** 節點端的遠端驗證碼。鎖住整次操作，依寫入順序淘汰同一毫秒內產生的答案。 */
@Component
public class RemoteCodeStore {
	static final long TTL_MILLIS = 5 * 60 * 1000L;
	static final int MAX_ENTRIES = 1000;
	private static final Pattern VALID_ID = Pattern.compile("[0-9a-f]{32}");

	private record Entry(String answer, long createdAt) {}

	private final LinkedHashMap<String, Entry> codes = new LinkedHashMap<>();
	private LongSupplier clock = System::currentTimeMillis;

	public static boolean isValidId(String codeId) {
		return codeId != null && VALID_ID.matcher(codeId).matches();
	}

	public synchronized void put(String codeId, String answer) {
		codes.remove(codeId);
		codes.put(codeId, new Entry(answer, clock.getAsLong()));
		if (codes.size() > MAX_ENTRIES) {
			codes.remove(codes.keySet().iterator().next());
		}
	}

	public synchronized String get(String codeId) {
		Entry entry = codes.get(codeId);
		if (entry == null) {
			return null;
		}
		if (clock.getAsLong() - entry.createdAt() > TTL_MILLIS) {
			codes.remove(codeId);
			return null;
		}
		return entry.answer();
	}

	/** getCredit 一次取出並銷毀，避免兩個請求同時用到同一筆。 */
	public synchronized String take(String codeId) {
		String answer = get(codeId);
		codes.remove(codeId);
		return answer;
	}

	public synchronized void remove(String codeId) {
		codes.remove(codeId);
	}

	synchronized int size() {
		return codes.size();
	}

	synchronized void setClock(LongSupplier clock) {
		this.clock = clock;
	}
}
