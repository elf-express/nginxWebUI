package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;

import org.junit.jupiter.api.Test;

import cn.hutool.core.util.ReflectUtil;

/** 嘗試次數計數：滿 5 次鎖 15 分鐘，鎖定期間不延長（E-800） */
class TokenAttemptLimiterTest {
	private final long[] now = { 1_000_000L };

	private TokenAttemptLimiter limiter(int maxKeys) {
		return new TokenAttemptLimiter(() -> now[0], maxKeys);
	}

	private TokenAttemptLimiter limiter() {
		return limiter(TokenAttemptLimiter.MAX_NAMES);
	}

	private static void attempts(TokenAttemptLimiter limiter, String key, int times) {
		for (int i = 0; i < times; i++) {
			assertTrue(limiter.attempt(key));
		}
	}

	@Test
	void locksAfterFiveAttempts() {
		TokenAttemptLimiter limiter = limiter();
		attempts(limiter, "a", 4);
		assertFalse(limiter.locked("a"));

		assertTrue(limiter.attempt("a"));
		assertTrue(limiter.locked("a"));
		assertFalse(limiter.attempt("a"));
	}

	@Test
	void unlocksAfterFifteenMinutes() {
		TokenAttemptLimiter limiter = limiter();
		attempts(limiter, "a", 5);

		now[0] += 899_999;
		assertTrue(limiter.locked("a"));
		assertFalse(limiter.attempt("a"));

		now[0] += 1;
		assertFalse(limiter.locked("a"));
		assertTrue(limiter.attempt("a"));
	}

	@Test
	void blockedAttemptsDoNotExtendLock() {
		TokenAttemptLimiter limiter = limiter();
		attempts(limiter, "a", 5);

		now[0] += 600_000;
		assertFalse(limiter.attempt("a"));

		now[0] += 300_000;
		assertFalse(limiter.locked("a"));
	}

	@Test
	void resetClearsCounter() {
		TokenAttemptLimiter limiter = limiter();
		attempts(limiter, "a", 4);
		limiter.reset("a");
		attempts(limiter, "a", 4);
		assertFalse(limiter.locked("a"));

		attempts(limiter, "a", 1);
		assertTrue(limiter.locked("a"));
	}

	@Test
	void staleAttemptsDoNotAccumulate() {
		TokenAttemptLimiter limiter = limiter();
		attempts(limiter, "a", 4);
		now[0] += 900_000;
		attempts(limiter, "a", 4);
		assertFalse(limiter.locked("a"));
	}

	@Test
	void fullTableKeepsExistingKeys() {
		TokenAttemptLimiter limiter = limiter(3);
		attempts(limiter, "a", 5);
		attempts(limiter, "b", 1);
		attempts(limiter, "c", 1);

		attempts(limiter, "d", 6);
		assertFalse(limiter.locked("d"));
		assertTrue(limiter.locked("a"));

		attempts(limiter, "b", 4);
		assertTrue(limiter.locked("b"));
	}

	@Test
	void staleKeysMakeRoom() {
		TokenAttemptLimiter limiter = limiter(3);
		attempts(limiter, "a", 1);
		attempts(limiter, "b", 1);
		attempts(limiter, "c", 1);

		now[0] += 900_000;
		attempts(limiter, "d", 5);
		assertTrue(limiter.locked("d"));
	}

	@Test
	void noLimitWhenMaxKeysIsZero() {
		TokenAttemptLimiter limiter = limiter(0);
		for (int i = 0; i <= 10_000; i++) {
			attempts(limiter, "k" + i, 1);
		}
		attempts(limiter, "k0", 4);
		assertTrue(limiter.locked("k0"));
	}

	@Test
	void nullKeyIsEmptyKey() {
		TokenAttemptLimiter limiter = limiter();
		attempts(limiter, null, 5);
		assertTrue(limiter.locked(""));
	}

	@Test
	void longKeyIsStoredAsFixedLengthDigest() {
		TokenAttemptLimiter limiter = limiter();
		String longKey = "x".repeat(100_000);
		attempts(limiter, "a", 1);
		attempts(limiter, longKey, 1);

		Map<?, ?> entries = (Map<?, ?>) ReflectUtil.getFieldValue(limiter, "entries");
		assertEquals(2, entries.size());
		for (Object stored : entries.keySet()) {
			assertEquals(64, ((String) stored).length());
		}
		assertFalse(entries.containsKey("a"));
		assertFalse(entries.containsKey(longKey));
		assertFalse(entries.containsKey(longKey.substring(0, 64)));
	}

	@Test
	void longKeysDifferingOnlyAtEndAreCountedSeparately() {
		TokenAttemptLimiter limiter = limiter();
		String prefix = "x".repeat(100_000);
		attempts(limiter, prefix + "1", 5);
		assertTrue(limiter.locked(prefix + "1"));
		assertFalse(limiter.locked(prefix + "2"));

		attempts(limiter, prefix + "2", 4);
		assertFalse(limiter.locked(prefix + "2"));

		limiter.reset(prefix + "1");
		assertFalse(limiter.locked(prefix + "1"));
		attempts(limiter, prefix + "2", 1);
		assertTrue(limiter.locked(prefix + "2"));
	}

	@Test
	void logNameCleansAndTruncates() {
		assertEquals("a b", TokenAttemptLimiter.logName("a\nb"));
		assertEquals(64, TokenAttemptLimiter.logName("x".repeat(100)).length());
		assertEquals("", TokenAttemptLimiter.logName(null));
	}
}
