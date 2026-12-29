package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.utils.ConditionOrWrapper;
import com.cym.testsupport.SqliteSqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** E-890：關鍵字搜尋照字面比對，{@code %}、{@code _}、{@code \} 都是一般字元 */
class KeywordSearchSqliteTest {
	@Test
	void likeAddsEscapeClause() {
		String sql = new ConditionOrWrapper().like("name", "a_b%c!d").build(new ArrayList<>());

		assertTrue(sql.contains("LIKE ? ESCAPE '!'"), sql);
	}

	@Test
	void likeEscapesBangPercentUnderscore() {
		assertEquals(List.of("%a!_b!%c!!d%"), boundValues("a_b%c!d"));
	}

	@Test
	void emptyKeywordBindsPercentOnly() {
		assertEquals(List.of("%%"), boundValues(""));
	}

	@Test
	void serverSearchUnderscoreIsLiteral() throws Exception {
		assertEquals(List.of("e2e_a1"), searchServers("e2e_a1", "e2e_a1", "e2exa1"));
	}

	@Test
	void serverSearchPercentIsLiteral() throws Exception {
		assertEquals(List.of("100%off"), searchServers("0%o", "100%off", "100off"));
	}

	@Test
	void doubleUnderscoreIsLiteral() throws Exception {
		assertEquals(List.of("a__b"), searchServers("a__b", "a__b", "axyb", "a_xb", "ax_b"));
	}

	@Test
	void upstreamSearchUnderscoreIsLiteral() throws Exception {
		try (SqliteSqlHelper db = newDatabase()) {
			UpstreamService service = new UpstreamService();
			ReflectUtil.setFieldValue(service, "sqlHelper", db);
			for (String name : List.of("up_1", "upx1")) {
				Upstream upstream = new Upstream();
				upstream.setName(name);
				db.insert(upstream);
			}
			Page<?> page = new Page<>();
			service.search(page, "up_1");
			List<String> names = new ArrayList<>();
			page.getRecords().forEach(upstream -> names.add(((Upstream) upstream).getName()));

			assertEquals(List.of("up_1"), names);
		}
	}

	/** 每個描述存一筆反向代理，回傳用 keyword 搜到的描述 */
	private static List<String> searchServers(String keyword, String... descrs) throws Exception {
		try (SqliteSqlHelper db = newDatabase()) {
			ServerService service = new ServerService();
			ReflectUtil.setFieldValue(service, "sqlHelper", db);
			for (String descr : descrs) {
				Server server = new Server();
				server.setServerName("a.e890.test");
				server.setListen("80");
				server.setDescr(descr);
				db.insert(server);
			}
			Page<?> page = new Page<>();
			service.search(page, keyword);
			List<String> found = new ArrayList<>();
			page.getRecords().forEach(server -> found.add(((Server) server).getDescr()));
			return found;
		}
	}

	private static SqliteSqlHelper newDatabase() throws Exception {
		return new SqliteSqlHelper(Server.class, Location.class, Upstream.class);
	}

	private static List<String> boundValues(String keyword) {
		List<String> values = new ArrayList<>();
		new ConditionOrWrapper().like("name", keyword).build(values);
		return values;
	}
}
