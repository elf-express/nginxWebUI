package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

/** 兩步驗證碼的時間窗：同一帳號同一窗或更早的窗只收一次。 */
class TotpReplayGuardTest {
	private final TotpReplayGuard guard = new TotpReplayGuard();

	@Test
	void acceptsOnlyLaterWindows() {
		assertTrue(guard.accept("a", 100));
		assertFalse(guard.accept("a", 100));
		assertFalse(guard.accept("a", 99));
		assertTrue(guard.accept("a", 101));
	}

	@Test
	void neverEvictsOtherAccounts() {
		assertTrue(guard.accept("a", 100));
		for (int i = 0; i < 10_000; i++) {
			assertTrue(guard.accept("other" + i, 100));
		}

		assertFalse(guard.accept("a", 100));
		assertTrue(guard.accept("newcomer", 100));
		assertFalse(guard.accept("newcomer", 100));
	}
}
