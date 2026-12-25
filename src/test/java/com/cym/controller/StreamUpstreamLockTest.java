package com.cym.controller;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import com.cym.controller.adminPage.ServerController;
import com.cym.controller.adminPage.UpstreamController;
import com.cym.controller.api.ServerApiController;
import com.cym.controller.api.UpstreamApiController;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/**
 * E-530：「反向代理存檔」與「負載均衡改類型／刪除」的檢查與寫入要在同一把鎖內。
 * 做法：讓先發的請求在「檢查剛讀完、還沒寫入」時停住，這段時間放另一個請求進來。
 * 沒有鎖時後發的請求會在這個空檔完成，兩邊都成功；有鎖時後發的請求要等先發的寫完，看到的是寫入後的資料而被拒絕。
 */
@Timeout(20)
class StreamUpstreamLockTest {
	/** 先發請求停在檢查與寫入之間的時間上限；沒有鎖時後發請求遠早於此完成。 */
	private static final long GAP_MILLIS = 400;

	private PausingSqlHelper sql;
	private UpstreamApiController upstreamApi;
	private UpstreamController upstreamAdmin;
	private ServerApiController serverApi;
	private ServerController serverAdmin;

	/** 指定執行緒第一次讀完指定資料表後，停到另一個請求結束（或逾時）為止。 */
	static class PausingSqlHelper extends PartialUpdateSqlHelper {
		volatile Thread pausedThread;
		volatile Class<?> pausedAfterReading;
		final CountDownLatch reachedGap = new CountDownLatch(1);
		final CountDownLatch otherFinished = new CountDownLatch(1);

		@Override
		public <T> T findById(String id, Class<T> type) {
			T found = super.findById(id, type);
			pauseIfNeeded(type);
			return found;
		}

		@Override
		public <T> List<T> findListByQuery(ConditionWrapper conditions, Sort sort, Class<T> type) {
			List<T> found = super.findListByQuery(conditions, sort, type);
			pauseIfNeeded(type);
			return found;
		}

		private void pauseIfNeeded(Class<?> type) {
			if (Thread.currentThread() != pausedThread || type != pausedAfterReading) {
				return;
			}
			pausedThread = null;
			reachedGap.countDown();
			try {
				otherFinished.await(GAP_MILLIS, TimeUnit.MILLISECONDS);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			}
		}
	}

	@BeforeEach
	void setUp() {
		sql = new PausingSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		MessageUtils m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		UpstreamService upstreams = new UpstreamService();
		ReflectUtil.setFieldValue(upstreams, "sqlHelper", sql);
		// 後台 TCP/UDP 存檔的參數／location 清理與這裡無關，只保留寫入反向代理本身
		ServerService servers = new ServerService() {
			@Override public void addOverTcp(Server server, String serverParamJson) { sql.insertOrUpdate(server); }
		};
		ReflectUtil.setFieldValue(servers, "sqlHelper", sql);

		upstreamApi = new UpstreamApiController();
		upstreamAdmin = new UpstreamController();
		serverApi = new ServerApiController();
		serverAdmin = new ServerController();
		for (Object controller : new Object[] { upstreamApi, upstreamAdmin, serverApi, serverAdmin }) {
			ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
			ReflectUtil.setFieldValue(controller, "m", m);
		}
		ReflectUtil.setFieldValue(upstreamApi, "upstreamService", upstreams);
		ReflectUtil.setFieldValue(upstreamAdmin, "upstreamService", upstreams);
		ReflectUtil.setFieldValue(serverApi, "serverService", servers);
		ReflectUtil.setFieldValue(serverAdmin, "serverService", servers);
	}

	// ---- 負載均衡先檢查（讀 Server），反向代理趁空檔存檔 ----

	@Test
	void apiTypeChangeAndConcurrentApiServerSaveCannotBothSucceed() throws Exception {
		String id = upstream("legacy");

		race(Server.class, () -> upstreamApi.insertOrUpdate(upstreamRequest(id, 0)), () -> serverApi.insertOrUpdate(tcpServer(id)));

		assertNoDanglingStreamServer();
	}

	@Test
	void adminAddOverTypeChangeAndConcurrentAdminServerSaveCannotBothSucceed() throws Exception {
		String id = upstream("legacy");

		race(Server.class, () -> upstreamAdmin.addOver(JSONUtil.toJsonStr(upstreamRequest(id, 0)), "[]", "[]"),
				() -> serverAdmin.addOver(JSONUtil.toJsonStr(tcpServer(id)), "[]", "[]"));

		assertNoDanglingStreamServer();
	}

	@Test
	void adminSaveBlockTypeChangeAndConcurrentServerSaveCannotBothSucceed() throws Exception {
		String id = upstream("block");

		race(Server.class, () -> upstreamAdmin.saveBlock(id, "ssh", 0, "server 127.0.0.1:22;", false), () -> serverApi.insertOrUpdate(tcpServer(id)));

		assertNoDanglingStreamServer();
	}

	@Test
	void adminDeleteAndConcurrentServerSaveCannotBothSucceed() throws Exception {
		String id = upstream("legacy");

		race(Server.class, () -> upstreamAdmin.del(id), () -> serverApi.insertOrUpdate(tcpServer(id)));

		assertNoDanglingStreamServer();
	}

