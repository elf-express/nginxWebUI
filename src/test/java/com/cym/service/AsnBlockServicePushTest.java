package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.lang.management.ManagementFactory;
import java.lang.management.ThreadInfo;
import java.lang.management.ThreadMXBean;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.controller.adminPage.AsnController;
import com.cym.model.AsBlockIntent;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.testsupport.FakeLapi;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.CrowdSecCredentials;
import com.cym.utils.JsonResult;

import cn.hutool.core.bean.BeanUtil;
import cn.hutool.core.bean.copier.CopyOptions;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;
import com.cym.testsupport.TestEnv;

/** ASN Manual 推送與撤銷經 machine 帳號寫進（假）LAPI。 */
class AsnBlockServicePushTest {
	private static final String PASSWORD = TestEnv.fixturePass("crowdsec-machine");
	private static final String TAG = "nginxwebui:as-ban:AS64500";

	@TempDir
	Path tmp;

	private FakeLapi lapi;
	private InMemorySqlHelper sql;

	@BeforeEach
	void setUp() throws Exception {
		lapi = new FakeLapi("nginxwebui", PASSWORD, "bouncer-key-0123456789");
		sql = new InMemorySqlHelper();
	}

	@AfterEach
	void tearDown() {
		lapi.close();
	}

	private AsnBlockService service(String machinePassword) {
		return service(machinePassword, List.of("198.51.100.0/24", "2001:db8::/32"));
	}

	private AsnBlockService service(String machinePassword, List<String> cidrs) {
		return service(machinePassword, cidrs, () -> {
		});
	}

	private AsnBlockService service(String machinePassword, List<String> cidrs, Runnable beforeFetch) {
		CrowdSecClient client = new CrowdSecClient();
		Map<String, String> env = Map.of("CROWDSEC_LAPI_URL", lapi.url(), "CROWDSEC_MACHINE_PASSWORD", machinePassword);
		client.credentials = new CrowdSecCredentials(env::get, tmp.resolve("no-secrets"));
		AsnBlockService service = new AsnBlockService() {
			@Override
			List<String> fetchAggregatedCidrs(String asn) {
				beforeFetch.run();
				return cidrs;
			}
		};
		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
		ReflectUtil.setFieldValue(service, "settingService", new SettingService() {
			@Override
			public String get(String key) {
				return AsnBlockService.SETTING_PROFILE.equals(key) ? AsnBlockService.PROFILE_MANUAL : null;
			}
		});
		ReflectUtil.setFieldValue(service, "crowdSecClient", client);
		return service;
	}

	private String intent() {
		AsBlockIntent intent = new AsBlockIntent();
		intent.setAsn("64500");
		intent.setDuration("24h");
		intent.setReasonTag(TAG);
		intent.setStatus(AsBlockIntent.STATUS_CANDIDATE);
		return sql.insertOrUpdate(intent);
	}

	@Test
	void manualPushWritesOneAlertPerRange() {
		String id = intent();

		service(PASSWORD).pushIntent(id);

		assertEquals(2, lapi.alertBodies.size());
		JSONObject d = JSONUtil.parseArray(lapi.alertBodies.get(0)).getJSONObject(0)
				.getJSONArray("decisions").getJSONObject(0);
		assertEquals("range", d.getStr("scope"));
		assertEquals("198.51.100.0/24", d.getStr("value"));
		assertEquals(TAG, d.getStr("scenario"));
		assertEquals("24h", d.getStr("duration"));
		assertEquals("ban", d.getStr("type"));
		assertEquals(1, lapi.logins.get());
		AsBlockIntent saved = sql.findById(id, AsBlockIntent.class);
		assertEquals(AsBlockIntent.STATUS_ACTIVE, saved.getStatus());
		assertEquals("", saved.getLastError());
	}

	@Test
	void wrongMachinePasswordStopsPushWithClearError() {
		String id = intent();

		CrowdSecClient.MachineAuthException e = assertThrows(CrowdSecClient.MachineAuthException.class,
				() -> service("wrong-password").pushIntent(id));

		assertEquals("crowdsec_machine_unauthorized", e.getMessage());
		assertEquals(1, lapi.loginAttempts.get());
		assertTrue(lapi.alertBodies.isEmpty());
		AsBlockIntent saved = sql.findById(id, AsBlockIntent.class);
		assertEquals(AsBlockIntent.STATUS_FAILED, saved.getStatus());
		assertEquals("machine_unauthorized", saved.getLastError());
	}

