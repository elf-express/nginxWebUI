package com.cym.service;

import java.util.HashMap;
import java.util.Map;
import java.util.function.LongSupplier;

import org.noear.solon.core.handle.Context;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * 登入失敗計數與鎖定，只存在記憶體、重啟歸零。
 * 名稱表決定對外回應，不管帳號存不存在都記，有筆數上限；帳號表只記既有帳號，沒有上限，名稱表滿時仍擋得住。
 */
public class LoginAttemptLimiter {
	public static final int MAX_FAILURES = 5;
	public static final long LOCK_MILLIS = 900_000L;
	public static final int MAX_NAMES = 10_000;

	private static final Logger logger = LoggerFactory.getLogger(LoginAttemptLimiter.class);

	/** 鎖定後不再累加，所以鎖定時 lastFailure 就是開始鎖的時間 */
	private record Attempts(int failures, long lastFailure) {
		boolean locked() {
			return failures >= MAX_FAILURES;
		}
	}

	private final Map<String, Attempts> names = new HashMap<>();
	private final Map<String, Attempts> accounts = new HashMap<>();
	private final LongSupplier clock;

	public LoginAttemptLimiter(LongSupplier clock) {
		this.clock = clock;
	}

	/** 名稱表的剩餘鎖定分鐘數（無條件進位），沒鎖回 0 */
	public synchronized long lockedMinutesLeft(String name) {
		Attempts attempts = names.get(nameKey(name));
		if (attempts == null || !attempts.locked()) {
			return 0;
		}
		long left = LOCK_MILLIS - (clock.getAsLong() - attempts.lastFailure());
		if (left <= 0) {
			names.remove(nameKey(name));
			Context ctx = Context.current();
			logger.warn("Login unlocked: name={}, ip={}", logName(name), ctx == null ? null : ctx.realIp());
			return 0;
		}
		return (left + 59_999) / 60_000;
	}

	/** 帳號表是否鎖定；accountId 為 null 表示查無帳號 */
	public synchronized boolean accountLocked(String accountId) {
		Attempts attempts = accountId == null ? null : accounts.get(accountId);
		if (attempts == null || !attempts.locked()) {
			return false;
		}
		if (clock.getAsLong() - attempts.lastFailure() >= LOCK_MILLIS) {
			accounts.remove(accountId);
			return false;
		}
		return true;
	}

	public synchronized void recordFailure(String accountId, String name, String ip) {
		long now = clock.getAsLong();
		boolean startedLock = false;
		// 兩個查詢會順便刪掉過期的鎖定，之後從 1 重新計數
		if (lockedMinutesLeft(name) == 0 && hasRoomFor(nameKey(name), now)) {
			startedLock = addFailure(names, nameKey(name), now);
		}
		if (accountId != null && !accountLocked(accountId)) {
			startedLock |= addFailure(accounts, accountId, now);
		}
		if (startedLock) {
			logger.warn("Login locked after {} failures: name={}, ip={}", MAX_FAILURES, logName(name), ip);
		}
	}

	public synchronized void reset(String accountId, String name) {
		names.remove(nameKey(name));
		if (accountId != null) {
			accounts.remove(accountId);
		}
	}

	/** 寫進 log 的名稱：控制字元換成空格，避免偽造 log 行 */
	static String logName(String name) {
		if (name == null) {
			return "";
		}
		StringBuilder safe = new StringBuilder(name.length());
		name.chars().forEach(c -> safe.append(Character.isISOControl(c) ? ' ' : (char) c));
		return safe.toString();
	}

	/** 去空白只用於這個鍵，登入仍以輸入原值比對 */
	private static String nameKey(String name) {
		return name == null ? "" : name.strip();
	}

	/** 名稱表滿時只清最後失敗已滿鎖定時間的；仍滿就不記新名稱，不擠掉既有紀錄 */
	private boolean hasRoomFor(String key, long now) {
		if (names.containsKey(key) || names.size() < MAX_NAMES) {
			return true;
		}
		names.values().removeIf(attempts -> now - attempts.lastFailure() >= LOCK_MILLIS);
		return names.size() < MAX_NAMES;
	}

	/** 回傳這次失敗是否開始鎖定 */
	private static boolean addFailure(Map<String, Attempts> table, String key, long now) {
		Attempts old = table.get(key);
		Attempts next = new Attempts(old == null ? 1 : old.failures() + 1, now);
		table.put(key, next);
		return next.locked();
	}
}
