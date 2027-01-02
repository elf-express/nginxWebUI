package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.concurrent.atomic.AtomicLong;

import org.junit.jupiter.api.Test;

import com.cym.utils.AuthUtils;

class TotpSetupStoreTest {
	private final TotpSetupStore store = new TotpSetupStore();
	/** 每次產生的金鑰；key1、key2、key3 互不相同 */
	private final String key1 = keyOtherThan();
	private final String key2 = keyOtherThan(key1);
	private final String key3 = keyOtherThan(key1, key2);

	private static String keyOtherThan(String... used) {
		String key;
		do {
			key = new AuthUtils().makeKey();
		} while (List.of(used).contains(key));
		return key;
	}

	@Test
	void newSetupReplacesTheOlderOne() {
		String a = store.open("1", key1);
		assertTrue(key1.equals(store.key("1", a)));

		String b = store.open("1", key2);
		assertFalse(a.equals(b));
		assertTrue(store.key("1", a) == null);
		assertTrue(key2.equals(store.key("1", b)));
		// 舊視窗再送一次，不影響新的這一批
		assertTrue(store.key("1", a) == null);
		assertTrue(key2.equals(store.key("1", b)));
	}

	@Test
	void setupBelongsToOneAccount() {
		String one = store.open("1", key1);
		String two = store.open("2", key2);

		assertTrue(store.key("2", one) == null);
		assertTrue(store.key("1", two) == null);
		assertTrue(key1.equals(store.key("1", one)));
		assertTrue(key2.equals(store.key("2", two)));
	}

	@Test
	void unknownSetupHasNoKey() {
		assertNull(store.key("1", "nope"));
		assertNull(store.key(null, null));

		String id = store.open("1", key1);
		assertNotNull(id);
		for (String setupId : new String[] { null, "", " ", "nope" }) {
			assertTrue(store.key("1", setupId) == null);
		}
	}

	@Test
	void setupExpiresAfterTenMinutes() {
		AtomicLong now = new AtomicLong(1_000L);
		store.clock = now::get;
		String id = store.open("1", key1);

		now.set(1_000L + 599_999L);
		assertTrue(key1.equals(store.key("1", id)));
		now.set(1_000L + 600_001L);
		assertTrue(store.key("1", id) == null);
	}

	@Test
	void openingClearsEveryExpiredSetup() {
		AtomicLong now = new AtomicLong();
		store.clock = now::get;
		String expired = store.open("1", key1);
		now.set(1_000L);
		String alive = store.open("2", key2);

		now.set(600_500L);
		store.open("3", key3);

		// 時間倒回去也拿不到，代表真的清掉了，不是只在讀的時候擋
		now.set(0L);
		assertTrue(store.key("1", expired) == null);
		assertTrue(key2.equals(store.key("2", alive)));
	}

	@Test
	void removedSetupIsGone() {
		String one = store.open("1", key1);
		String two = store.open("2", key2);

		store.remove("1");

		assertTrue(store.key("1", one) == null);
		assertTrue(key2.equals(store.key("2", two)));
	}
}
