package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.VersionConfig;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.model.Version;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONConfig;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

class ShellControllerTest {
	ShellController controller;
	SettingService settings;
	VersionConfig versionConfig;
	MessageUtils m;
	FakeContext ctx;

	@BeforeEach
	void setUp() {
		settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		versionConfig = new VersionConfig();
		versionConfig.currentVersion = "1.2.3";
		controller = new ShellController();
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "settingService", settings);
		ReflectUtil.setFieldValue(controller, "versionConfig", versionConfig);
		ReflectUtil.setFieldValue(controller, "projectName", "nginxWebUI");
		ctx = new FakeContext("/adminPage/shell/bootstrap").session("admin", admin("root", 0));
		ContextHolder.currentSet(ctx);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private static Admin admin(String name, int type) {
		Admin admin = new Admin();
		admin.setName(name);
		admin.setType(type);
		return admin;
	}

	@SuppressWarnings("unchecked")
	private static List<Map<String, Object>> items(Map<String, Object> data) {
		List<Map<String, Object>> items = new ArrayList<>();
		Map<String, Object> menu = (Map<String, Object>) data.get("menu");
		items.add((Map<String, Object>) menu.get("home"));
		for (Map<String, Object> group : (List<Map<String, Object>>) menu.get("groups")) {
			items.addAll((List<Map<String, Object>>) group.get("items"));
		}
		return items;
	}

	@Test
	void bootstrapHasExactlyNineKeys() {
		Map<String, Object> data = controller.bootstrapData(ctx);
		assertEquals(List.of("projectName", "currentVersion", "brand", "lang", "messages", "admin", "node", "update",
				"menu"), new ArrayList<>(data.keySet()));
		assertEquals(List.of("name", "type"), new ArrayList<>(((Map<?, ?>) data.get("admin")).keySet()));
		assertEquals(List.of("hasLogo", "logoUrl"), new ArrayList<>(((Map<?, ?>) data.get("brand")).keySet()));
	}

	@Test
	void bootstrapJsonKeepsNullKeys() {
		controller.bootstrap(ctx);
		JSONObject body = JSONUtil.parseObj(ctx.outputText(), JSONConfig.create().setIgnoreNullValue(false));
		assertTrue(body.getBool("success"));
		JSONObject obj = body.getJSONObject("obj");
		assertTrue(obj.containsKey("update"));
		assertTrue(JSONUtil.isNull(obj.get("update")));
		JSONObject brand = obj.getJSONObject("brand");
		assertTrue(brand.containsKey("logoUrl"));
		assertTrue(JSONUtil.isNull(brand.get("logoUrl")));
		assertTrue(ctx.getRendered());
	}

	@Test
	void brandLogoUrlIsRelativeWithTimestamp() {
		settings.set("brandLogoExt", "png");
		Map<?, ?> brand = (Map<?, ?>) controller.bootstrapData(ctx).get("brand");
		assertEquals(Boolean.TRUE, brand.get("hasLogo"));
		assertTrue(((String) brand.get("logoUrl")).matches("^/adminPage/admin/logo\\?v=\\d+$"), "" + brand);
	}

	@Test
	void updateComesFromVersionConfig() {
		String url = "https://github.com/elf-express/nginxWebUI/releases/tag/v9.9.9";
		ReflectUtil.setFieldValue(versionConfig, "newVersion", new Version("9.9.9", url));
		Map<?, ?> update = (Map<?, ?>) controller.bootstrapData(ctx).get("update");
		assertEquals("9.9.9", update.get("version"));
		assertEquals(url, update.get("url"));
		assertEquals(List.of("version", "url"), new ArrayList<>(update.keySet()));
	}

	@Test
	void langFallsBackToZh() {
		settings.set("lang", "xx");
		Map<String, Object> data = controller.bootstrapData(ctx);
		assertEquals("zh", data.get("lang"));
		assertEquals(ShellController.shellMessages(m.getProperties()), data.get("messages"));
	}

	@Test
	void messagesOnlyUseShellPrefixes() {
		for (String lang : new String[] { "zh", "zh_TW", "en_US" }) {
			settings.set("lang", lang);
			Map<String, Object> data = controller.bootstrapData(ctx);
			@SuppressWarnings("unchecked")
			Map<String, String> messages = (Map<String, String>) data.get("messages");
			Properties properties = "zh".equals(lang) ? m.getProperties()
					: "zh_TW".equals(lang) ? m.getPropertiesTW() : m.getPropertiesEN();

			for (String key : messages.keySet()) {
				assertTrue(ShellController.MESSAGE_PREFIXES.stream().anyMatch(p -> key.startsWith(p + ".")), key);
			}
			for (String key : properties.stringPropertyNames()) {
				boolean shell = ShellController.MESSAGE_PREFIXES.stream().anyMatch(p -> key.startsWith(p + "."));
				assertEquals(shell, messages.containsKey(key), lang + " " + key);
				if (shell) {
					assertEquals(properties.getProperty(key), messages.get(key), key);
				}
			}
		}
	}

