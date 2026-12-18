package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.VersionConfig;
import com.cym.config.ViewConfig;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.model.Version;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TemplateRenderer;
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
	String savedLang;

	@BeforeEach
	void setUp() {
		savedLang = ViewConfig.lang;
		ViewConfig.lang = null;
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
		ViewConfig.lang = savedLang;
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
			ViewConfig.lang = null;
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

	@Test
	@SuppressWarnings("unchecked")
	void groupsHaveKeyIconAndOneLabel() {
		Map<String, Object> menu = (Map<String, Object>) controller.bootstrapData(ctx).get("menu");
		List<Map<String, Object>> groups = (List<Map<String, Object>>) menu.get("groups");
		assertEquals(2, groups.size());
		Map<String, Object> first = groups.get(0);
		assertEquals(List.of("key", "dynamic", "icon", "items"), new ArrayList<>(first.keySet()));
		assertEquals("node", first.get("key"));
		assertEquals("nodeLabel", first.get("dynamic"));
		assertFalse(first.containsKey("labelKey"));
		assertEquals("layui-icon-engine", first.get("icon"));
		Map<String, Object> second = groups.get(1);
		assertEquals(List.of("key", "labelKey", "icon", "items"), new ArrayList<>(second.keySet()));
		assertEquals("system", second.get("key"));
		assertEquals("menuStr.remoteTitle", second.get("labelKey"));
		assertFalse(second.containsKey("dynamic"));
		assertEquals("layui-icon-set-fill", second.get("icon"));
	}

	@Test
	void itemsHaveSevenFieldsAndRelativePaths() {
		List<Map<String, Object>> items = items(controller.bootstrapData(ctx));
		assertEquals(18, items.size());
		for (Map<String, Object> item : items) {
			assertEquals(List.of("key", "labelKey", "path", "icon", "target", "separatorAfter", "activePaths"),
					new ArrayList<>(item.keySet()), "" + item);
			String path = (String) item.get("path");
			assertTrue(path.startsWith("/") && !path.startsWith("//"), path);
			if ("doc".equals(item.get("key"))) {
				assertEquals("/doc/api.html", path);
				assertEquals("_blank", item.get("target"));
			} else {
				assertNull(item.get("target"), path);
			}
			assertEquals("monitor".equals(item.get("key")) || "upstream".equals(item.get("key")),
					item.get("separatorAfter"), path);
		}
		Map<String, Object> byKey = new java.util.HashMap<>();
		items.forEach(i -> byKey.put((String) i.get("key"), i.get("activePaths")));
		assertEquals(List.of("/adminPage/cert", "/adminPage/denyAllow"), byKey.get("protectionCert"));
		assertEquals(List.of("/adminPage/www", "/adminPage/password"), byKey.get("siteResource"));
		assertEquals(List.of("/adminPage/bak"), byKey.get("conf"));
		assertEquals(List.of("/adminPage/log/tail"), byKey.get("log"));
		assertEquals(List.of(), byKey.get("basic"));
	}

	@Test
	void menuMatchesLegacyMenuForSuperAdmin() {
		Map<String, Object> model = TemplateRenderer.model("zh");
		model.put("ctx", "//h:1");
		Map<String, String> menuStr = new java.util.HashMap<>();
		for (Object key : ((Map<?, ?>) model.get("menuStr")).keySet()) {
			menuStr.put((String) key, "menuStr." + key);
		}
		model.put("menuStr", menuStr);
		String html = TemplateRenderer.render("adminPage/menu.html", model);

		Matcher dd = Pattern.compile(
				"<dd([^>]*)>\\s*<a href=\"([^\"]*)\"([^>]*)><i class=\"layui-icon (layui-icon-[a-z-]+)\"></i>([^<]*)</a>")
				.matcher(html);
		List<Map<String, Object>> expected = items(controller.bootstrapData(ctx));
		int index = 0;
		while (dd.find()) {
			Map<String, Object> item = expected.get(index++);
			String where = "#" + index + " " + item.get("key");
			assertEquals(item.get("path"), dd.group(2).substring("//h:1".length()), where);
			assertEquals(item.get("target"), dd.group(3).contains("target=\"_blank\"") ? "_blank" : null, where);
			assertEquals(item.get("icon"), dd.group(4), where);
			assertEquals(item.get("labelKey"), dd.group(5), where);
			assertEquals(item.get("separatorAfter"), dd.group(1).contains("border-bottom"), where);
		}
		assertEquals(expected.size(), index);
	}

	@Test
	void restrictedMenuOmitsAdminAndSso() {
		List<Map<String, Object>> expected = ShellController.menuGroups(true);
		for (Map<String, Object> group : expected) {
			@SuppressWarnings("unchecked")
			List<Map<String, Object>> groupItems = new ArrayList<>((List<Map<String, Object>>) group.get("items"));
			groupItems.removeIf(i -> "admin".equals(i.get("key")) || "sso".equals(i.get("key")));
			group.put("items", groupItems);
		}
		assertEquals(expected, ShellController.menuGroups(false));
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
