package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.testsupport.LogCapture;

/** 登入失敗計數與鎖定：名稱表有上限，帳號表沒有。 */
class LoginAttemptLimiterTest {
	private static final String IP = "192.0.2.1";

	private final long[] now = { 1_700_000_000_000L };
	private final LoginAttemptLimiter limiter = new LoginAttemptLimiter(() -> now[0]);

	private void fail(String accountId, String name, int times) {
		for (int i = 0; i < times; i++) {
			limiter.recordFailure(accountId, name, IP);
		}
	}

	/** 以不存在的新名稱各失敗 1 次，把名稱表補到 10,000 筆（表內已有的筆數不影響，滿了就不再記） */
	private void fillNames() {
		for (int i = 0; i < 10_000; i++) {
			limiter.recordFailure(null, "fill" + i, IP);
		}
	}

	@Test
	void constantsMatchSpec() {
		assertEquals(5, LoginAttemptLimiter.MAX_FAILURES);
		assertEquals(900_000L, LoginAttemptLimiter.LOCK_MILLIS);
		assertEquals(10_000, LoginAttemptLimiter.MAX_NAMES);
	}

	@Test
	void locksAfterFiveFailures() {
		fail("1", "bob", 4);
		assertEquals(0, limiter.lockedMinutesLeft("bob"));
		assertFalse(limiter.accountLocked("1"));

		fail("1", "bob", 1);
		assertEquals(15, limiter.lockedMinutesLeft("bob"));
		assertTrue(limiter.accountLocked("1"));
	}

	@Test
	void unlocksAfterFifteenMinutes() {
		fail("1", "bob", 5);

		now[0] += 899_999;
		assertEquals(1, limiter.lockedMinutesLeft("bob"));
		assertTrue(limiter.accountLocked("1"));

		now[0] += 1;
		assertEquals(0, limiter.lockedMinutesLeft("bob"));
		assertFalse(limiter.accountLocked("1"));
	}

	@Test
	void expiredLockRestartsCounter() {
		fail("1", "bob", 5);
		now[0] += 900_000;

		// 沒先查詢就直接記失敗，也不能沿用過期的計數
		fail("1", "bob", 4);
		assertEquals(0, limiter.lockedMinutesLeft("bob"));
		assertFalse(limiter.accountLocked("1"));

		fail("1", "bob", 1);
		assertEquals(15, limiter.lockedMinutesLeft("bob"));
		assertTrue(limiter.accountLocked("1"));
	}

	@Test
	void failuresWhileLockedDoNotExtendLock() {
		fail("1", "bob", 5);
		now[0] += 600_000;
		fail("1", "bob", 3);
		assertEquals(5, limiter.lockedMinutesLeft("bob"));

		now[0] += 300_000;
		assertEquals(0, limiter.lockedMinutesLeft("bob"));
		assertFalse(limiter.accountLocked("1"));
	}

	@Test
	void resetClearsCounter() {
		fail("1", "bob", 4);
		limiter.reset("1", " bob ");
		fail("1", "bob", 4);
		assertEquals(0, limiter.lockedMinutesLeft("bob"));
		assertFalse(limiter.accountLocked("1"));

		fail("1", "bob", 1);
		limiter.reset("1", "bob");
		assertEquals(0, limiter.lockedMinutesLeft("bob"));
		assertFalse(limiter.accountLocked("1"));
	}

	@Test
	void accountCountsAcrossNames() {
		fail("1", "Bob", 3);
		fail("1", "bob", 2);

		assertTrue(limiter.accountLocked("1"));
		assertEquals(0, limiter.lockedMinutesLeft("Bob"));
		assertEquals(0, limiter.lockedMinutesLeft("bob"));
		assertFalse(limiter.accountLocked("2"));
		assertFalse(limiter.accountLocked(null));
	}

	@Test
	void namesAreTrimmed() {
		fail(null, " bob", 2);
		fail(null, "bob\u3000", 2);
		assertEquals(0, limiter.lockedMinutesLeft("bob"));

		fail(null, "bob", 1);
		assertEquals(15, limiter.lockedMinutesLeft("bob"));
		assertEquals(15, limiter.lockedMinutesLeft(" bob"));
		assertEquals(15, limiter.lockedMinutesLeft("bob\u3000"));
	}

	@Test
	void nullNameSharesBlankKey() {
		fail(null, null, 5);
		assertEquals(15, limiter.lockedMinutesLeft(null));
		assertEquals(15, limiter.lockedMinutesLeft(""));
	}

	@Test
	void minutesRoundUp() {
		fail(null, "bob", 5);

		now[0] += 900_000 - 61_000;
		assertEquals(2, limiter.lockedMinutesLeft("bob"));
		now[0] += 1_000;
		assertEquals(1, limiter.lockedMinutesLeft("bob"));
	}

	@Test
	void logNameReplacesControlCharacters() {
		assertEquals("a b", LoginAttemptLimiter.logName("a\nb"));
		assertEquals("a  b c", LoginAttemptLimiter.logName("a\r\nb\u0085c"));
		assertEquals("", LoginAttemptLimiter.logName(null));
	}

	@Test
	void lockAndUnlockAreLoggedOnce() {
		try (LogCapture logs = LogCapture.attach(LoginAttemptLimiter.class)) {
			fail("1", "a\nb", 4);
			assertEquals(List.of(), logs.messages());

			// 名稱表與帳號表同時鎖，只記一行
			fail("1", "a\nb", 3);
			assertEquals(1, logs.messages().size());
			assertTrue(logs.messages().get(0).contains("a b"));
			assertTrue(logs.messages().get(0).contains(IP));

			now[0] += 900_000;
			limiter.lockedMinutesLeft("a\nb");
			limiter.lockedMinutesLeft("a\nb");
			assertEquals(2, logs.messages().size());
			assertTrue(logs.messages().get(1).contains("a b"));
		}
	}

	@Test
	void fullNameTableKeepsRecords() {
		fail("a", "A", 5);
		fail("b", "B", 4);
		fail(null, "x0", 5);

		fillNames();

		assertTrue(limiter.lockedMinutesLeft("A") > 0);
		assertEquals(limiter.lockedMinutesLeft("A"), limiter.lockedMinutesLeft("x0"));
		assertEquals(0, limiter.lockedMinutesLeft("B"));
		fail("b", "B", 1);
		assertEquals(15, limiter.lockedMinutesLeft("B"));

		fail(null, "newcomer", 6);
		assertEquals(0, limiter.lockedMinutesLeft("newcomer"));
	}

	@Test
	void accountLocksWhenNameTableFull() {
		fillNames();

		fail("c", "C", 5);
		assertTrue(limiter.accountLocked("c"));
		assertEquals(0, limiter.lockedMinutesLeft("C"));

		now[0] += 899_999;
		assertTrue(limiter.accountLocked("c"));
		now[0] += 1;
		assertFalse(limiter.accountLocked("c"));
	}

	@Test
	void staleNamesMakeRoom() {
		fillNames();

		now[0] += 899_999;
		fail(null, "newcomer", 5);
		assertEquals(0, limiter.lockedMinutesLeft("newcomer"));

		now[0] += 1;
		fail(null, "newcomer", 5);
		assertEquals(15, limiter.lockedMinutesLeft("newcomer"));
	}
}