	@Test
	void apiDeleteAndConcurrentServerSaveCannotBothSucceed() throws Exception {
		String id = upstream("legacy");

		race(Server.class, () -> upstreamApi.delete(id), () -> serverAdmin.addOver(JSONUtil.toJsonStr(tcpServer(id)), "[]", "[]"));

		assertNoDanglingStreamServer();
	}

	// ---- 反向代理先檢查（讀 Upstream），負載均衡趁空檔改類型／刪除 ----

	@Test
	void apiServerSaveAndConcurrentTypeChangeCannotBothSucceed() throws Exception {
		String id = upstream("legacy");

		race(Upstream.class, () -> serverApi.insertOrUpdate(tcpServer(id)), () -> upstreamApi.insertOrUpdate(upstreamRequest(id, 0)));

		assertNoDanglingStreamServer();
	}

	@Test
	void adminServerSaveAndConcurrentDeleteCannotBothSucceed() throws Exception {
		String id = upstream("legacy");

		race(Upstream.class, () -> serverAdmin.addOver(JSONUtil.toJsonStr(tcpServer(id)), "[]", "[]"), () -> upstreamApi.delete(id));

		assertNoDanglingStreamServer();
	}

	// ---- E-612：新增節點先檢查（讀 Upstream），刪除 upstream 趁空檔進來 ----

	@Test
	void apiNodeSaveAndConcurrentDeleteLeaveNoOrphanNode() throws Exception {
		String id = upstream("legacy");

		RaceResults results = runConcurrently(Upstream.class, () -> upstreamApi.insertOrUpdateServer(node(id)), () -> upstreamApi.delete(id));

		// 刪除等節點寫完才執行，會連同節點一起刪掉，所以兩個請求都成功
		assertTrue(results.first().isSuccess(), results.first().getMsg());
		assertTrue(results.second().isSuccess(), results.second().getMsg());
		assertNull(sql.findById(id, Upstream.class), "upstream should be deleted");
		assertEquals(0, sql.findAll(UpstreamServer.class).stream().filter(node -> id.equals(node.getUpstreamId())).count(), "orphan nodes left behind");
	}

	/** first 在讀完 pausedAfterReading 之後停住，這時才放 second 進來；兩者恰好一個成功。 */
	private void race(Class<?> pausedAfterReading, Supplier<JsonResult<?>> first, Supplier<JsonResult<?>> second) throws Exception {
		RaceResults results = runConcurrently(pausedAfterReading, first, second);

		assertTrue(results.first().isSuccess(), "the request that checked first should win: " + results.first().getMsg());
		assertFalse(results.second().isSuccess(), "the later request must see the first one's write and be refused");
	}

	private record RaceResults(JsonResult<?> first, JsonResult<?> second) {
	}

	/** 只負責執行緒編排：first 讀完 pausedAfterReading 之後停住才放 second 進來；成敗由呼叫端斷言。 */
	private RaceResults runConcurrently(Class<?> pausedAfterReading, Supplier<JsonResult<?>> first, Supplier<JsonResult<?>> second) throws Exception {
		AtomicReference<JsonResult<?>> firstResult = new AtomicReference<>();
		AtomicReference<JsonResult<?>> secondResult = new AtomicReference<>();
		Thread firstThread = new Thread(() -> firstResult.set(first.get()), "first");
		Thread secondThread = new Thread(() -> {
			try {
				secondResult.set(second.get());
			} finally {
				sql.otherFinished.countDown();
			}
		}, "second");
		sql.pausedAfterReading = pausedAfterReading;
		sql.pausedThread = firstThread;

		firstThread.start();
		assertTrue(sql.reachedGap.await(5, TimeUnit.SECONDS), "first request never reached its check");
		secondThread.start();
		firstThread.join();
		secondThread.join();

		assertNotNull(firstResult.get());
		assertNotNull(secondResult.get());
		return new RaceResults(firstResult.get(), secondResult.get());
	}

	/** 不變量：每一筆 TCP/UDP 反向代理都指向存在且類型為 TCP/UDP 的負載均衡。 */
	private void assertNoDanglingStreamServer() {
		for (Server server : sql.findAll(Server.class)) {
			if (server.getProxyType() == null || server.getProxyType() == 0) {
				continue;
			}
			Upstream upstream = sql.findById(server.getProxyUpstreamId(), Upstream.class);
			assertNotNull(upstream, "stream server points at a deleted upstream");
			assertEquals(1, upstream.getProxyType(), "stream server points at an HTTP upstream");
		}
	}

	private String upstream(String configMode) {
		Upstream upstream = new Upstream();
		upstream.setName("ssh");
		upstream.setProxyType(1);
		upstream.setConfigMode(configMode);
		if ("block".equals(configMode)) {
			upstream.setRawContent("server 127.0.0.1:1;");
		}
		return sql.insertOrUpdate(upstream);
	}

	private static Upstream upstreamRequest(String id, int proxyType) {
		Upstream upstream = new Upstream();
		upstream.setId(id);
		upstream.setName("ssh");
		upstream.setProxyType(proxyType);
		return upstream;
	}

	private static UpstreamServer node(String upstreamId) {
		UpstreamServer node = new UpstreamServer();
		node.setUpstreamId(upstreamId);
		node.setServer("10.0.0.1");
		node.setPort(8080);
		return node;
	}

	private static Server tcpServer(String upstreamId) {
		Server server = new Server();
		server.setListen("2222");
		server.setProxyType(1);
		server.setProxyUpstreamId(upstreamId);
		return server;
	}
}
