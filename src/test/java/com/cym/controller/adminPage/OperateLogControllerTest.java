package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.model.OperateLog;
import com.cym.service.OperateLogService;
import com.cym.sqlhelper.bean.Page;
import com.cym.testsupport.FakeContext;
import com.cym.utils.JsonResult;

import cn.hutool.core.date.DateUtil;

class OperateLogControllerTest {
	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private OperateLog log() {
		OperateLog log = new OperateLog();
		log.setId("1");
		log.setAdminName("root");
		log.setCreateTime(0L);
		log.setBeforeConf("before");
		log.setAfterConf("after");
		return log;
	}

	@Test
	void explicitLegacyZeroOverridesLegacyPagingForm() {
		ContextHolder.currentSet(new FakeContext("/adminPage/operateLog").method("POST")
				.param("curr", "2").param("limit", "10").param("_csrf", "token").param("legacy", "0"));
		ModelAndView view = new OperateLogController().index(new ModelAndView(), new Page<>(), "0");
		assertEquals("/adminPage/operatelog/spa.html", view.view());
	}

	@Test
	void pageDataUsesSessionLimitAndService() {
		ContextHolder.currentSet(new FakeContext("/adminPage/operateLog/pageData").session("limit", "20"));
		OperateLogController controller = new OperateLogController();
		controller.operateLogService = new OperateLogService() {
			@Override
			public Page search(Page page) {
				assertEquals(20, page.getLimit());
				page.setCount(25L);
				page.setRecords(List.of(log()));
				return page;
			}
		};
		JsonResult result = controller.pageData(new Page<>());
		assertTrue(result.isSuccess());
		Page<?> page = (Page<?>) result.getObj();
		assertEquals(25L, page.getCount());
		Map<?, ?> row = (Map<?, ?>) page.getRecords().get(0);
		assertEquals(Set.of("id", "adminName", "createTime"), row.keySet());
	}

	@Test
	void toRowsFormatsTimeAndDropsConf() {
		Map<String, Object> row = OperateLogController.toRows(List.of(log())).get(0);
		assertEquals("1", row.get("id"));
		assertEquals("root", row.get("adminName"));
		assertEquals(DateUtil.format(new Date(0), "yyyy-MM-dd HH:mm:ss"), row.get("createTime"));
		assertFalse(row.containsKey("beforeConf"));
		assertFalse(row.containsKey("afterConf"));
	}
}