	@Test
	void lapiUnavailableAtLoginStopsPushAfterOneLoginAttempt() {
		String id = intent();
		lapi.loginStatus = 503;

		CrowdSecClient.LapiUnavailableException e = assertThrows(CrowdSecClient.LapiUnavailableException.class,
				() -> service(PASSWORD, List.of("198.51.100.0/24", "203.0.113.0/24", "2001:db8::/32")).pushIntent(id));

		assertEquals(1, lapi.loginAttempts.get());
		assertTrue(lapi.alertBodies.isEmpty());
		AsBlockIntent saved = sql.findById(id, AsBlockIntent.class);
		assertEquals(AsBlockIntent.STATUS_FAILED, saved.getStatus());
		assertEquals("lapi_unavailable", saved.getLastError());
	}

	private static final List<String> THREE_CIDRS = List.of("198.51.100.0/24", "203.0.113.0/24", "2001:db8::/32");

	@Test
	void lapiUnavailableDuringBanStopsPush() {
		String id = intent();
		lapi.postAlertsStatus = 503;

		assertThrows(CrowdSecClient.LapiUnavailableException.class,
				() -> service(PASSWORD, THREE_CIDRS).pushIntent(id));

		assertEquals(1, lapi.alertBodies.size());
		AsBlockIntent saved = sql.findById(id, AsBlockIntent.class);
		assertEquals(AsBlockIntent.STATUS_FAILED, saved.getStatus());
		assertEquals("lapi_unavailable", saved.getLastError());
	}

	/** 第一個網段已寫進 LAPI，第二個回 503：停下來，不再送第三個 */
	@Test
	void lapiUnavailableMidPushStopsAndKeepsEarlierBans() {
		String id = intent();
		AtomicInteger bans = new AtomicInteger();
		CrowdSecClient client = new CrowdSecClient() {
			@Override
			public void banRange(String cidr, String duration, String reason) {
				if (bans.getAndIncrement() == 1) {
					lapi.postAlertsStatus = 503;
				}
				super.banRange(cidr, duration, reason);
			}
		};
		AsnBlockService service = service(PASSWORD, THREE_CIDRS);
		client.credentials = service.crowdSecClient.credentials;
		ReflectUtil.setFieldValue(service, "crowdSecClient", client);

		assertThrows(CrowdSecClient.LapiUnavailableException.class, () -> service.pushIntent(id));

		assertEquals(2, lapi.alertBodies.size());
		AsBlockIntent saved = sql.findById(id, AsBlockIntent.class);
		assertEquals(AsBlockIntent.STATUS_FAILED, saved.getStatus());
		assertEquals("lapi_unavailable", saved.getLastError());
	}

	/** 4xx 只算那一段失敗，其餘網段照送 */
	@Test
	void plainHttpErrorDuringBanContinuesPush() {
		String id = intent();
		lapi.postAlertsStatus = 400;

		service(PASSWORD, THREE_CIDRS).pushIntent(id);

		assertEquals(3, lapi.alertBodies.size());
		AsBlockIntent saved = sql.findById(id, AsBlockIntent.class);
		assertEquals(AsBlockIntent.STATUS_FAILED, saved.getStatus());
		assertEquals("all_failed", saved.getLastError());
	}

	@Test
	void revokeStopsOnLapiServerError() {
		String id = intent();
		lapi.deleteStatus = 503;

		assertThrows(CrowdSecClient.LapiUnavailableException.class, () -> service(PASSWORD).revokeByReasonTag(TAG));

		assertEquals(1, lapi.deletes.size());
		assertEquals(AsBlockIntent.STATUS_CANDIDATE, sql.findById(id, AsBlockIntent.class).getStatus());
	}

	@Test
	void revokeByReasonTagDeletesByScenario() {
		String id = intent();

		int n = service(PASSWORD).revokeByReasonTag(TAG);

		assertEquals(2, n);
		assertEquals(List.of("/v1/decisions?scenario=" + TAG), lapi.deletes);
		assertEquals(AsBlockIntent.STATUS_REVOKED, sql.findById(id, AsBlockIntent.class).getStatus());
	}

