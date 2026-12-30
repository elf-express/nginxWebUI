package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Admin;
import com.cym.model.Credit;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.thread.ThreadUtil;
import cn.hutool.core.util.ReflectUtil;

/** creditKey 認證：空值、未知值、過期與帳號不存在都拒絕，其餘放行。 */
class CreditServiceTest {
	private static final long T = 1767225600000L;
	private static final long TTL = 604800000L;
	private static final long GRACE = 7200000L;
	private CreditService service;
	private InMemorySqlHelper store;
	private long now = T;

	@BeforeEach
	void setUp() {
		service = new CreditService();
		store = new InMemorySqlHelper();
		ReflectUtil.setFieldValue(service, "sqlHelper", store);
		service.clock = () -> now;
		Admin admin = new Admin();
		admin.setId("1");
		store.insertOrUpdate(admin);
	}

	private String stored(String key, Long expireTime) {
		Credit credit = new Credit();
		credit.setKey(key);
		credit.setAdminId("1");
		credit.setExpireTime(expireTime);
		return store.insertOrUpdate(credit);
	}

	@Test
	void nullAndEmptyKeysAreRejected() {
		assertFalse(service.check(null));
		assertFalse(service.check(""));
	}

	@Test
	void unknownKeyIsRejected() {
		service.make("1");
		assertFalse(service.check("not-a-known-key"));
	}

	@Test
	void keyFromMakeIsAccepted() {
		String key = service.make("1");
		assertTrue(service.check(key));
	}

	@Test
	void fillMissingExpiryOnlyTouchesNull() {
		InMemorySqlHelper db = new InMemorySqlHelper();
		ReflectUtil.setFieldValue(service, "sqlHelper", db);
		Credit missing = new Credit();
		String missingId = db.insertOrUpdate(missing);
		Credit filled = new Credit();
		filled.setExpireTime(T + 5);
		String filledId = db.insertOrUpdate(filled);

		// 第二次啟動不得延長第一次補上的期限
		for (long start : new long[] { T, T + 1000 }) {
			service.fillMissingExpiry(start);
			assertEquals(T + 604800000L, db.findById(missingId, Credit.class).getExpireTime());
			assertEquals(T + 5, db.findById(filledId, Credit.class).getExpireTime());
		}
	}

	@Test
	void fillMissingExpiryOnEmptyTable() {
		InMemorySqlHelper db = new InMemorySqlHelper();
		ReflectUtil.setFieldValue(service, "sqlHelper", db);
		service.fillMissingExpiry(T);
		assertEquals(0, db.findAllCount(Credit.class));
	}

	@Test
	void makeSetsSevenDayExpiry() {
		String key = service.make("1");
		List<Credit> rows = store.findAll(Credit.class);
		assertEquals(1, rows.size());
		assertEquals(key, rows.get(0).getKey());
		assertEquals("1", rows.get(0).getAdminId());
		assertEquals(T + TTL, rows.get(0).getExpireTime());
	}

	@Test
	void validUntilJustBeforeExpiry() {
		String key = service.make("1");
		now = T + TTL - 1;
		assertTrue(service.check(key));
		assertEquals("1", service.findValidAdmin(key).getId());
		now = T + TTL;
		assertFalse(service.check(key));
		assertNull(service.findValidAdmin(key));
	}

	@Test
	void keyOfMissingAdminIsRejected() {
		String key = service.make("1");
		assertTrue(service.check(key));
		store.deleteById("1", Admin.class);
		assertFalse(service.check(key));
		assertNull(service.findValidAdmin(key));
	}

	@Test
	void nullExpiryRejectedUntilFilled() {
		stored("k0", null);
		assertFalse(service.check("k0"));
		service.fillMissingExpiry(T);
		assertTrue(service.check("k0"));
	}

	@Test
	void deleteExpiredKeepsValidAndNull() {
		stored("expired", T - 1);
		stored("valid", T + 1);
		stored("unfilled", null);
		service.deleteExpired();
		assertEquals(List.of("valid", "unfilled"), store.findAll(Credit.class).stream().map(Credit::getKey).toList());
	}

	private Credit row(String key) {
		return store.findAll(Credit.class).stream().filter(row -> key.equals(row.getKey())).findFirst().orElseThrow();
	}

