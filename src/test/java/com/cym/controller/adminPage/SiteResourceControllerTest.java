package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Password;
import com.cym.model.Www;
import com.cym.service.PasswordService;
import com.cym.sqlhelper.bean.Page;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;

/** E-546：siteResource pageData（www 全部、password 分頁，不外洩 pass）。 */
class SiteResourceControllerTest {
	private InMemorySqlHelper sql;
	private SiteResourceController controller;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		PasswordService passwords = new PasswordService();
		ReflectUtil.setFieldValue(passwords, "sqlHelper", sql);
		controller = new SiteResourceController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "passwordService", passwords);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	@Test
	@SuppressWarnings("unchecked")
	void pageDataReturnsWwwAndPasswordPage() {
		ContextHolder.currentSet(new FakeContext("/adminPage/siteResource/pageData").session("limit", "10"));
		for (int i = 0; i < 3; i++) {
			Www w = new Www();
			w.setDir("/home/www" + i);
			sql.insertOrUpdate(w);
		}
		for (int i = 0; i < 12; i++) {
			Password p = new Password();
			p.setName("user" + i);
			p.setPass("secret" + i);
			p.setDescr(i % 2 == 0 ? null : "d" + i);
			p.setPath("/home/nginxWebUI/password/" + i);
			p.setPathStr("pathStr" + i);
			sql.insertOrUpdate(p);
		}

		JsonResult r = controller.pageData(new Page<>());

		assertTrue(r.isSuccess());
		Map<String, Object> obj = (Map<String, Object>) r.getObj();
		assertEquals(3, ((List<?>) obj.get("www")).size());
		Map<String, Object> pwd = (Map<String, Object>) obj.get("authFiles");
		assertEquals(12L, ((Number) pwd.get("count")).longValue());
		assertEquals(1, ((Number) pwd.get("curr")).intValue());
		assertEquals(10, ((Number) pwd.get("limit")).intValue());
		List<Map<String, Object>> records = (List<Map<String, Object>>) pwd.get("records");
		assertEquals(10, records.size());
		for (Map<String, Object> row : records) {
			assertEquals(Set.of("id", "name", "descr", "path"), row.keySet());
			Password src = sql.findById((String) row.get("id"), Password.class);
			assertEquals(src.getName(), row.get("name"));
			assertEquals(src.getDescr(), row.get("descr"));
			assertEquals(src.getPath(), row.get("path"));
		}
	}
}
