package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.ext.HttpGroupExt;
import com.cym.model.Http;
import com.cym.service.HttpService;
import com.cym.service.NginxService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import cn.hutool.core.util.ReflectUtil;

@SuppressWarnings("unchecked")
class HttpControllerPageDataTest {
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private boolean linux = true;
	private int checks;
	private final HttpController controller = new HttpController() {
		@Override boolean linux() { return linux; }
	};

	@BeforeEach
	void setUp() {
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		controller.m = TestMessages.load();
		ReflectUtil.setFieldValue(controller.m, "settingService", settings);
		controller.httpService = new HttpService();
		ReflectUtil.setFieldValue(controller.httpService, "sqlHelper", sql);
		controller.nginxService = new NginxService() {
			@Override public boolean hasGeoIp2Module() { checks++; return false; }
			@Override public boolean hasBrotliModule() { checks++; return false; }
		};
	}

	private void add(String group) {
		sql.insert(new Http("e551_param", "1", 1L, group));
	}

	private Map<String, Object> data() {
		var result = controller.pageData();
		assertTrue(result.isSuccess());
		return (Map<String, Object>) result.getObj();
	}

	private List<Map<String, Object>> rows(String key) {
		return (List<Map<String, Object>>) data().get(key);
	}

	private List<Map<String, Object>> items(Map<String, Object> group) {
		return (List<Map<String, Object>>) group.get("items");
	}

	@Test
	void topLevelHasExactlySixKeys() {
		assertEquals(List.of("groups", "maps", "lockedGroups", "mutexGroups", "isLinux", "missingRequiredModules"),
				List.copyOf(data().keySet()));
	}

	@Test
	void groupOrderAndEmptyGroupsSkipped() {
		add("logging");
		add("gzip");
		add("base");
		assertEquals(List.of("base", "gzip", "logging"), rows("groups").stream().map(g -> g.get("groupName")).toList());
	}

	@Test
	void customAndDynamicGroups() {
		add("tpl-a");
		add(null);
		add("");
		add("   ");
		var groups = rows("groups");
		assertEquals(2, groups.size());
		var custom = groups.get(0);
		assertEquals("_custom", custom.get("groupName"));
		assertEquals(controller.m.get("httpGroup.custom"), custom.get("displayName"));
		assertEquals(controller.m.get("httpGroup.customDesc"), custom.get("description"));
		assertEquals(3, items(custom).size());
		assertEquals("tpl-a", groups.get(1).get("displayName"));
		assertEquals("", groups.get(1).get("description"));
	}

	@Test
	void moduleNoteOnlyForGeoipAndBrotli() {
		add("base");
		add("geoip");
		add("brotli");
		var groups = rows("groups");
		assertFalse(groups.get(0).containsKey("moduleNote"));
		assertEquals(controller.m.get("httpGroup.moduleGeoip2"), groups.get(1).get("moduleNote"));
		assertEquals(controller.m.get("httpGroup.moduleBrotli"), groups.get(2).get("moduleNote"));
	}

	@Test
	void mapRowsHeaderAndBody() {
		Http block = new Http("map $http_x $e551_a", null, 1L);
		block.setConfigMode("block");
		block.setRawContent("\n  default 0;\n");
		sql.insert(block);
		String legacy = "$http_y $e551_b { default 1; }";
		sql.insert(new Http("map", legacy, 2L));
		assertTrue(rows("groups").isEmpty());
		var maps = rows("maps");
		assertEquals(2, maps.size());
		assertEquals(block.getName(), maps.get(0).get("header"));
		assertEquals(block.getRawContent(), maps.get(0).get("body"));
		assertEquals(false, maps.get(0).get("legacy"));
		assertTrue(maps.get(1).get("header").toString().startsWith("map "));
		assertEquals(legacy, maps.get(1).get("body"));
		assertEquals(true, maps.get(1).get("legacy"));
	}

	@Test
	void nullEnableIsTrue() {
		for (String name : List.of("param", "map")) {
			sql.insert(new Http(name, "a", 1L));
			Http disabled = new Http(name, "b", 2L);
			disabled.setEnable(false);
			sql.insert(disabled);
		}
		for (var list : List.of(items(rows("groups").get(0)), rows("maps"))) {
			assertEquals(List.of(true, false), list.stream().map(r -> r.get("enable")).toList());
		}
	}

	@Test
	void lockedMutexAndModulesSorted() {
		var page = data();
		assertEquals(true, page.get("isLinux"));
		assertEquals(List.of("base", "realip"), page.get("lockedGroups"));
		assertEquals(List.of("geoip"), page.get("mutexGroups"));
		assertEquals(List.of("brotli", "geoip"), page.get("missingRequiredModules"));
	}

	@Test
	void nonLinuxHasNoMissingModules() {
		linux = false;
		var page = data();
		assertEquals(false, page.get("isLinux"));
		assertEquals(List.of(), page.get("missingRequiredModules"));
		assertEquals(0, checks);
	}

	@Test
	void indexAndPageDataShareGroups() {
		add("tpl");
		add("gzip");
		add("gzip");
		var legacy = (List<HttpGroupExt>) controller.index(new ModelAndView(), "1").model().get("groupList");
		var groups = rows("groups");
		assertEquals(legacy.size(), groups.size());
		for (int i = 0; i < legacy.size(); i++) {
			var old = legacy.get(i);
			assertEquals(old.getGroupName(), groups.get(i).get("groupName"));
			assertEquals(old.getDisplayName(), groups.get(i).get("displayName"));
			assertEquals(old.getHttpList().stream().map(Http::getId).toList(),
					items(groups.get(i)).stream().map(r -> r.get("id")).toList());
		}
	}
}