	@Test
	void crowdSecConfiguredFollowsMachineCredentials() {
		assertTrue(service(PASSWORD).isCrowdSecConfigured());
		assertFalse(service("").isCrowdSecConfigured());
	}

	// ───────────── E-616（D-DA21）：推送一開始就留下 lastPushAt ─────────────

	private record Saved(String status, Long lastPushAt) {
	}

	private AsnBlockService serviceWith(CrowdSecClient client) {
		AsnBlockService service = service(PASSWORD);
		client.credentials = service.crowdSecClient.credentials;
		ReflectUtil.setFieldValue(service, "crowdSecClient", client);
		return service;
	}

	/** InMemorySqlHelper 存的是同一個物件參照，所以記下每次存檔當時的值，才分得出有沒有存 */
	@Test
	void pushStartSavesLastPushAtBeforeFirstBan() {
		List<Saved> saves = new ArrayList<>();
		sql = new InMemorySqlHelper() {
			@Override
			public void updateAllColumnById(Object object) {
				AsBlockIntent intent = (AsBlockIntent) object;
				saves.add(new Saved(intent.getStatus(), intent.getLastPushAt()));
				super.updateAllColumnById(object);
			}
		};
		List<Saved> savedBeforeFirstBan = new ArrayList<>();
		AtomicInteger bans = new AtomicInteger();
		AsnBlockService service = serviceWith(new CrowdSecClient() {
			@Override
			public void banRange(String cidr, String duration, String reason) {
				if (bans.getAndIncrement() == 0) {
					savedBeforeFirstBan.addAll(saves);
				}
				try {
					Thread.sleep(5);
				} catch (InterruptedException e) {
					throw new AssertionError(e);
				}
			}
		});

		service.pushIntent(intent());

		assertEquals(2, bans.get());
		assertEquals(1, savedBeforeFirstBan.size());
		Saved start = savedBeforeFirstBan.get(0);
		assertEquals(AsBlockIntent.STATUS_PENDING, start.status());
		assertNotNull(start.lastPushAt());
		Saved end = saves.get(saves.size() - 1);
		assertEquals(AsBlockIntent.STATUS_ACTIVE, end.status());
		assertTrue(end.lastPushAt() > start.lastPushAt(), start + " → " + end);
	}

