package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.service.ConfService;
import com.cym.service.ParamService;
import com.cym.service.ServerService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

class MainControllerPreviewServerTest {
	private final MainController controller = new MainController();
	private final InMemorySqlHelper sql = new InMemorySqlHelper();

	@BeforeEach
	void setUp() {
		ConfService conf = new ConfService();
		ReflectUtil.setFieldValue(conf, "sqlHelper", sql);
		ReflectUtil.setFieldValue(conf, "serverService", new ServerService() {
			@Override public List<Location> getLocationByServerId(String serverId) { return List.of(); }
		});
		ReflectUtil.setFieldValue(conf, "paramService", new ParamService() {
			@Override public List<Param> getListByTypeId(String id, String type) { return List.of(); }
		});
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "confService", conf);
		ReflectUtil.setFieldValue(controller, "m", new MessageUtils() {
			@Override public String get(String key) { return key; }
		});
	}

	private Server http(String listen) {
		Server server = new Server();
		server.setProxyType(0);
		server.setListen(listen);
		server.setIpv6(0);
		server.setDef(0);
		server.setProxyProtocol(0);
		server.setSsl(0);
		server.setHttp2(0);
		return server;
	}

	@Test
	void invalidListenReturnsListenInvalid() {
		JsonResult<?> result = controller.preview(sql.insertOrUpdate(http("abc")), "server");
		assertFalse(result.isSuccess());
		assertEquals("serverStr.listenInvalid", result.getMsg());
	}

	@Test
	void overCapListenReturnsListenInvalid() {
		JsonResult<?> result = controller.preview(sql.insertOrUpdate(http("1-4097")), "server");
		assertFalse(result.isSuccess());
		assertEquals("serverStr.listenInvalid", result.getMsg());
	}

	@Test
	void rewriteListenBrokenReturnsListenInvalid() {
		Server server = http("443");
		server.setSsl(1);
		server.setRewrite(1);
		server.setIpv6(1);
		server.setRewriteListen("80:");
		JsonResult<?> result = controller.preview(sql.insertOrUpdate(server), "server");
		assertFalse(result.isSuccess());
		assertEquals("serverStr.listenInvalid", result.getMsg());
	}

	@Test
	void rewriteListenOutOfRangeReturnsListenInvalid() {
		Server server = http("443");
		server.setSsl(1);
		server.setRewrite(1);
		server.setRewriteListen("65536");
		JsonResult<?> result = controller.preview(sql.insertOrUpdate(server), "server");
		assertFalse(result.isSuccess());
		assertEquals("serverStr.listenInvalid", result.getMsg());
	}

	@Test
	void unknownIdReturnsErrorInfo() {
		JsonResult<?> result = controller.preview("absent", "server");
		assertFalse(result.isSuccess());
		assertEquals("commonStr.errorInfo", result.getMsg());
	}

	@Test
	void unrelatedBuildFailureReturnsErrorInfo() {
		Server server = http("8080");
		server.setProxyType(null);
		JsonResult<?> result = controller.preview(sql.insertOrUpdate(server), "server");
		assertFalse(result.isSuccess());
		assertEquals("commonStr.errorInfo", result.getMsg());
	}

	@Test
	void validServerPreviewUnchanged() {
		JsonResult<?> result = controller.preview(sql.insertOrUpdate(http("8080")), "server");
		assertTrue(result.isSuccess());
		assertTrue(result.getObj().toString().contains("listen 8080;"));
	}
}
