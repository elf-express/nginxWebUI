package com.cym.controller.adminPage;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.model.Password;
import com.cym.model.Www;
import com.cym.service.PasswordService;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.bean.Sort.Direction;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;

@Controller
@Mapping("/adminPage/siteResource")
public class SiteResourceController extends BaseController {
	@Inject
	PasswordService passwordService;

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, Page page, String legacy) {
		// E-546：預設回 Vue 殼，資料由 pageData 提供；legacy=1 才回舊頁
		if (!"1".equals(legacy)) {
			modelAndView.view("/adminPage/siteResource/spa.html");
			return modelAndView;
		}

		// WWW data
		List<Www> wwwList = sqlHelper.findAll(new Sort("dir", Direction.ASC), Www.class);
		modelAndView.put("wwwList", wwwList);

		// Password data (paginated)
		setPage(page);
		page = passwordService.search(page);
		modelAndView.put("pwdPage", page);

		modelAndView.view("/adminPage/siteResource/index.html");
		return modelAndView;
	}

	/**
	 * E-546：Vue 頁的資料。password 明確組出欄位，不把 Password 原樣交給序列化器
	 * （snack4 不認 Jackson 的 @JsonIgnore，原樣回會送出 pass 明文）。
	 */
	@Mapping("pageData")
	public JsonResult pageData(Page page) {
		setPage(page);
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("www", sqlHelper.findAll(new Sort("dir", Direction.ASC), Www.class));
		obj.put("authFiles", toPasswordPage(passwordService.search(page)));
		return renderSuccess(obj);
	}

	static Map<String, Object> toPasswordPage(Page page) {
		List<Map<String, Object>> records = new ArrayList<>();
		for (Object o : page.getRecords()) {
			Password p = (Password) o;
			Map<String, Object> row = new LinkedHashMap<>();
			row.put("id", p.getId());
			row.put("name", p.getName());
			row.put("descr", p.getDescr());
			row.put("path", p.getPath());
			records.add(row);
		}
		Map<String, Object> result = new LinkedHashMap<>();
		result.put("records", records);
		result.put("count", page.getCount());
		result.put("curr", page.getCurr());
		result.put("limit", page.getLimit());
		return result;
	}
}
