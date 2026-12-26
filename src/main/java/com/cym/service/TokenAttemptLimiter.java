package com.cym.service;

import java.util.HashMap;
import java.util.Map;
import java.util.function.LongSupplier;

/**
 * 嘗試次數計數：同一個鍵 5 次嘗試後鎖 15 分鐘。只放在記憶體，重啟後歸零。
 */
public class TokenAttemptLimiter {
	public static final int MAX_FAILURES = 5;
	public static final long LOCK_MILLIS = 900_000L;
	public static final int MAX_NAMES = 10_000;

	private static final int LOG_NAME_LENGTH = 64;

	private record Entry(int count, long time) {
	}

	private final Map<String, Entry> entries = new HashMap<>();
	private final LongSupplier clock;
	private final int maxKeys;

	/** @param maxKeys 最多記錄幾個鍵，0 以下表示不設上限 */
	public TokenAttemptLimiter(LongSupplier clock, int maxKeys) {
		this.clock = clock;
		this.maxKeys = maxKeys;
	}

	public synchronized boolean locked(String key) {
		return isLocked(current(normalize(key), clock.getAsLong()));
	}

	/** 記一次嘗試；已鎖住時回 false，不計數也不延長鎖定。 */
	public synchronized boolean attempt(String key) {
		String k = normalize(key);
		long now = clock.getAsLong();
		Entry entry = current(k, now);
		if (isLocked(entry)) {
			return false;
		}
		if (entry == null && isFull(now)) {
			return true;
		}
		entries.put(k, new Entry(entry == null ? 1 : entry.count() + 1, now));
		return true;
	}

	public synchronized void reset(String key) {
		entries.remove(normalize(key));
	}

	/** 寫進日誌用的名稱：控制字元換成空格，最多 64 個字元。 */
	public static String logName(String name) {
		if (name == null) {
			return "";
		}
		StringBuilder sb = new StringBuilder();
		for (int i = 0; i < name.length() && i < LOG_NAME_LENGTH; i++) {
			char c = name.charAt(i);
			sb.append(Character.isISOControl(c) ? ' ' : c);
		}
		return sb.toString();
	}

	private static String normalize(String key) {
		return key == null ? "" : key;
	}

	private static boolean isLocked(Entry entry) {
		return entry != null && entry.count() >= MAX_FAILURES;
	}

	private static boolean isStale(Entry entry, long now) {
		return now - entry.time() >= LOCK_MILLIS;
	}

	/** 沒過期的紀錄；過期的順便移除。 */
	private Entry current(String key, long now) {
		Entry entry = entries.get(key);
		if (entry != null && isStale(entry, now)) {
			entries.remove(key);
			return null;
		}
		return entry;
	}

	/** 滿了先清掉過期的紀錄再判斷。 */
	private boolean isFull(long now) {
		if (maxKeys <= 0 || entries.size() < maxKeys) {
			return false;
		}
		entries.values().removeIf(entry -> isStale(entry, now));
		return entries.size() >= maxKeys;
	}
}
