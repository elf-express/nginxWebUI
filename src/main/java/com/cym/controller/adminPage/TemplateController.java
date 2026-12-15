package com.cym.controller.adminPage;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.ext.TemplateExt;
import com.cym.ext.TemplateGroupExt;
import com.cym.model.Param;
import com.cym.model.Template;
import com.cym.service.TemplateService;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.TemplateDefUtils;

import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONUtil;

@Controller
@Mapping("/adminPage/template")
public class TemplateController extends BaseController {
	@Inject
	TemplateService templateService;

	/** 頂級分組：{ groupName key, displayName i18n, description i18n } — 與列表 collapse / 編輯下拉共用 */
	public static final String[][] GROUP_DEFS = {
		{ "proxy",        "templateGroup.proxy",        "templateGroup.proxyDesc" },
		{ "cache",        "templateGroup.cache",        "templateGroup.cacheDesc" },
		{ "cors",         "templateGroup.cors",         "templateGroup.corsDesc" },
		{ "rateLimit",    "templateGroup.rateLimit",    "templateGroup.rateLimitDesc" },
		{ "security",     "templateGroup.security",     "templateGroup.securityDesc" },
		{ "geoip",        "templateGroup.geoip",        "templateGroup.geoipDesc" },
		{ "crowdsec",     "templateGroup.crowdsec",     "templateGroup.crowdsecDesc" },
		{ "compress",     "templateGroup.compress",     "templateGroup.compressDesc" },
		{ "observe",      "templateGroup.observe",      "templateGroup.observeDesc" },
		{ "auth",         "templateGroup.auth",         "templateGroup.authDesc" },
		{ "njs",          "templateGroup.njs",          "templateGroup.njsDesc" },
		{ "keyval",       "templateGroup.keyval",       "templateGroup.keyvalDesc" },
		{ "util",         "templateGroup.util",         "templateGroup.utilDesc" },
		{ "media",        "templateGroup.media",        "templateGroup.mediaDesc" },
		// upload 組已移除：upload / upload_progress 模組不在精簡映像內
		{ "realtime",     "templateGroup.realtime",     "templateGroup.realtimeDesc" },
		{ "waf",          "templateGroup.waf",          "templateGroup.wafDesc" },
		{ "upstream_ext", "templateGroup.upstreamExt",  "templateGroup.upstreamExtDesc" },
		{ "mail",         "templateGroup.mail",         "templateGroup.mailDesc" },
	};

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, String legacy) {
		if (!"1".equals(legacy)) {
			modelAndView.view("/adminPage/template/spa.html");
			return modelAndView;
		}

		List<Template> templateList = sqlHelper.findAll(Template.class);

		// Build TemplateExt list
		List<TemplateExt> allExts = new ArrayList<>();
		for (Template template : templateList) {
			TemplateExt ext = new TemplateExt();
			ext.setTemplate(template);
			ext.setParamList(templateService.getParamList(template.getId()));
			ext.setCount(ext.getParamList().size());
			allExts.add(ext);
		}

		List<TemplateGroupExt> groupList = buildGroups(allExts);

		modelAndView.put("templateList", allExts);
		modelAndView.put("groupList", groupList);
		// 編輯彈窗分組下拉
		List<Map<String, String>> groupOptions = buildGroupOptions();
		modelAndView.put("groupOptions", groupOptions);
		modelAndView.view("/adminPage/template/index.html");
		return modelAndView;
	}

	/** 依 GROUP_DEFS 順序＋_custom 分組，空組略過，displayName／description 已翻譯。 */
	private List<TemplateGroupExt> buildGroups(List<TemplateExt> exts) {
		// Group by groupName
		LinkedHashMap<String, List<TemplateExt>> groupMap = new LinkedHashMap<>();
		for (String[] def : GROUP_DEFS) {
			groupMap.put(def[0], new ArrayList<>());
		}
		String customKey = "_custom";
		groupMap.put(customKey, new ArrayList<>());

		for (TemplateExt ext : exts) {
			String gn = ext.getTemplate().getGroupName();
			if (StrUtil.isBlank(gn)) {
				groupMap.get(customKey).add(ext);
			} else if (groupMap.containsKey(gn)) {
				groupMap.get(gn).add(ext);
			} else {
				groupMap.get(customKey).add(ext);
			}
		}

		// Build TemplateGroupExt list
		List<TemplateGroupExt> groupList = new ArrayList<>();
		for (Map.Entry<String, List<TemplateExt>> entry : groupMap.entrySet()) {
			if (entry.getValue().isEmpty()) continue;

			TemplateGroupExt gExt = new TemplateGroupExt();
			gExt.setGroupName(entry.getKey());
			gExt.setTemplateExtList(entry.getValue());

			boolean found = false;
			for (String[] def : GROUP_DEFS) {
				if (def[0].equals(entry.getKey())) {
					gExt.setDisplayName(m.get(def[1]));
					gExt.setDescription(m.get(def[2]));
					found = true;
					break;
				}
			}
			if (!found) {
				gExt.setDisplayName(m.get("templateGroup.custom"));
				gExt.setDescription(m.get("templateGroup.customDesc"));
			}

			groupList.add(gExt);
		}

		return groupList;
	}

	private List<Map<String, String>> buildGroupOptions() {
		List<Map<String, String>> groupOptions = new ArrayList<>();
		for (String[] def : GROUP_DEFS) {
			Map<String, String> opt = new LinkedHashMap<>();
			opt.put("key", def[0]);
			opt.put("label", m.get(def[1]));
			opt.put("desc", m.get(def[2]));
			groupOptions.add(opt);
		}
		return groupOptions;
	}

	@Mapping("pageData")
	public JsonResult pageData() {
		List<TemplateExt> exts = new ArrayList<>();
		for (Template template : sqlHelper.findAll(Template.class)) {
			TemplateExt ext = new TemplateExt();
			ext.setTemplate(template);
			ext.setParamList(templateService.getParamList(template.getId()));
			ext.setCount(ext.getParamList().size());
			exts.add(ext);
		}

		List<Map<String, Object>> groups = new ArrayList<>();
		for (TemplateGroupExt g : buildGroups(exts)) {
			List<Map<String, Object>> items = new ArrayList<>();
			for (TemplateExt ext : g.getTemplateExtList()) {
				Template t = ext.getTemplate();
				Map<String, Object> item = new LinkedHashMap<>();
				item.put("id", t.getId());
				item.put("name", t.getName());
				item.put("groupName", t.getGroupName());
				item.put("def", t.getDef());
				item.put("paramCount", ext.getCount());
				item.put("refCount", sqlHelper.findCountByQuery(new ConditionAndWrapper().eq("templateValue", t.getId()), Param.class));
				items.add(item);
			}
			Map<String, Object> group = new LinkedHashMap<>();
			group.put("groupName", g.getGroupName());
			group.put("displayName", g.getDisplayName());
			group.put("description", g.getDescription());
			group.put("templates", items);
			groups.add(group);
		}

		Map<String, String> groupI18n = new LinkedHashMap<>();
		for (String[] def : GROUP_DEFS) {
			groupI18n.put(def[0], def[1]);
		}

		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("groups", groups);
		obj.put("groupOptions", buildGroupOptions());
		obj.put("groupI18n", groupI18n);
		return renderSuccess(obj);
	}

	@Mapping("addOver")
	public JsonResult addOver(Template template, String paramJson) {

		if (StrUtil.isEmpty(template.getId())) {
			Long count = templateService.getCountByName(template.getName());
			if (count > 0) {
				return renderError(m.get("templateStr.sameName"));
			}
		} else {
			Long count = templateService.getCountByNameWithOutId(template.getName(), template.getId());
			if (count > 0) {
				return renderError(m.get("templateStr.sameName"));
			}
			// Preserve existing groupName when editing
			Template existing = sqlHelper.findById(template.getId(), Template.class);
			if (existing != null && StrUtil.isBlank(template.getGroupName())) {
				template.setGroupName(existing.getGroupName());
			}
		}

		List<Param> params = JSONUtil.toList(JSONUtil.parseArray(paramJson), Param.class);

		// def 多選：正規化 + 依參數剔除非法層級（不信前端勾選）
		template.setDef(TemplateDefUtils.normalizeAndFilter(template.getDef(), params));

		templateService.addOver(template, params);

		return renderSuccess();
	}

	/**
	 * 依目前參數名回傳允許的自動套用層級（供 UI 禁用非法 tag）。
	 * body: { "names": ["if","add_header"] } 或 query names=if,add_header
	 */
	@Mapping("allowedDefs")
	public JsonResult allowedDefs(String names, String paramJson) {
		List<String> nameList = new ArrayList<>();
		if (StrUtil.isNotEmpty(paramJson)) {
			try {
				List<Param> params = JSONUtil.toList(JSONUtil.parseArray(paramJson), Param.class);
				for (Param p : params) {
					if (p != null && StrUtil.isNotEmpty(p.getName())) {
						nameList.add(p.getName());
					}
				}
			} catch (Exception ignored) {
				// fall through
			}
		}
		if (nameList.isEmpty() && StrUtil.isNotEmpty(names)) {
			for (String n : names.split("[,;\\s]+")) {
				if (StrUtil.isNotEmpty(n)) {
					nameList.add(n);
				}
			}
		}
		return renderSuccess(TemplateDefUtils.allowedContextsFromNames(nameList));
	}

	@Mapping("detail")
	public JsonResult detail(String id) {
		Template template = sqlHelper.findById(id, Template.class);
		TemplateExt templateExt = new TemplateExt();
		templateExt.setTemplate(template);

		List<Param> paramList = templateService.getParamList(template.getId());
		templateExt.setParamList(paramList);
		templateExt.setCount(paramList.size());
		// 附帶允許層級，減少前端再猜
		// 透過 map 包一層會破壞既有 detail 形狀；前端用參數自算即可。保留 detail 相容。

		return renderSuccess(templateExt);
	}

	@Mapping("del")
	public JsonResult del(String id) {

		templateService.del(id);
		return renderSuccess();
	}

	@Mapping("getTemplate")
	public JsonResult getTemplate() {

		return renderSuccess(sqlHelper.findAll(Template.class));
	}

}
