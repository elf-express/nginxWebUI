package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.ModelAndView;
import com.cym.ext.ServerExt;
import com.cym.model.Admin;
import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.sqlhelper.bean.Page;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;
import cn.hutool.core.util.ReflectUtil;

class ServerControllerIndexTest {
	private final Admin admin = new Admin();
	private final FakeContext ctx = new FakeContext("/adminPage/server").session("limit", "10").session("admin", admin);
	private final ServerController controller = new ServerController();
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private MessageUtils m;

	@BeforeEach
	void setUp() {
		admin.setType(0);
		ContextHolder.currentSet(ctx);
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "m", m);
		controller.serverService = new ServerService();
		controller.upstreamService = new UpstreamService();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller.serverService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller.upstreamService, "sqlHelper", sql);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private String view(String legacy) {
		return controller.index(new ModelAndView(), new Page<>(), "", legacy).view();
	}

	@Test void spaParamHasNoEffect() {
		ctx.param("spa", "1");
		assertEquals("/adminPage/server/spa.html", view(null));
		ctx.param("spa", "0");
		assertEquals("/adminPage/server/spa.html", view(null));
	}

	@Test void legacyOneReturnsLegacy() {
		ctx.param("spa", "1");
		assertEquals("/adminPage/server/index.html", view("1"));
	}

	@Test void defaultReturnsShell() {
		controller.serverService = null;
		assertEquals("/adminPage/server/spa.html", view(null));
	}

	@Test void legacyFormPostReturnsLegacy() {
		ctx.method("POST").param("curr", "2").param("limit", "10").param("_csrf", "token");
		assertEquals("/adminPage/server/index.html", view(null));
	}

	@Test void postWithoutCsrfReturnsShell() {
		ctx.method("POST").param("curr", "2").param("limit", "10");
		assertEquals("/adminPage/server/spa.html", view(null));
	}

	@Test void getWithPagingParamsReturnsShell() {
		ctx.method("GET").param("curr", "2").param("limit", "10").param("_csrf", "token");
		assertEquals("/adminPage/server/spa.html", view(null));
	}

	// ───────────── E-746：舊頁的角色旗標與 location 描述按鈕 ─────────────

	private ModelAndView legacy(Integer type) {
		admin.setType(type);
		return controller.index(new ModelAndView(), new Page<>(), "", "1");
	}

	private String locationStr(Integer type) {
		Page<?> page = (Page<?>) legacy(type).model().get("page");
		return ((ServerExt) page.getRecords().get(0)).getLocationStr();
	}

	private void location(String id, int type, String descr) {
		Location location = new Location();
		location.setId(id);
		location.setServerId("s1");
		location.setEnable(1);
		location.setType(type);
		location.setPath("/" + id);
		location.setDescr(descr);
		location.setValue("http://127.0.0.1:1");
		location.setRootPath("/web");
		location.setUpstreamId("u1");
		location.setUpstreamPath("/up");
		location.setReturnUrl("https://e746.test");
		sql.insert(location);
	}

	private void seedServerWithLocations() {
		Server server = new Server();
		server.setId("s1");
		server.setProxyType(0);
		server.setSsl(0);
		server.setListen("80");
		server.setServerName("e746.test");
		server.setSeq(1L);
		sql.insert(server);
		Upstream upstream = new Upstream();
		upstream.setId("u1");
		upstream.setName("pool");
		upstream.setProxyType(0);
		sql.insert(upstream);
		location("l0", 0, "d0");
		location("l1", 1, null);
		location("l2", 2, "d2");
		location("l3", 3, "<b>d3</b>");
		location("l4", 4, "");
	}

	private static String button(String id, String text) {
		return "<button type='button' class='descrBtn' onclick='editLocationDescr(\"" + id + "\")'>" + text + "</button>";
	}

	@Test void legacyPageCarriesSuperAdminFlag() {
		assertEquals(true, legacy(0).model().get("superAdmin"));
		assertEquals(false, legacy(1).model().get("superAdmin"));
	}

	/** 超管的輸出與 E-746 之前逐字相同；受限帳號沒有按鈕，有內容的描述改成跳脫後的文字 */
	@Test void legacyLocationDescrButtonOnlyForSuperAdmin() {
		seedServerWithLocations();
		String none = m.get("commonStr.descr");

		assertEquals(String.join("<br>", List.of(
				"<span class='path'>/l0</span>" + button("l0", "d0") + "<br><span class='value'>http://127.0.0.1:1</span>",
				"<span class='path'>/l1</span>" + button("l1", none) + "<br><span class='value'>/web</span>",
				"<span class='path'>/l2</span>" + button("l2", "d2") + "<br><span class='value'>http://pool/up</span>",
				"<span class='path'>/l3</span>" + button("l3", "<b>d3</b>"),
				"<span class='path'>/l4</span>" + button("l4", none) + "<br><span class='value'>https://e746.test</span>")),
				locationStr(0));

		String restricted = locationStr(1);
		assertFalse(restricted.contains("descrBtn"), restricted);
		assertEquals(String.join("<br>", List.of(
				"<span class='path'>/l0</span><span class='descr'>d0</span><br><span class='value'>http://127.0.0.1:1</span>",
				"<span class='path'>/l1</span><br><span class='value'>/web</span>",
				"<span class='path'>/l2</span><span class='descr'>d2</span><br><span class='value'>http://pool/up</span>",
				"<span class='path'>/l3</span><span class='descr'>&lt;b&gt;d3&lt;/b&gt;</span>",
				"<span class='path'>/l4</span><br><span class='value'>https://e746.test</span>")),
				restricted);
	}
}
