package com.cym.task;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.InetSocketAddress;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.LongSupplier;

import org.junit.jupiter.api.Test;
import org.noear.solon.scheduling.annotation.Scheduled;

import com.cym.model.Credit;
import com.cym.model.Remote;
import com.cym.service.CreditService;
import com.cym.service.RemoteService;
import com.cym.testsupport.InMemorySqlHelper;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

/** 每日清除過期的 creditKey；每小時換新節點的 creditKey。 */
class ScheduleTaskCreditTest {
	private static final long T = 1767225600000L;

	@Test
	void dailyCleanupDeletesExpired() {
		InMemorySqlHelper db = new InMemorySqlHelper();
		CreditService credits = new CreditService();
		ReflectUtil.setFieldValue(credits, "sqlHelper", db);
		ReflectUtil.setFieldValue(credits, "clock", (LongSupplier) () -> T);
		ScheduleTask task = new ScheduleTask();
		task.creditService = credits;
		save(db, "expired", T - 1);
		save(db, "valid", T + 1);

		task.cleanupExpiredCredits();

		assertEquals(List.of("valid"), db.findAll(Credit.class).stream().map(Credit::getKey).toList());
	}

	@Test
	void cleanupCronIs0350() throws Exception {
		assertEquals("0 50 3 * * ?",
				ScheduleTask.class.getMethod("cleanupExpiredCredits").getAnnotation(Scheduled.class).cron());
	}

	@Test
	void skipCreditRenewSendsNothing() throws Exception {
		InMemorySqlHelper db = new InMemorySqlHelper();
		assertEquals(0, requestsOfHourlyRenew(db, true));
		Remote remote = db.findAll(Remote.class).get(0);
		assertEquals("k1", remote.getCreditKey());
		assertNull(remote.getCreditRenewTime());
	}

	@Test
	void defaultRenewSendsRequest() throws Exception {
		assertEquals(1, requestsOfHourlyRenew(new InMemorySqlHelper(), null));
		assertEquals(1, requestsOfHourlyRenew(new InMemorySqlHelper(), false));
	}

	@Test
	void renewCronIsMinute17() throws Exception {
		assertEquals("0 17 * * * ?",
				ScheduleTask.class.getMethod("renewCreditKeys").getAnnotation(Scheduled.class).cron());
	}

	@Test
	void renewWaitsForTheUpgrade() throws Exception {
		assertEquals(0, requestsOfHourlyRenew(new InMemorySqlHelper(), false, true));
		assertEquals(1, requestsOfHourlyRenew(new InMemorySqlHelper(), false, false));
	}

	private static int requestsOfHourlyRenew(InMemorySqlHelper db, Boolean skip) throws Exception {
		return requestsOfHourlyRenew(db, skip, false);
	}

	/** 登記一個還沒換過 key 的節點，執行一次每小時任務，回傳節點收到的請求數 */
	private static int requestsOfHourlyRenew(InMemorySqlHelper db, Boolean skip, boolean upgrading) throws Exception {
		AtomicInteger requests = new AtomicInteger();
		HttpServer node = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		node.createContext("/", exchange -> {
			try (exchange) {
				requests.incrementAndGet();
				exchange.sendResponseHeaders(404, -1);
			}
		});
		node.start();
		try {
			Remote remote = new Remote();
			remote.setProtocol("http");
			remote.setIp("127.0.0.1");
			remote.setPort(node.getAddress().getPort());
			remote.setCreditKey("k1");
			db.insertOrUpdate(remote);
			RemoteService service = new RemoteService();
			ReflectUtil.setFieldValue(service, "sqlHelper", db);
			ScheduleTask task = new ScheduleTask();
			task.remoteService = service;
			task.skipCreditRenew = skip;
			task.upgradeLock.setRunning(upgrading);

			task.renewCreditKeys();
			task.upgradeLock.setRunning(false);
			assertTrue(task.upgradeLock.awaitIdle(Duration.ZERO));
		} finally {
			node.stop(0);
		}
		return requests.get();
	}

	private static void save(InMemorySqlHelper db, String key, long expireTime) {
		Credit credit = new Credit();
		credit.setKey(key);
		credit.setExpireTime(expireTime);
		db.insertOrUpdate(credit);
	}
}
