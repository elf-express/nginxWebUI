package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Param;
import com.cym.model.Template;
import com.cym.service.SettingService;
import com.cym.service.TemplateService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-546：template pageData（分組、參數數、被引用數、分組鍵對 i18n 鍵）。 */
class TemplateControllerPageDataTest {
	private InMemorySqlHelper sql;
	private TemplateController controller;
	private MessageUtils m;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		TemplateService templates = new TemplateService();
		ReflectUtil.setFieldValue(templates, "sqlHelper", sql);
		controller = new TemplateController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "templateService", templates);
		ReflectUtil.setFieldValue(controller, "m", m);
	}

	@SuppressWarnings("unchecked")
	private Map<String, Object> obj() {
		JsonResult r = controller.pageData();
		assertTrue(r.isSuccess());
		return (Map<String, Object>) r.getObj();
	}

	@SuppressWarnings("unchecked")
	private List<Map<String, Object>> groups() {
		return (List<Map<String, Object>>) obj().get("groups");
	}

	@SuppressWarnings("unchecked")
	private List<Map<String, Object>> templatesOf(Map<String, Object> g) {
		return (List<Map<String, Object>>) g.get("templates");
	}

	private String template(String name, String groupName, String def) {
		Template t = new Template();
		t.setName(name);
		t.setGroupName(groupName);
		t.setDef(def);
		sql.insert(t);
		return t.getId();
	}

	private void param(String templateId, String templateValue) {
		Param p = new Param();
		p.setName("n");
		p.setValue("v");
		p.setTemplateId(templateId);
		p.setTemplateValue(templateValue);
		sql.insert(p);
	}

	@Test
	void pageDataGroupsInDefOrderAndSkipsEmpty() {
		template("A", "cors", null);
		template("B", "proxy", null);
		template("C", null, null);
		template("D", "myGroup", null);

		List<Map<String, Object>> groups = groups();

		List<String> names = new ArrayList<>();
		for (Map<String, Object> g : groups) {
			names.add((String) g.get("groupName"));
		}
		assertEquals(List.of("proxy", "cors", "_custom"), names);
		List<String> custom = new ArrayList<>();
		for (Map<String, Object> t : templatesOf(groups.get(2))) {
			custom.add((String) t.get("name"));
		}
		assertEquals(2, custom.size());
		assertTrue(custom.containsAll(List.of("C", "D")));
		assertEquals(m.get("templateGroup.proxy"), groups.get(0).get("displayName"));
		assertEquals(m.get("templateGroup.customDesc"), groups.get(2).get("description"));
	}

	@Test
	void pageDataCountsParamsAndReferences() {
		String a = template("A", "proxy", null);
		String b = template("B", "proxy", null);
		for (int i = 0; i < 3; i++) {
			param(a, null);
		}
		param("other", a);
		param("other", a);

		Map<String, Map<String, Object>> byName = new java.util.HashMap<>();
		for (Map<String, Object> t : templatesOf(groups().get(0))) {
			byName.put((String) t.get("name"), t);
		}
		assertEquals(3, ((Number) byName.get("A").get("paramCount")).intValue());
		assertEquals(2, ((Number) byName.get("A").get("refCount")).intValue());
		assertEquals(a, byName.get("A").get("id"));
		assertEquals("proxy", byName.get("A").get("groupName"));
		assertEquals(0, ((Number) byName.get("B").get("paramCount")).intValue());
		assertEquals(0, ((Number) byName.get("B").get("refCount")).intValue());
		assertNotNull(b);
	}

	@Test
	@SuppressWarnings("unchecked")
	void pageDataReturnsGroupI18nForEveryDef() {
		Map<String, String> i18n = (Map<String, String>) obj().get("groupI18n");
		assertEquals(18, i18n.size());
		assertEquals("templateGroup.upstreamExt", i18n.get("upstream_ext"));
		assertEquals("templateGroup.proxy", i18n.get("proxy"));
	}

	@Test
	@SuppressWarnings("unchecked")
	void pageDataReturnsGroupOptions() {
		List<Map<String, String>> opts = (List<Map<String, String>>) obj().get("groupOptions");
		assertEquals(18, opts.size());
		assertEquals("proxy", opts.get(0).get("key"));
		assertEquals(m.get("templateGroup.proxy"), opts.get(0).get("label"));
		assertEquals(m.get("templateGroup.proxyDesc"), opts.get(0).get("desc"));
	}

	@Test
	void pageDataKeepsDefRaw() {
		template("A", "proxy", "server; http");

		assertEquals("server; http", templatesOf(groups().get(0)).get(0).get("def"));
	}
}
