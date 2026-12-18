package com.cym.controller.adminPage;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.TreeMap;

import org.noear.snack4.Feature;
import org.noear.snack4.ONode;
import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;

import com.cym.config.VersionConfig;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.model.Version;
import com.cym.service.SettingService;
import com.cym.utils.BaseController;

import cn.hutool.core.util.StrUtil;

/**
 * Vue 外框的資料端點：品牌、語言、字典、帳號、目前節點、新版與側欄選單。
 * 路徑在主控端執行，不轉發給遠端節點（見 AppFilter 的轉發排除）。
 */
@Controller
@Mapping("/adminPage/shell")
public class ShellController extends BaseController {
	@Inject
	SettingService settingService;
	@Inject
	VersionConfig versionConfig;
	@Inject("${solon.app.name}")
	String projectName;

	/** 外框只取這幾個前綴的字典 */
	static final List<String> MESSAGE_PREFIXES = List.of("shellStr", "commonStr", "menuStr", "geoipStr", "nginxStr",
			"aiStr", "baseStr");

	@Mapping("bootstrap")
	public void bootstrap(Context ctx) {
		// snack4 預設丟掉值為 null 的鍵；update、brand.logoUrl 要保留鍵，所以寫出 null
		ctx.outputAsJson(ONode.serialize(renderSuccess(bootstrapData(ctx)), Feature.Write_Nulls));
		ctx.setRendered(true);
	}

	Map<String, Object> bootstrapData(Context ctx) {
		String lang = I18nController.resolveLang(settingService.get("lang"));
		Properties properties = m.getProperties();
		if ("en_US".equals(lang)) {
			properties = m.getPropertiesEN();
		}
		if ("zh_TW".equals(lang)) {
			properties = m.getPropertiesTW();
		}

		Admin admin = ctx.session("admin") instanceof Admin a ? a : null;
		Map<String, Object> adminInfo = new LinkedHashMap<>();
		adminInfo.put("name", admin == null || admin.getName() == null ? "" : admin.getName());
		adminInfo.put("type", admin == null || admin.getType() == null ? 1 : admin.getType());
		boolean superAdmin = Integer.valueOf(0).equals(adminInfo.get("type"));

		Map<String, Object> brand = new LinkedHashMap<>();
		if (StrUtil.isNotBlank(settingService.get("brandLogoExt"))) {
			brand.put("hasLogo", true);
			brand.put("logoUrl", "/adminPage/admin/logo?v=" + System.currentTimeMillis());
		} else {
			brand.put("hasLogo", false);
			brand.put("logoUrl", null);
		}

		Version newVersion = versionConfig.getNewVersion();
		Map<String, Object> update = null;
		if (newVersion != null) {
			update = new LinkedHashMap<>();
			update.put("version", newVersion.getVersion());
			update.put("url", newVersion.getUrl());
		}

		Map<String, Object> menu = new LinkedHashMap<>();
		menu.put("groups", menuGroups(superAdmin));

		Map<String, Object> data = new LinkedHashMap<>();
		data.put("projectName", projectName);
		data.put("currentVersion", versionConfig.currentVersion);
		data.put("brand", brand);
		data.put("lang", lang);
		data.put("messages", shellMessages(properties));
		data.put("admin", adminInfo);
		data.put("node", node((String) ctx.session("localType"), ctx.session("remote") instanceof Remote r ? r : null,
				m.get("remoteStr.local")));
		data.put("update", update);
		data.put("menu", menu);
		return data;
	}

	static Map<String, Object> node(String localType, Remote remote, String localLabel) {
		Map<String, Object> node = new LinkedHashMap<>();
		if ("remote".equals(localType)) {
			node.put("kind", "remote");
			if (remote == null) {
				node.put("label", "");
			} else {
				node.put("label", StrUtil.isNotBlank(remote.getDescr()) ? remote.getDescr()
						: remote.getIp() + ":" + remote.getPort());
			}
		} else if ("local".equals(localType)) {
			node.put("kind", "local");
			node.put("label", localLabel);
		} else {
			node.put("kind", "local");
			node.put("label", "");
		}
		return node;
	}