	/** v4 四組：key、labelKey、icon，以及超管的項目順序（Plan Task 7「產出」的表） */
	private static final List<List<String>> V4_GROUPS = List.of(
			List.of("config", "menuStr.groupConfig", "layui-icon-set-fill"),
			List.of("security", "menuStr.groupSecurity", "layui-icon-auz"),
			List.of("observability", "menuStr.groupObservability", "layui-icon-log"),
			List.of("system", "menuStr.remoteTitle", "layui-icon-engine"));
	private static final List<List<String>> V4_ITEMS = List.of(
			List.of("basic", "http", "stream", "upstream", "server", "conf", "template"),
			List.of("protectionCert", "crowdsecGuard", "siteResource"),
			List.of("log", "operateLog", "export"),
			List.of("remote", "admin", "sso", "doc"));

	@SuppressWarnings("unchecked")
	private static List<Map<String, Object>> groups(Map<String, Object> menu) {
		return (List<Map<String, Object>>) menu.get("groups");
	}

	@SuppressWarnings("unchecked")
	private static List<String> itemKeys(Map<String, Object> group) {
		List<String> keys = new ArrayList<>();
		for (Map<String, Object> item : (List<Map<String, Object>>) group.get("items")) {
			keys.add((String) item.get("key"));
		}
		return keys;
	}

	@Test
	@SuppressWarnings("unchecked")
	void menuHasHomeAndFourGroups() {
		Map<String, Object> menu = (Map<String, Object>) controller.bootstrapData(ctx).get("menu");

		assertEquals(List.of("home", "groups"), new ArrayList<>(menu.keySet()));
		assertEquals("monitor", ((Map<String, Object>) menu.get("home")).get("key"));
		List<Map<String, Object>> groups = groups(menu);
		assertEquals(V4_GROUPS.size(), groups.size());
		for (int i = 0; i < groups.size(); i++) {
			Map<String, Object> group = groups.get(i);
			assertEquals(List.of("key", "labelKey", "icon", "items"), new ArrayList<>(group.keySet()), "#" + i);
			assertEquals(V4_GROUPS.get(i), List.of(group.get("key"), group.get("labelKey"), group.get("icon")), "#" + i);
		}
	}

	@Test
	void itemsHaveSixFieldsAndRelativePaths() {
		List<Map<String, Object>> items = items(controller.bootstrapData(ctx));
		assertEquals(18, items.size());
		for (Map<String, Object> item : items) {
			assertEquals(List.of("key", "labelKey", "path", "icon", "target", "activePaths"),
					new ArrayList<>(item.keySet()), "" + item);
			String path = (String) item.get("path");
			assertTrue(path.startsWith("/") && !path.startsWith("//"), path);
			if ("doc".equals(item.get("key"))) {
				assertEquals("/doc/api.html", path);
				assertEquals("_blank", item.get("target"));
			} else {
				assertNull(item.get("target"), path);
			}
		}
		Map<String, Object> byKey = new java.util.HashMap<>();
		items.forEach(i -> byKey.put((String) i.get("key"), i.get("activePaths")));
		assertEquals(List.of("/adminPage/cert", "/adminPage/denyAllow"), byKey.get("protectionCert"));
		assertEquals(List.of("/adminPage/www", "/adminPage/password"), byKey.get("siteResource"));
		assertEquals(List.of("/adminPage/bak"), byKey.get("conf"));
		assertEquals(List.of("/adminPage/log/tail"), byKey.get("log"));
		assertEquals(List.of(), byKey.get("basic"));
	}

	private record MenuItem(String path, String target, String icon, String labelKey) {
	}