	/** 推到一半程序中止：意圖停在 pending，LAPI 上已有封鎖，撤銷仍要呼叫 LAPI */
	@Test
	void interruptedPushStillRevokesThroughLapi() {
		String id = intent();
		Error killed = new Error("e616 process killed");
		AtomicInteger bans = new AtomicInteger();
		AsnBlockService service = serviceWith(new CrowdSecClient() {
			@Override
			public void banRange(String cidr, String duration, String reason) {
				if (bans.getAndIncrement() > 0) {
					throw killed;
				}
				super.banRange(cidr, duration, reason);
			}
		});

		assertSame(killed, assertThrows(Error.class, () -> service.pushIntent(id)));

		AsBlockIntent interrupted = sql.findById(id, AsBlockIntent.class);
		assertEquals(AsBlockIntent.STATUS_PENDING, interrupted.getStatus());
		assertEquals(1, lapi.alertBodies.size());
		assertNotNull(interrupted.getLastPushAt());

		AsnController controller = new AsnController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "asnBlockService", service);
		JsonResult result = controller.revokeIntent(id, null);

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(List.of("/v1/decisions?scenario=" + TAG), lapi.deletes);
		assertEquals(AsBlockIntent.STATUS_REVOKED, sql.findById(id, AsBlockIntent.class).getStatus());
	}

	// ───────────── E-616（D-DA21）：推送與撤銷同時進行 ─────────────

	private static final long TIMEOUT_SECONDS = 20;
	private static final String DELETE = "/v1/decisions?scenario=" + TAG;

	/**
	 * 像資料庫一樣，讀到的是當下的複本、updateById 只寫非 null 欄位；撤銷執行緒讀完後可以插入動作。
	 * 插入動作時不持有這個物件的鎖，所以推送執行緒不會被它擋住。
	 */
	private static class SnapshotSqlHelper extends InMemorySqlHelper {
		volatile Thread revoker;
		/** 撤銷執行緒第一次 findById（controller 讀意圖）之後執行 */
		volatile Runnable afterFindById;
		/** 撤銷執行緒第一次以 reasonTag 查完之後執行 */
		volatile Runnable afterFindByReasonTag;

		@SuppressWarnings("unchecked")
		private static <T> T copy(T row) {
			return row == null ? null : (T) BeanUtil.copyProperties(row, row.getClass());
		}

		@Override
		public synchronized String insertOrUpdate(Object object) {
			String id = super.insertOrUpdate(copy(object));
			ReflectUtil.setFieldValue(object, "id", id);
			return id;
		}

		@Override
		public synchronized void updateById(Object object) {
			Object row = super.findById((String) ReflectUtil.getFieldValue(object, "id"), object.getClass());
			BeanUtil.copyProperties(object, row, CopyOptions.create().ignoreNullValue());
		}

		@Override
		public <T> T findById(String id, Class<T> type) {
			T found;
			synchronized (this) {
				found = copy(super.findById(id, type));
			}
			if (Thread.currentThread() == revoker && afterFindById != null) {
				Runnable action = afterFindById;
				afterFindById = null;
				action.run();
			}
			return found;
		}

		@Override
		public synchronized <T> List<T> findAll(Sort sort, Class<T> type) {
			return super.findAll(sort, type).stream().map(SnapshotSqlHelper::copy).toList();
		}

		@Override
		public <T> List<T> findListByQuery(ConditionWrapper conditions, Sort sort, Class<T> type) {
			List<T> found = super.findListByQuery(conditions, sort, type);
			if (Thread.currentThread() == revoker && afterFindByReasonTag != null && type == AsBlockIntent.class) {
				Runnable action = afterFindByReasonTag;
				afterFindByReasonTag = null;
				action.run();
			}
			return found;
		}
	}

	/** 背景執行緒：結果或丟出的例外都留到 await 再交出來；逾時就讓測試失敗 */
	private static class Background<T> {
		private final CompletableFuture<T> result = new CompletableFuture<>();
		final Thread thread;

		Background(String name, Callable<T> body) {
			thread = new Thread(() -> {
				try {
					result.complete(body.call());
				} catch (Throwable e) {
					result.completeExceptionally(e);
				}
			}, name);
			thread.setDaemon(true);
		}

		Background<T> start() {
			thread.start();
			return this;
		}

		T await() {
			try {
				return result.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
			} catch (TimeoutException e) {
				throw new AssertionError(thread.getName() + " 逾時，狀態 " + thread.getState(), e);
			} catch (ExecutionException e) {
				throw new AssertionError(thread.getName() + " 丟出例外", e.getCause());
			} catch (InterruptedException e) {
				throw new AssertionError(e);
			}
		}
	}

	private static void awaitLatch(CountDownLatch latch, String what) {
		try {
			assertTrue(latch.await(TIMEOUT_SECONDS, TimeUnit.SECONDS), what + " 逾時");
		} catch (InterruptedException e) {
			throw new AssertionError(e);
		}
	}

	/** 等到推送執行緒結束，或正被 owner 持有的 monitor 擋住 */
	private static void awaitFinishedOrBlockedBy(Thread pusher, Thread owner) {
		ThreadMXBean threads = ManagementFactory.getThreadMXBean();
		long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(TIMEOUT_SECONDS);
		while (pusher.isAlive()) {
			ThreadInfo info = threads.getThreadInfo(pusher.getId());
			if (info != null && info.getLockOwnerId() == owner.getId()) {
				return;
			}
			if (System.nanoTime() - deadline > 0) {
				throw new AssertionError("推送執行緒沒有結束，也沒有被撤銷執行緒擋住：" + info);
			}
			Thread.onSpinWait();
		}
	}

	private static final Error PUSH_KILLED = new Error("e616 push killed");

	/** 第一筆封鎖送進 LAPI 之後執行 afterFirstBan */
	private static CrowdSecClient afterFirstBan(Runnable afterFirstBan) {
		AtomicInteger bans = new AtomicInteger();
		return new CrowdSecClient() {
			@Override
			public void banRange(String cidr, String duration, String reason) {
				super.banRange(cidr, duration, reason);
				if (bans.getAndIncrement() == 0) {
					afterFirstBan.run();
				}
			}
		};
	}

	private static CrowdSecClient killedAfterFirstBan() {
		return afterFirstBan(() -> {
			throw PUSH_KILLED;
		});
	}

	private AsnController controller(AsnBlockService service) {
		AsnController controller = new AsnController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "asnBlockService", service);
		return controller;
	}

	/** 推送到結束；killed 為 true 時要剛好因 PUSH_KILLED 中止 */
	private static Background<Void> pusher(AsnBlockService service, String id, boolean killed) {
		return new Background<>("e616-pusher", () -> {
			if (killed) {
				assertSame(PUSH_KILLED, assertThrows(Error.class, () -> service.pushIntent(id)));
			} else {
				service.pushIntent(id);
			}
			return null;
		});
	}

	private static Background<JsonResult> revoker(SnapshotSqlHelper db, AsnController controller, String id) {
		Background<JsonResult> revoker = new Background<>("e616-revoker", () -> controller.revokeIntent(id, null));
		db.revoker = revoker.thread;
		return revoker;
	}

	private AsBlockIntent saved(String id) {
		return sql.findById(id, AsBlockIntent.class);
	}

	private void assertRevokedThroughLapi(String id, JsonResult result) {
		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(List.of(DELETE), lapi.deletes);
		assertEquals(AsBlockIntent.STATUS_REVOKED, saved(id).getStatus());
	}

	/** 撤銷查完、還沒寫回時開始推送：推送留下的狀態不能被蓋成 revoked，否則封鎖留在 LAPI 又清不掉 */
	private void pushStartsBetweenRevokeReadAndWrite(AsnBlockService service, boolean killed) {
		SnapshotSqlHelper db = (SnapshotSqlHelper) sql;
		String id = intent();
		AsnController controller = controller(service);
		Background<Void> pusher = pusher(service, id, killed);
		Background<JsonResult> revoker = revoker(db, controller, id);
		db.afterFindByReasonTag = () -> {
			pusher.start();
			awaitFinishedOrBlockedBy(pusher.thread, revoker.thread);
		};

		JsonResult first = revoker.start().await();
		pusher.await();

		assertTrue(first.isSuccess(), first.getMsg());
		assertEquals(0, first.getObj());
		assertTrue(lapi.deletes.isEmpty(), lapi.deletes.toString());
		assertEquals(killed ? 1 : 2, lapi.alertBodies.size());
		assertEquals(killed ? AsBlockIntent.STATUS_PENDING : AsBlockIntent.STATUS_ACTIVE, saved(id).getStatus());
		assertNotNull(saved(id).getLastPushAt());

		assertRevokedThroughLapi(id, controller.revokeIntent(id, null));
	}

	@Test
	void pushStartedDuringLocalRevokeStaysActive() {
		sql = new SnapshotSqlHelper();
		pushStartsBetweenRevokeReadAndWrite(service(PASSWORD), false);
	}

	@Test
	void killedPushStartedDuringLocalRevokeStaysPending() {
		sql = new SnapshotSqlHelper();
		pushStartsBetweenRevokeReadAndWrite(serviceWith(killedAfterFirstBan()), true);
	}

	/** controller 讀到還沒推送的意圖之後推送才跑完：要看當下的狀態，這一次就呼叫 LAPI */
	private void pushEndsAfterControllerRead(AsnBlockService service, boolean killed) {
		SnapshotSqlHelper db = (SnapshotSqlHelper) sql;
		String id = intent();
		Background<Void> pusher = pusher(service, id, killed);
		Background<JsonResult> revoker = revoker(db, controller(service), id);
		db.afterFindById = () -> pusher.start().await();

		JsonResult result = revoker.start().await();

		assertEquals(killed ? 1 : 2, lapi.alertBodies.size());
		assertRevokedThroughLapi(id, result);
	}

	@Test
	void pushFinishedAfterControllerReadRevokesThroughLapi() {
		sql = new SnapshotSqlHelper();
		pushEndsAfterControllerRead(service(PASSWORD), false);
	}

	@Test
	void pushKilledAfterControllerReadRevokesThroughLapi() {
		sql = new SnapshotSqlHelper();
		pushEndsAfterControllerRead(serviceWith(killedAfterFirstBan()), true);
	}

	/** 推送卡住時撤銷照樣完成：鎖內不能抓網段，也不能呼叫 LAPI */
	private void revokeWhilePushIsStuck(AsnBlockService service, CountDownLatch stuck, CountDownLatch release, int bans) {
		SnapshotSqlHelper db = (SnapshotSqlHelper) sql;
		String id = intent();
		Background<Void> pusher = pusher(service, id, false).start();
		try {
			awaitLatch(stuck, "推送卡住");

			JsonResult result = revoker(db, controller(service), id).start().await();

			assertEquals(1, release.getCount());
			assertTrue(pusher.thread.isAlive());
			assertEquals(bans, lapi.alertBodies.size());
			assertRevokedThroughLapi(id, result);
		} finally {
			release.countDown();
		}
		pusher.await();
	}

	@Test
	void revokeDoesNotWaitForPrefixFetch() {
		sql = new SnapshotSqlHelper();
		CountDownLatch stuck = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		AsnBlockService service = service(PASSWORD, List.of("198.51.100.0/24"), () -> {
			stuck.countDown();
			awaitLatch(release, "放行抓網段");
		});
		revokeWhilePushIsStuck(service, stuck, release, 0);
	}

	@Test
	void revokeDoesNotWaitForFirstBan() {
		sql = new SnapshotSqlHelper();
		CountDownLatch stuck = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		AsnBlockService service = serviceWith(afterFirstBan(() -> {
			stuck.countDown();
			awaitLatch(release, "放行第一筆封鎖");
		}));
		revokeWhilePushIsStuck(service, stuck, release, 1);
	}

	// ───────────── E-616（D-DA21）：LAPI 刪完、標 revoked 之前的新推送 ─────────────

	/** 記得目前有效的封鎖：ban 加入，DELETE 當下清掉符合的；清完、回應前可以插入動作 */
	private static class LiveBansClient extends CrowdSecClient {
		private record Ban(String cidr, String reason) {
		}

		final Set<Ban> live = ConcurrentHashMap.newKeySet();
		/** 下一次 DELETE 清完、回應前執行一次 */
		volatile Runnable afterDelete;
		/** 為 true 時，下一筆封鎖生效後推送就中止 */
		volatile boolean killAfterBan;

		@Override
		public void banRange(String cidr, String duration, String reason) {
			super.banRange(cidr, duration, reason);
			live.add(new Ban(cidr, reason));
			if (killAfterBan) {
				throw PUSH_KILLED;
			}
		}

		@Override
		public int deleteDecisionsByReasonEquals(String reason) {
			int n = super.deleteDecisionsByReasonEquals(reason);
			live.removeIf(ban -> ban.reason().equals(reason));
			runAfterDelete();
			return n;
		}

		/** 依前綴刪除在真實 LAPI 是先列名單再逐筆刪；這裡只模擬結果，不經 FakeLapi */
		@Override
		public int deleteDecisionsByReasonPrefix(String reasonPrefix) {
			List<Ban> deleted = live.stream().filter(ban -> ban.reason().startsWith(reasonPrefix)).toList();
			deleted.forEach(live::remove);
			runAfterDelete();
			return deleted.size();
		}

		private void runAfterDelete() {
			Runnable action = afterDelete;
			afterDelete = null;
			if (action != null) {
				action.run();
			}
		}
	}

	private interface Revocation {
		void run(AsnBlockService service, String id);
	}

	/**
	 * DELETE 已清掉舊封鎖、還沒回應時，同一筆又推送（跑完或中止），撤銷回來照樣標成 revoked。
	 * 這時 LAPI 上有新的封鎖，所以再以 id 撤銷一次要呼叫 LAPI，把剩下的清掉。
	 */
	private void pushBetweenLapiDeleteAndMark(Revocation revocation, boolean killed) {
		sql = new SnapshotSqlHelper();
		LiveBansClient client = new LiveBansClient();
		AsnBlockService service = serviceWith(client);
		String id = intent();
		service.pushIntent(id);
		assertEquals(2, client.live.size());

		CountDownLatch deleted = new CountDownLatch(1);
		CountDownLatch pushEnded = new CountDownLatch(1);
		client.killAfterBan = killed;
		client.afterDelete = () -> {
			assertTrue(client.live.isEmpty());
			deleted.countDown();
			awaitLatch(pushEnded, "推送結束");
		};
		Background<Void> pusher = new Background<Void>("e616-pusher", () -> {
			try {
				awaitLatch(deleted, "DELETE 清完");
				if (killed) {
					assertSame(PUSH_KILLED, assertThrows(Error.class, () -> service.pushIntent(id)));
				} else {
					service.pushIntent(id);
				}
			} finally {
				pushEnded.countDown();
			}
			return null;
		}).start();
		new Background<Void>("e616-revoker", () -> {
			revocation.run(service, id);
			return null;
		}).start().await();
		pusher.await();

		// 新的封鎖還在，狀態卻是 revoked
		assertEquals(killed ? 1 : 2, client.live.size());
		assertEquals(AsBlockIntent.STATUS_REVOKED, saved(id).getStatus());
		assertNotNull(saved(id).getLastPushAt());

		lapi.deletes.clear();
		assertRevokedThroughLapi(id, controller(service).revokeIntent(id, null));
		assertTrue(client.live.isEmpty(), client.live.toString());
	}

	private void revokeById(AsnBlockService service, String id) {
		JsonResult result = controller(service).revokeIntent(id, null);
		assertTrue(result.isSuccess(), result.getMsg());
	}

	@Test
	void pushFinishedBeforeRevokeMarksCanBeRevokedAgain() {
		pushBetweenLapiDeleteAndMark(this::revokeById, false);
	}

	@Test
	void pushKilledBeforeRevokeMarksCanBeRevokedAgain() {
		pushBetweenLapiDeleteAndMark(this::revokeById, true);
	}

	@Test
	void pushFinishedBeforeRevokeAllMarksCanBeRevokedAgain() {
		pushBetweenLapiDeleteAndMark((service, id) -> service.revokeAllWebuiAsnBans(), false);
	}

	@Test
	void pushKilledBeforeRevokeAllMarksCanBeRevokedAgain() {
		pushBetweenLapiDeleteAndMark((service, id) -> service.revokeAllWebuiAsnBans(), true);
	}

	/** 一筆 revoked（lastPushAt 如參數）加上同 ASN 重新加入、沒推送過的 pending；以 pending 的 id 撤銷 */
	private void revokeReAdded(String machinePassword, Long revokedLastPushAt, List<String> expectedDeletes) {
		AsBlockIntent old = saved(intent());
		old.setStatus(AsBlockIntent.STATUS_REVOKED);
		old.setLastPushAt(revokedLastPushAt);
		sql.updateAllColumnById(old);
		AsBlockIntent added = saved(intent());
		added.setStatus(AsBlockIntent.STATUS_PENDING);
		sql.updateAllColumnById(added);
		assertNull(added.getLastPushAt());

		JsonResult result = controller(service(machinePassword)).revokeIntent(added.getId(), null);

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(expectedDeletes, lapi.deletes);
		assertEquals(expectedDeletes.isEmpty() ? 0 : 1, lapi.loginAttempts.get());
		assertEquals(List.of(AsBlockIntent.STATUS_REVOKED, AsBlockIntent.STATUS_REVOKED),
				sql.findAll(AsBlockIntent.class).stream().map(AsBlockIntent::getStatus).toList());
	}

	/** CrowdSec 已移除設定：加錯的仍要撤得掉，不能被以前推送過的那筆擋住 */
	@Test
	void reAddedAfterPushedRevokedIsRevokedLocallyWithoutCrowdSec() {
		revokeReAdded("", 1000L, List.of());
	}

	@Test
	void reAddedAfterPushedRevokedIsRevokedThroughLapi() {
		revokeReAdded(PASSWORD, 1000L, List.of(DELETE));
	}

	@Test
	void reAddedAfterNeverPushedRevokedSkipsLapi() {
		revokeReAdded(PASSWORD, null, List.of());
	}
}