	/** InMemorySqlHelper 回傳存放的同一個實例，先轉成字串才比得出有沒有被改 */
	private List<String> snapshot() {
		return store.findAll(Credit.class).stream()
				.map(row -> row.getKey() + "|" + row.getAdminId() + "|" + row.getExpireTime() + "|" + row.getReplacedBy()).toList();
	}

	@Test
	void renewIssuesNewKeyAndShortensOld() {
		String oldKey = service.make("1");
		now = T + 1000;
		String newKey = service.renew(oldKey);

		assertNotEquals(oldKey, newKey);
		assertEquals(2, store.findAllCount(Credit.class));
		assertEquals("1", row(newKey).getAdminId());
		assertEquals(now + TTL, row(newKey).getExpireTime());
		assertNull(row(newKey).getReplacedBy());
		assertEquals(newKey, row(oldKey).getReplacedBy());
		assertEquals(now + GRACE, row(oldKey).getExpireTime());
		assertTrue(service.check(newKey));
		assertTrue(service.check(oldKey));
	}

	@Test
	void renewAgainWithinGraceReturnsSameKey() {
		String oldKey = service.make("1");
		String newKey = service.renew(oldKey);
		List<String> before = snapshot();
		now = T + GRACE / 2;
		assertEquals(newKey, service.renew(oldKey));
		assertEquals(before, snapshot());
	}

	@Test
	void renewIssuesAnotherKeyWhenReplacementIsGone() {
		String oldKey = service.make("1");
		String gone = service.renew(oldKey);
		store.deleteById(row(gone).getId(), Credit.class);
		now = T + 1000;
		String newKey = service.renew(oldKey);

		assertNotEquals(gone, newKey);
		assertTrue(service.check(newKey));
		assertEquals(newKey, row(oldKey).getReplacedBy());
		// 寬限從第一次換新起算，不因再換一次而延長
		assertEquals(T + GRACE, row(oldKey).getExpireTime());
	}

	@Test
	void oldKeyInvalidAfterGrace() {
		String oldKey = service.make("1");
		String newKey = service.renew(oldKey);
		now = T + GRACE - 1;
		assertTrue(service.check(oldKey));
		now = T + GRACE;
		assertFalse(service.check(oldKey));
		assertNull(service.renew(oldKey));
		assertTrue(service.check(newKey));
	}

	@Test
	void renewInvalidKeyReturnsNull() {
		stored("expired", T);
		stored("unfilled", null);
		Credit orphan = new Credit();
		orphan.setKey("orphan");
		orphan.setAdminId("gone");
		orphan.setExpireTime(T + TTL);
		store.insertOrUpdate(orphan);
		List<String> before = snapshot();

		for (String key : new String[] { null, "", "not-a-known-key", "expired", "unfilled", "orphan" }) {
			assertNull(service.renew(key), key);
			assertEquals(before, snapshot(), key);
		}
	}

	@Test
	void renewKeepsEarlierExpiry() {
		stored("k1", T + 1800000L);
		String newKey = service.renew("k1");
		assertEquals(T + 1800000L, row("k1").getExpireTime());
		assertEquals(newKey, row("k1").getReplacedBy());
		assertEquals(T + TTL, row(newKey).getExpireTime());
	}

	@Test
	void renewReturnsNullWhenKeyIsDeletedMeanwhile() {
		Admin admin = store.findById("1", Admin.class);
		// 驗證讀完帳號後，每日清除剛好刪掉這把 key；不能替已刪的 key 核發新 key
		store = new InMemorySqlHelper() {
			@Override
			public <T> T findById(String id, Class<T> type) {
				T found = super.findById(id, type);
				deleteByQuery(null, Credit.class);
				return found;
			}
		};
		store.insertOrUpdate(admin);
		ReflectUtil.setFieldValue(service, "sqlHelper", store);
		String oldKey = service.make("1");

		assertNull(service.renew(oldKey));
		assertEquals(0, store.findAllCount(Credit.class));
	}

