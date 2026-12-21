package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Location;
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

	// ---- E-628：欄位規則 ----

	@Test
	void rejectsInvalidSentServerName() {
		Server existing = request(null, "80", 0, null);
		existing.setServerName("keep.test");
		String id = sql.insertOrUpdate(existing);
		Server update = new Server();
		update.setId(id);
		update.setServerName("a; b");

		JsonResult<?> result = controller.insertOrUpdate(update);

		assertInvalidField(result, "serverName");
		assertEquals("keep.test", sql.findById(id, Server.class).getServerName());
	}

	@Test
	void partialUpdateSkipsStoredInvalidFields() {
		Server bad = request(null, "a;b:80", 0, null);
		bad.setServerName("a; b");
		String id = sql.insertOrUpdate(bad);
		Server update = new Server();
		update.setId(id);
		update.setDescr("x");

		JsonResult<?> result = controller.insertOrUpdate(update);

		assertTrue(result.isSuccess(), result.getMsg());
		Server saved = sql.findById(id, Server.class);
		assertEquals("a; b", saved.getServerName());
		assertEquals("a;b:80", saved.getListen());
		assertEquals("x", saved.getDescr());
	}

	@Test
	void storesNormalizedServerName() {
		Server insert = request(null, "80", 0, null);
		insert.setServerName(" a.test  b.test");
		JsonResult<?> inserted = controller.insertOrUpdate(insert);
		assertTrue(inserted.isSuccess(), inserted.getMsg());
		String insertedId = ((Server) inserted.getObj()).getId();
		assertEquals("a.test b.test", sql.findById(insertedId, Server.class).getServerName());

		String id = sql.insertOrUpdate(request(null, "81", 0, null));
		Server update = new Server();
		update.setId(id);
		update.setServerName(" a.test  b.test");
		JsonResult<?> updated = controller.insertOrUpdate(update);
		assertTrue(updated.isSuccess(), updated.getMsg());
		assertEquals("a.test b.test", sql.findById(id, Server.class).getServerName());
	}

	@Test
	void rejectsInvalidListenHostInRequest() {
		String id = sql.insertOrUpdate(request(null, "80", 0, null));
		Server update = new Server();
		update.setId(id);
		update.setListen("a;b:80");
		assertInvalidField(controller.insertOrUpdate(update), "listen");
		assertEquals("80", sql.findById(id, Server.class).getListen());

		assertInvalidField(controller.insertOrUpdate(request(null, "a b:80", 0, null)), "listen");
		assertEquals(1L, sql.findAllCount(Server.class));

		JsonResult<?> ok = controller.insertOrUpdate(request(null, "[::1]:8443", 0, null));
		assertTrue(ok.isSuccess(), ok.getMsg());
		assertEquals(2L, sql.findAllCount(Server.class));
	}

	@Test
	void rewriteListenHostUsesMergedFlags() {
		Server active = request(null, "80", 0, null);
		active.setSsl(1);
		active.setRewrite(1);
		active.setRewriteListen("80");
		String id = sql.insertOrUpdate(active);

		assertInvalidField(controller.insertOrUpdate(rewriteListenUpdate(id, "[zz]:80")), "rewriteListen");
		assertEquals("80", sql.findById(id, Server.class).getRewriteListen());
		JsonResult<?> badPort = controller.insertOrUpdate(rewriteListenUpdate(id, "abc"));
		assertFalse(badPort.isSuccess());
		assertEquals(m.get("serverStr.listenInvalid"), badPort.getMsg());
		assertEquals("80", sql.findById(id, Server.class).getRewriteListen());

		Server inactive = request(null, "81", 0, null);
		inactive.setSsl(0);
		inactive.setRewrite(1);
		String inactiveId = sql.insertOrUpdate(inactive);

		JsonResult<?> ok = controller.insertOrUpdate(rewriteListenUpdate(inactiveId, "[zz]:80"));
		assertTrue(ok.isSuccess(), ok.getMsg());
		assertEquals("[zz]:80", sql.findById(inactiveId, Server.class).getRewriteListen());
		assertInvalidField(controller.insertOrUpdate(rewriteListenUpdate(inactiveId, "80; x")), "rewriteListen");
		assertEquals("[zz]:80", sql.findById(inactiveId, Server.class).getRewriteListen());
	}

	@Test
	void rejectsOtherInvalidSentFields() {
		Server protocols = request(null, "80", 0, null);
		protocols.setProtocols("TLSv1.2 TLSv9");
		assertInvalidField(controller.insertOrUpdate(protocols), "protocols");

		Server pem = request(null, "80", 0, null);
		pem.setPem("/a/{b}.pem");
		assertInvalidField(controller.insertOrUpdate(pem), "pem");

		assertInvalidField(controller.insertOrUpdate(request("x y", "80", 0, null)), "id");

		Server longDescr = request(null, "80", 0, null);
		longDescr.setDescr("a".repeat(1001));
		assertInvalidField(controller.insertOrUpdate(longDescr), "descr");
		assertEquals(0L, sql.findAllCount(Server.class));

		Server crlf = request(null, "80", 0, null);
		crlf.setDescr("a\r\nb");
		JsonResult<?> ok = controller.insertOrUpdate(crlf);
		assertTrue(ok.isSuccess(), ok.getMsg());
		assertEquals("a\nb", sql.findById(((Server) ok.getObj()).getId(), Server.class).getDescr());
	}

	@Test
	void existingChecksStillComeFirst() {
		Server noListen = request(null, null, 0, null);
		noListen.setServerName("a; b");
		JsonResult<?> missing = controller.insertOrUpdate(noListen);
		assertFalse(missing.isSuccess());
		assertEquals("listen" + m.get("apiStr.notFill"), missing.getMsg());

		Server badListen = request(null, "abc", 0, null);
		badListen.setServerName("a; b");
		JsonResult<?> invalid = controller.insertOrUpdate(badListen);
		assertFalse(invalid.isSuccess());
		assertEquals(m.get("serverStr.listenInvalid"), invalid.getMsg());
		assertEquals(0L, sql.findAllCount(Server.class));
	}

	@Test
	void locationRejectsMissingServer() {
		JsonResult<?> result = controller.insertOrUpdateLocation(location("nope", "/"));

		assertFalse(result.isSuccess());
		assertEquals(m.get("serverStr.notExist"), result.getMsg());
		assertEquals(0L, sql.findAllCount(Location.class));
	}

	@Test
	void locationRejectsInvalidPath() {
		String serverId = sql.insertOrUpdate(request(null, "80", 0, null));

		JsonResult<?> result = controller.insertOrUpdateLocation(location(serverId, "/ { }"));

		assertInvalidField(result, "path");
		assertEquals(0L, sql.findAllCount(Location.class));
	}

	@Test
	void locationRequiredChecksUnchanged() {
		String serverId = sql.insertOrUpdate(request(null, "80", 0, null));

		JsonResult<?> noPath = controller.insertOrUpdateLocation(location(serverId, ""));
		assertFalse(noPath.isSuccess());
		assertEquals("path" + m.get("apiStr.notFill"), noPath.getMsg());

		JsonResult<?> noServer = controller.insertOrUpdateLocation(location(null, "/"));
		assertFalse(noServer.isSuccess());
		assertEquals("serverId" + m.get("apiStr.notFill"), noServer.getMsg());
		assertEquals(0L, sql.findAllCount(Location.class));
	}

	@Test
	void locationRejectsInvalidDescrAndValue() {
		String serverId = sql.insertOrUpdate(request(null, "80", 0, null));

		Location longDescr = location(serverId, "/");
		longDescr.setDescr("a".repeat(1001));
		assertInvalidField(controller.insertOrUpdateLocation(longDescr), "descr");

		Location badValue = location(serverId, "/");
		badValue.setValue("http://a; x");
		assertInvalidField(controller.insertOrUpdateLocation(badValue), "value");
		assertEquals(0L, sql.findAllCount(Location.class));
	}

	@Test
	void locationWithLegalValuesIsSaved() {
		String serverId = sql.insertOrUpdate(request(null, "80", 0, null));
		Location legal = location(serverId, "~ ^/api/(v1|v2)/");
		legal.setValue("http://10.0.0.1:8080/");
		legal.setHeaderHost("$host:$server_port");
		legal.setDescr("a\r\nb");

		JsonResult<?> result = controller.insertOrUpdateLocation(legal);

		assertTrue(result.isSuccess(), result.getMsg());
		Location saved = sql.findById(((Location) result.getObj()).getId(), Location.class);
		assertEquals("a\nb", saved.getDescr());
		assertEquals("~ ^/api/(v1|v2)/", saved.getPath());
		assertEquals("http://10.0.0.1:8080/", saved.getValue());
		assertEquals("$host:$server_port", saved.getHeaderHost());
	}

	@Test
	void updateStoresCrlfDescrAsLf() {
		String id = sql.insertOrUpdate(request(null, "80", 0, null));
		Server update = new Server();
		update.setId(id);
		update.setDescr("a\r\nb");

		JsonResult<?> result = controller.insertOrUpdate(update);

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals("a\nb", sql.findById(id, Server.class).getDescr());
	}

	@Test
	void locationUpdateStoresCrlfDescrAsLf() {
		String serverId = sql.insertOrUpdate(request(null, "80", 0, null));
		String id = sql.insertOrUpdate(location(serverId, "/"));
		Location update = location(serverId, "/");
		update.setId(id);
		update.setDescr("a\r\nb");

		JsonResult<?> result = controller.insertOrUpdateLocation(update);

		assertTrue(result.isSuccess(), result.getMsg());
		assertEquals("a\nb", sql.findById(id, Location.class).getDescr());
	}

	private void assertInvalidField(JsonResult<?> result, String field) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("serverStr.invalidField") + " " + field, result.getMsg());
	}

	private static Server rewriteListenUpdate(String id, String rewriteListen) {
		Server update = new Server();
		update.setId(id);
		update.setRewriteListen(rewriteListen);
		return update;
	}

	private static Location location(String serverId, String path) {
		Location location = new Location();
		location.setServerId(serverId);
		location.setPath(path);
		return location;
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