	static Map<String, String> shellMessages(Properties properties) {
		Map<String, String> messages = new TreeMap<>();
		for (Map.Entry<String, String> entry : I18nController.toMessages(properties).entrySet()) {
			for (String prefix : MESSAGE_PREFIXES) {
				if (entry.getKey().startsWith(prefix + ".")) {
					messages.put(entry.getKey(), entry.getValue());
					break;
				}
			}
		}
		return messages;
	}

	/** 與 menu.html 逐項對齊；superAdmin=false 不含管理員與 SSO */
	static List<Map<String, Object>> menuGroups(boolean superAdmin) {
		List<Map<String, Object>> nodeItems = new ArrayList<>();
		nodeItems.add(item("monitor", "/adminPage/monitor", "chart-screen", null, true));
		nodeItems.add(item("basic", "/adminPage/basic", "set", null, false));
		nodeItems.add(item("http", "/adminPage/http", "website", null, false));
		nodeItems.add(item("server", "/adminPage/server", "transfer", null, false));
		nodeItems.add(item("stream", "/adminPage/stream", "share", null, false));
		nodeItems.add(item("upstream", "/adminPage/upstream", "cols", null, true));
		nodeItems.add(item("conf", "/adminPage/conf", "ok-circle", null, false, "/adminPage/bak"));
		nodeItems.add(item("template", "/adminPage/template", "template", null, false));
		nodeItems.add(item("siteResource", "/adminPage/siteResource", "folder", null, false, "/adminPage/www",
				"/adminPage/password"));
		nodeItems.add(item("protectionCert", "/adminPage/protectionCert", "auz", null, false, "/adminPage/cert",
				"/adminPage/denyAllow"));
		nodeItems.add(item("crowdsecGuard", "/adminPage/crowdsecGuard", "vercode", null, false));
		nodeItems.add(item("log", "/adminPage/log", "log", null, false, "/adminPage/log/tail"));
		nodeItems.add(item("operateLog", "/adminPage/operateLog", "list", null, false));
		nodeItems.add(item("export", "/adminPage/export", "export", null, false));

		List<Map<String, Object>> systemItems = new ArrayList<>();
		systemItems.add(item("remote", "/adminPage/remote", "console", null, false));
		if (superAdmin) {
			systemItems.add(item("admin", "/adminPage/admin", "group", null, false));
			systemItems.add(item("sso", "/adminPage/sso", "key", null, false));
		}
		Map<String, Object> doc = item("doc", "/doc/api.html", "read", "_blank", false);
		systemItems.add(doc);

		List<Map<String, Object>> groups = new ArrayList<>();
		Map<String, Object> g1 = new LinkedHashMap<>();
		g1.put("key", "node");
		g1.put("dynamic", "nodeLabel");
		g1.put("icon", "layui-icon-engine");
		g1.put("items", nodeItems);
		groups.add(g1);
		Map<String, Object> g2 = new LinkedHashMap<>();
		g2.put("key", "system");
		g2.put("labelKey", "menuStr.remoteTitle");
		g2.put("icon", "layui-icon-set-fill");
		g2.put("items", systemItems);
		groups.add(g2);
		return groups;
	}

	private static Map<String, Object> item(String key, String path, String icon, String target, boolean separatorAfter,
			String... activePaths) {
		Map<String, Object> item = new LinkedHashMap<>();
		item.put("key", key);
		item.put("labelKey", "menuStr." + key);
		item.put("path", path);
		item.put("icon", "layui-icon-" + icon);
		item.put("target", target);
		item.put("separatorAfter", separatorAfter);
		item.put("activePaths", List.of(activePaths));
		return item;
	}
}