	@Test
	void concurrentRenewCreatesOneKey() throws Exception {
		Admin admin = store.findById("1", Admin.class);
		// 新增前停一下，讓另一條執行緒也讀到還沒換新的舊 key；少了同步就會各新增一把
		store = new InMemorySqlHelper() {
			@Override
			public String insertOrUpdate(Object object) {
				if (object instanceof Credit) {
					ThreadUtil.sleep(200);
				}
				return super.insertOrUpdate(object);
			}
		};
		store.insertOrUpdate(admin);
		ReflectUtil.setFieldValue(service, "sqlHelper", store);
		String oldKey = service.make("1");

		CyclicBarrier start = new CyclicBarrier(2);
		Callable<String> renew = () -> {
			start.await(10, TimeUnit.SECONDS);
			return service.renew(oldKey);
		};
		ExecutorService pool = Executors.newFixedThreadPool(2);
		try {
			Future<String> first = pool.submit(renew);
			Future<String> second = pool.submit(renew);
			String newKey = first.get(10, TimeUnit.SECONDS);
			assertEquals(newKey, second.get(10, TimeUnit.SECONDS));
			assertNotEquals(oldKey, newKey);
			assertEquals(2, store.findAllCount(Credit.class));
		} finally {
			pool.shutdownNow();
		}
	}

	/** 剩下的 key 屬於哪些帳號 */
	private List<String> owners() {
		return store.findAll(Credit.class).stream().map(Credit::getAdminId).toList();
	}

	@Test
	void revokeByAdminOnlyTouchesListed() {
		for (String id : new String[] { "2", "3" }) {
			Admin admin = new Admin();
			admin.setId(id);
			store.insertOrUpdate(admin);
		}
		String oldKey = service.make("1");
		String newKey = service.renew(oldKey);
		String second = service.make("2");
		String kept = service.make("3");

		service.revokeByAdmin(List.of("1", "2"));

		assertEquals(List.of("3"), owners());
		for (String key : new String[] { oldKey, newKey, second }) {
			assertFalse(service.check(key));
			assertNull(service.renew(key));
		}
		assertTrue(service.check(kept));
	}

	@Test
	void revokeByAdminEmptyIsNoOp() {
		String key = service.make("1");
		List<String> before = snapshot();
		service.revokeByAdmin(null);
		service.revokeByAdmin(List.of());
		assertTrue(before.equals(snapshot()));
		assertTrue(service.check(key));
	}

	@Test
	void revokeAllDeletesEverything() {
		service.make("1");
		stored("expired", T - 1);
		stored("unfilled", null);
		store.insertOrUpdate(new Credit());

		service.revokeAll();

		assertEquals(0, store.findAllCount(Credit.class));
		assertEquals(1, store.findAllCount(Admin.class));
	}

	@Test
	void makeIfPassUnchangedIssuesOnlyForTheCurrentHash() {
		Admin admin = new Admin();
		admin.setId("1");
		admin.setPass("current-hash");
		store.updateById(admin);

		String key = service.makeIfPassUnchanged("1", "current-hash");
		assertTrue(service.check(key));
		assertEquals(1, store.findAllCount(Credit.class));

		assertNull(service.makeIfPassUnchanged("1", "previous-hash"));
		assertNull(service.makeIfPassUnchanged("1", null));
		assertNull(service.makeIfPassUnchanged("1", ""));
		assertNull(service.makeIfPassUnchanged("deleted", "current-hash"));
		assertEquals(1, store.findAllCount(Credit.class));
	}

	/** 換新進行到一半時作廢：少了同步，換新會在刪除之後才存進新 key */
	@Test
	void revokeDuringRenewLeavesNoKey() throws Exception {
		List<Runnable> revokes = List.of(() -> service.revokeByAdmin(List.of("1")), () -> service.revokeAll());
		for (Runnable revoke : revokes) {
			AtomicBoolean renewing = new AtomicBoolean();
			CountDownLatch inserting = new CountDownLatch(1);
			store = new InMemorySqlHelper() {
				@Override
				public String insertOrUpdate(Object object) {
					if (renewing.get()) {
						inserting.countDown();
						ThreadUtil.sleep(200);
					}
					return super.insertOrUpdate(object);
				}
			};
			Admin admin = new Admin();
			admin.setId("1");
			store.insertOrUpdate(admin);
			ReflectUtil.setFieldValue(service, "sqlHelper", store);
			String oldKey = service.make("1");
			renewing.set(true);

			ExecutorService pool = Executors.newSingleThreadExecutor();
			try {
				Future<String> renewed = pool.submit(() -> service.renew(oldKey));
				assertTrue(inserting.await(10, TimeUnit.SECONDS));
				revoke.run();
				renewed.get(10, TimeUnit.SECONDS);
				assertEquals(0, store.findAllCount(Credit.class));
			} finally {
				pool.shutdownNow();
			}
		}
	}
}
