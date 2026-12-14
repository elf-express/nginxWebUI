package com.cym.controller.adminPage;

import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.config.AdminCsrfGuard;
import com.cym.model.OperateLog;
import com.cym.service.OperateLogService;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;

import cn.hutool.core.date.DateUtil;

@Controller
@Mapping("/adminPage/operateLog")
public class OperateLogController extends BaseController{
	@Inject
	OperateLogService operateLogService;
	
	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, Page page, String legacy) {
		// laypage 表單 POST 不含 legacy=1，但有 base.js 加入的 _csrf，可與遠端轉發的 GET 區分。
		Context ctx = Context.current();
		boolean legacyPaging = legacy == null && ctx != null && "POST".equals(ctx.method())
				&& ctx.param("curr") != null && ctx.param("limit") != null && ctx.param(AdminCsrfGuard.PARAM) != null;
		if (!"1".equals(legacy) && !legacyPaging) {
			modelAndView.view("/adminPage/operatelog/spa.html");
			return modelAndView;
		}
		setPage(page);
		page = operateLogService.search(page);
		
		modelAndView.put("page", page);
		
		modelAndView.view("/adminPage/operatelog/index.html");
		return modelAndView;
	}
	
	
	@Mapping("pageData")
	public JsonResult pageData(Page page) {
		setPage(page);
		page = operateLogService.search(page);
		page.setRecords(toRows(page.getRecords()));
		return renderSuccess(page);
	}

	static List<Map<String, Object>> toRows(List<OperateLog> logs) {
		List<Map<String, Object>> rows = new ArrayList<>();
		for (OperateLog log : logs) {
			Map<String, Object> row = new HashMap<>();
			row.put("id", log.getId());
			row.put("adminName", log.getAdminName());
			row.put("createTime", DateUtil.format(new Date(log.getCreateTime()), "yyyy-MM-dd HH:mm:ss"));
			rows.add(row);
		}
		return rows;
	}

	@Mapping("detail")
	public JsonResult detail(String id) {
		return renderSuccess(sqlHelper.findById(id, OperateLog.class));
	}
	
	@Mapping("delAll")
	public JsonResult delAll() {
		sqlHelper.deleteByQuery(new ConditionAndWrapper(), OperateLog.class);

		return renderSuccess();
	}
}
