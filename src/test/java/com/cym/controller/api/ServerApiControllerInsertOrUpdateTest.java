package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-528：對外 API 存反向代理時，TCP/UDP 必須指向存在且類型為 TCP/UDP 的負載均衡（以合併後的結果判斷）。 */
class ServerApiControllerInsertOrUpdateTest {
	private InMemorySqlHelper sql;
	private ServerApiController controller;
	private MessageUtils m;

	@BeforeEach
	void setUp() {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		ServerService servers = new ServerService();
		ReflectUtil.setFieldValue(servers, "sqlHelper", sql);
		controller = new ServerApiController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "serverService", servers);
	}

	@Test
	void tcpWithEmptyUpstreamIsRejectedAndNothingIsWritten() {
		assertRejectedInsert(request(null, "2222", 1, ""));
		assertRejectedInsert(request(null, "2222", 1, null));
	}

	@Test
	void tcpPointingAtMissingUpstreamIsRejected() {
		assertRejectedInsert(request(null, "2222", 1, "no-such-id"));
	}

	@Test
	void tcpPointingAtHttpUpstreamIsRejected() {
		assertRejectedInsert(request(null, "2222", 1, upstream("web", 0)));
	}

	@Test
	void udpWithoutUpstreamIsRejectedToo() {
		assertRejectedInsert(request(null, "5353", 2, null));
	}

	@Test
	void tcpPointingAtStreamUpstreamIsInserted() {
		String streamUpstream = upstream("ssh", 1);

		JsonResult<?> result = controller.insertOrUpdate(request(null, "2222", 1, streamUpstream));

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals(1L, sql.findAllCount(Server.class));
	}

	@Test
	void switchingAnHttpServerToTcpWithOnlyIdAndProxyTypeIsRejected() {
		String id = sql.insertOrUpdate(request(null, "80", 0, null));

		JsonResult<?> result = controller.insertOrUpdate(request(id, null, 1, null));

		assertNoTcpUpstream(result);
		assertEquals(0, sql.findById(id, Server.class).getProxyType());
	}

	@Test
	void switchingAnHttpServerToTcpIsRejectedWhenItsStoredUpstreamIsAnHttpOne() {
		// HTTP server 的 proxyUpstreamId 可能留著表單殘值（指向 HTTP 類型負載均衡），補上既有值後仍要被擋
		String id = sql.insertOrUpdate(request(null, "80", 0, upstream("web", 0)));

		assertNoTcpUpstream(controller.insertOrUpdate(request(id, null, 1, null)));
		assertEquals(0, sql.findById(id, Server.class).getProxyType());
	}

	@Test
	void clearingTheUpstreamOfATcpServerIsRejected() {
		String streamUpstream = upstream("ssh", 1);
		String id = sql.insertOrUpdate(request(null, "2222", 1, streamUpstream));

		assertNoTcpUpstream(controller.insertOrUpdate(request(id, null, null, "")));
		assertEquals(streamUpstream, sql.findById(id, Server.class).getProxyUpstreamId());
	}

	@Test
	void updatingOnlyTheDescriptionOfAValidTcpServerSucceedsAndKeepsOtherFields() {
		String streamUpstream = upstream("ssh", 1);
		String id = sql.insertOrUpdate(request(null, "2222", 1, streamUpstream));
		Server update = new Server();
		update.setId(id);
		update.setDescr("ssh jump host");

		JsonResult<?> result = controller.insertOrUpdate(update);

		assertTrue(result.isSuccess(), result.getMsg());
		Server saved = sql.findById(id, Server.class);
		assertEquals("ssh jump host", saved.getDescr());
		assertEquals("2222", saved.getListen());
		assertEquals(1, saved.getProxyType());
		assertEquals(streamUpstream, saved.getProxyUpstreamId());
		assertEquals(1L, sql.findAllCount(Server.class));
	}

	@Test
	void httpServerIsInsertedAndUpdatedWithoutAnyUpstreamCheck() {
		JsonResult<?> inserted = controller.insertOrUpdate(request(null, "80", 0, null));
		assertTrue(inserted.isSuccess(), inserted.getMsg());
		String id = ((Server) inserted.getObj()).getId();
		assertNotNull(id);

		// 帶著不存在的 proxyUpstreamId（表單殘值）也不檢查
		JsonResult<?> updated = controller.insertOrUpdate(request(id, "8080", 0, "no-such-id"));

		assertTrue(updated.isSuccess(), updated.getMsg());
		assertEquals("8080", sql.findById(id, Server.class).getListen());
	}

	@Test
	void serverWithoutProxyTypeIsTreatedAsHttp() {
		// 沒帶 proxyType 的新增由 @InitValue 補成 0（HTTP），行為與修正前相同
		JsonResult<?> result = controller.insertOrUpdate(request(null, "80", null, null));

		assertTrue(result.isSuccess(), result.getMsg());
	}

	@Test
	void newServerWithoutListenIsStillRejected() {
		JsonResult<?> result = controller.insertOrUpdate(request(null, null, 0, null));

		assertFalse(result.isSuccess());
		assertEquals("listen" + m.get("apiStr.notFill"), result.getMsg());
		assertEquals(0L, sql.findAllCount(Server.class));
	}

	@Test
	void blankingTheListenOfAnExistingServerIsRejected() {
		String id = sql.insertOrUpdate(request(null, "80", 0, null));

		JsonResult<?> result = controller.insertOrUpdate(request(id, "", null, null));

		assertFalse(result.isSuccess());
		assertEquals("80", sql.findById(id, Server.class).getListen());
	}

	@Test
	void newServerWithAnInvalidProxyTypeIsRejectedEvenWithAStreamUpstream() {
		// E-529：ConfService 只產生 proxyType 0、1、2；3 或負數存進去會被靜默略過
		String streamUpstream = upstream("ssh", 1);

		for (int proxyType : new int[] { 3, -1, 99 }) {
			JsonResult<?> result = controller.insertOrUpdate(request(null, "2222", proxyType, streamUpstream));

			assertInvalidProxyType(result);
		}
		assertEquals(0L, sql.findAllCount(Server.class));
	}

	@Test
	void changingAnExistingServerToAnInvalidProxyTypeIsRejected() {
		String streamUpstream = upstream("ssh", 1);
		String id = sql.insertOrUpdate(request(null, "2222", 1, streamUpstream));

		assertInvalidProxyType(controller.insertOrUpdate(request(id, null, 3, null)));
		assertEquals(1, sql.findById(id, Server.class).getProxyType());
	}

	@Test
	void udpPointingAtStreamUpstreamIsInserted() {
		JsonResult<?> result = controller.insertOrUpdate(request(null, "5353", 2, upstream("dns", 1)));

		assertTrue(result.isSuccess(), result.getMsg());
	}

	private void assertInvalidProxyType(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("serverStr.invalidProxyType"), result.getMsg());
	}

	private void assertRejectedInsert(Server request) {
		assertNoTcpUpstream(controller.insertOrUpdate(request));
		assertEquals(0L, sql.findAllCount(Server.class));
	}

	private void assertNoTcpUpstream(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("serverStr.noTcpUpstream"), result.getMsg());
	}

	private String upstream(String name, int proxyType) {
		Upstream upstream = new Upstream();
		upstream.setName(name);
		upstream.setProxyType(proxyType);
		return sql.insertOrUpdate(upstream);
	}

	private static Server request(String id, String listen, Integer proxyType, String proxyUpstreamId) {
		Server server = new Server();
		server.setId(id);
		server.setListen(listen);
		server.setProxyType(proxyType);
		server.setProxyUpstreamId(proxyUpstreamId);
		return server;
	}
}