	/** 超管選單的全部項目，依顯示順序；首頁在最前 */
	private static final List<MenuItem> MENU_ITEMS = List.of(
			new MenuItem("/adminPage/monitor", null, "layui-icon-chart-screen", "menuStr.monitor"),
			new MenuItem("/adminPage/basic", null, "layui-icon-set", "menuStr.basic"),
			new MenuItem("/adminPage/http", null, "layui-icon-website", "menuStr.http"),
			new MenuItem("/adminPage/stream", null, "layui-icon-share", "menuStr.stream"),
			new MenuItem("/adminPage/upstream", null, "layui-icon-cols", "menuStr.upstream"),
			new MenuItem("/adminPage/server", null, "layui-icon-transfer", "menuStr.server"),
			new MenuItem("/adminPage/conf", null, "layui-icon-ok-circle", "menuStr.conf"),
			new MenuItem("/adminPage/template", null, "layui-icon-template", "menuStr.template"),
			new MenuItem("/adminPage/protectionCert", null, "layui-icon-auz", "menuStr.protectionCert"),
			new MenuItem("/adminPage/crowdsecGuard", null, "layui-icon-vercode", "menuStr.crowdsecGuard"),
			new MenuItem("/adminPage/siteResource", null, "layui-icon-folder", "menuStr.siteResource"),
			new MenuItem("/adminPage/log", null, "layui-icon-log", "menuStr.log"),
			new MenuItem("/adminPage/operateLog", null, "layui-icon-list", "menuStr.operateLog"),
			new MenuItem("/adminPage/export", null, "layui-icon-export", "menuStr.export"),
			new MenuItem("/adminPage/remote", null, "layui-icon-console", "menuStr.remote"),
			new MenuItem("/adminPage/admin", null, "layui-icon-group", "menuStr.admin"),
			new MenuItem("/adminPage/sso", null, "layui-icon-key", "menuStr.sso"),
			new MenuItem("/doc/api.html", "_blank", "layui-icon-read", "menuStr.doc"));

	@Test
	void menuItemsMatchFixedTable() {
		List<MenuItem> actual = new ArrayList<>();
		items(controller.bootstrapData(ctx)).forEach(i -> actual.add(new MenuItem((String) i.get("path"),
				(String) i.get("target"), (String) i.get("icon"), (String) i.get("labelKey"))));
		assertEquals(MENU_ITEMS, actual);
	}

	@Test
	void groupsFollowV4Order() {
		List<Map<String, Object>> groups = groups(ShellController.menu(true));

		List<List<String>> actual = new ArrayList<>();
		groups.forEach(g -> actual.add(itemKeys(g)));
		assertEquals(V4_ITEMS, actual);
	}

	@Test
	void restrictedMenuOmitsAdminAndSso() {
		List<Map<String, Object>> full = groups(ShellController.menu(true));
		Map<String, Object> restricted = ShellController.menu(false);

		assertEquals(ShellController.menu(true).get("home"), restricted.get("home"));
		List<Map<String, Object>> groups = groups(restricted);
		assertEquals(full.subList(0, 3), groups.subList(0, 3));
		assertEquals(List.of("remote", "doc"), itemKeys(groups.get(3)));
	}

	@Test
	void showAdminParamIsIgnored() {
		ctx = new FakeContext("/adminPage/shell/bootstrap").session("admin", admin("limited", 1))
				.param("showAdmin", "true");
		ContextHolder.currentSet(ctx);
		List<Map<String, Object>> items = items(controller.bootstrapData(ctx));
		assertTrue(items.stream().noneMatch(i -> "/adminPage/admin".equals(i.get("path"))));
		assertTrue(items.stream().noneMatch(i -> "/adminPage/sso".equals(i.get("path"))));
	}

	@Test
	void nodeLabelFollowsGetLocalType() {
		assertEquals(Map.of("kind", "local", "label", "本機"), ShellController.node("local", null, "本機"));
		Remote remote = new Remote();
		remote.setIp("127.0.0.1");
		remote.setPort(9);
		remote.setDescr("d1");
		assertEquals(Map.of("kind", "remote", "label", "d1"), ShellController.node("remote", remote, "x"));
		remote.setDescr(" ");
		assertEquals(Map.of("kind", "remote", "label", "127.0.0.1:9"), ShellController.node("remote", remote, "x"));
		assertEquals(Map.of("kind", "local", "label", ""), ShellController.node(null, null, "x"));
		assertEquals(Map.of("kind", "remote", "label", ""), ShellController.node("remote", null, "x"));
	}

	@Test
	void zhTwMenuTermsUseTaiwanWording() {
		assertEquals("系統執行狀態", m.getPropertiesTW().getProperty("menuStr.monitor"));
		assertEquals("SSO 登入設定", m.getPropertiesTW().getProperty("menuStr.sso"));
		assertEquals("系统运行状态", m.getProperties().getProperty("menuStr.monitor"));
		assertEquals("SSO登录配置", m.getProperties().getProperty("menuStr.sso"));
		assertEquals("System Status", m.getPropertiesEN().getProperty("menuStr.monitor"));
		assertEquals("SSO Configuration", m.getPropertiesEN().getProperty("menuStr.sso"));
	}
}
