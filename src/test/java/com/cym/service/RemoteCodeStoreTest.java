package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.concurrent.atomic.AtomicLong;

import org.junit.jupiter.api.Test;

class RemoteCodeStoreTest {
	private static final String A = "0123456789abcdef".repeat(2);
	private final RemoteCodeStore store = new RemoteCodeStore();

	@Test
	void storesAndReadsByCodeId() {
		assertTrue(RemoteCodeStore.isValidId(A));
		store.put(A, "a");
		store.put("b".repeat(32), "b");
		assertEquals("a", store.get(A));
		assertEquals("b", store.get("b".repeat(32)));
	}

	@Test
	void expiresAfterFiveMinutes() {
		AtomicLong now = new AtomicLong();
		store.setClock(now::get);
		store.put(A, "a");
		now.set(300_000L);
		assertEquals("a", store.get(A));
		now.addAndGet(1000L);
		assertNull(store.get(A));
		assertEquals(0, store.size());
	}

	@Test
	void evictsOldestBeyondLimit() {
		store.setClock(() -> 10L);
		for (int i = 1; i <= 1001; i++) {
			store.put(String.format("%032x", i), "answer");
		}
		assertNull(store.get(String.format("%032x", 1)));
		assertEquals("answer", store.get(String.format("%032x", 1001)));
		assertEquals(1000, store.size());
	}

	@Test
	void removeDeletesEntry() {
		store.put(A, "a");
		store.remove(A);
		assertNull(store.get(A));
	}

	@Test
	void samePutReplacesAnswer() {
		store.put(A, "a");
		store.put(A, "b");
		assertEquals("b", store.get(A));
		assertEquals(1, store.size());
	}

	@Test
	void rejectsMalformedIds() {
		for (String invalid : new String[] { A.toUpperCase(), A.substring(1), A + "a", "g" + A.substring(1), null, "" }) {
			assertFalse(RemoteCodeStore.isValidId(invalid), invalid);
		}
	}
}
