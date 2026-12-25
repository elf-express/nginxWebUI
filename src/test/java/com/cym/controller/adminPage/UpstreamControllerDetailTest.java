package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.ext.UpstreamExt;
import com.cym.model.Param;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.service.ParamService;
import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.service.WafDatabaseFixture;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONUtil;

/** E-662：detail 帶不存在的 id 要回錯誤訊息，不丟 NullPointerException。用正式的 SqlHelper 接暫存 SQLite。 */
class UpstreamControllerDetailTest {
	private WafDatabaseFixture db;
	private SqlHelper sql;
	private MessageUtils m;
	private UpstreamController controller;

	@BeforeEach
	void setUp() throws Exception {
		db = WafDatabaseFixture.open();
		db.tableUtils.initTable(Upstream.class);
		db.tableUtils.initTable(UpstreamServer.class);
		db.tableUtils.initTable(Param.class);
		sql = db.sqlHelper;
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", new SettingService() {
			@Override
			public String get(String key) {
				return null;
			}
		});

		UpstreamService upstreamService = new UpstreamService();
		ReflectUtil.setFieldValue(upstreamService, "sqlHelper", sql);
		ParamService paramService = new ParamService();
		ReflectUtil.setFieldValue(paramService, "sqlHelper", sql);

		controller = new UpstreamController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "upstreamService", upstreamService);
		ReflectUtil.setFieldValue(controller, "paramService", paramService);
	}

	@AfterEach
	void tearDown() {
		db.close();
	}

	@Test
	void detailUnknownIdReturnsErrorInsteadOfNpe() {
		JsonResult<?> result = assertDoesNotThrow(() -> controller.detail("no-such-upstream"));

		assertFalse(result.isSuccess());
		assertEquals(m.get("commonStr.errorInfo"), result.getMsg());
		assertEquals(0L, sql.findAllCount(Upstream.class));
		assertEquals(0L, sql.findAllCount(UpstreamServer.class));
		assertEquals(0L, sql.findAllCount(Param.class));
	}

	@Test
	void detailExistingIdReturnsUpstreamServersAndParams() {
		Upstream upstream = new Upstream();
		upstream.setName("e657-upstream");
		upstream.setProxyType(0);
		upstream.setTactics("");
		String id = sql.insertOrUpdate(upstream);

		UpstreamServer server = new UpstreamServer();
		server.setUpstreamId(id);
		server.setServer("127.0.0.1");
		server.setPort(18080);
		sql.insertOrUpdate(server);

		Param param = new Param();
		param.setUpstreamId(id);
		param.setName("keepalive");
		param.setValue("16");
		sql.insertOrUpdate(param);

		JsonResult<?> result = controller.detail(id);

		assertTrue(result.isSuccess(), result.getMsg());
		UpstreamExt ext = (UpstreamExt) result.getObj();
		assertEquals(id, ext.getUpstream().getId());
		assertEquals("e657-upstream", ext.getUpstream().getName());
		assertEquals(1, ext.getUpstreamServerList().size());
		assertEquals(id, ext.getUpstreamServerList().get(0).getUpstreamId());
		assertEquals("127.0.0.1", ext.getUpstreamServerList().get(0).getServer());
		assertEquals(18080, ext.getUpstreamServerList().get(0).getPort());
		JSONArray params = JSONUtil.parseArray(ext.getParamJson());
		assertEquals(1, params.size());
		assertEquals("keepalive", params.getJSONObject(0).getStr("name"));
		assertEquals("16", params.getJSONObject(0).getStr("value"));
	}
}
