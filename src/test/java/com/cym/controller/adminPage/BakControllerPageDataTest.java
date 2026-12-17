package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Bak;
import com.cym.service.BakService;
import com.cym.sqlhelper.bean.Page;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

class BakControllerPageDataTest {
	private final BakController controller = new BakController();

	@BeforeEach
	void setUp() {
		ContextHolder.currentSet(new FakeContext("/adminPage/bak/pageData").session("limit", "10"));
		var sql = new InMemorySqlHelper();
		controller.bakService = new BakService();
		ReflectUtil.setFieldValue(controller.bakService, "sqlHelper", sql);
		for (String second : List.of("11", "01", "05", "07", "06", "02", "10", "00", "04", "09", "03", "08")) {
			Bak bak = new Bak();
			bak.setTime("2026-12-16 10:00:" + second);
			bak.setContent("private-config-" + second);
			sql.insert(bak);
		}
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	@SuppressWarnings("unchecked")
	private Map<String, Object> data(int curr) {
		var page = new Page<Bak>();
		page.setCurr(curr);
		page.setLimit(1);
		return (Map<String, Object>) controller.pageData(page).getObj();
	}

	@SuppressWarnings("unchecked")
	private List<Map<String, Object>> records(Map<String, Object> data) {
		return (List<Map<String, Object>>) data.get("records");
	}

	@Test
	void pagingNewestFirst() {
		var result = data(2);
		assertEquals(List.of("records", "count", "curr", "limit"), List.copyOf(result.keySet()));
		assertEquals(12L, result.get("count"));
		assertEquals(2, result.get("curr"));
		assertEquals(10, result.get("limit"));
		assertEquals(List.of("2026-12-16 10:00:01", "2026-12-16 10:00:00"),
				records(result).stream().map(record -> record.get("time")).toList());
	}

	@Test
	void recordsOnlyIdAndTime() {
		var result = data(1);
		assertEquals(10, records(result).size());
		for (var record : records(result)) {
			assertEquals(List.of("id", "time"), List.copyOf(record.keySet()));
			assertNotNull(record.get("id"));
		}
		assertFalse(JSONUtil.toJsonStr(result).contains("private-config-"));
	}
}
