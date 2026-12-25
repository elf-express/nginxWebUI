package com.cym.utils;

import java.util.List;
import java.util.Set;

import com.cym.ext.AsycPack;
import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.utils.UpstreamPackValidator.Rejection;

import cn.hutool.core.bean.BeanUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/**
 * E-644：匯入與同步寫入前檢查 serverList、locationList。先查原始 JSON 的結構，綁定後就地整理頭尾，
 * 整理後仍不合格就整包拒絕。不檢查埠格式：壞埠的站台由產生端自己略過。
 */
public final class ServerPackValidator {
	private static final String SERVERS = "serverList";
	private static final String LOCATIONS = "locationList";

	private ServerPackValidator() {
	}

	/** 只讀原始 JSON；serverList 的 null 列放行，由 ImportFileGuard 回報。 */
	public static Rejection checkRaw(JSONObject rawPack) {
		String alias = firstAlias(rawPack, AsycPack.class, Set.of(SERVERS, LOCATIONS));
		if (alias != null) {
			return new Rejection(alias, null, null);
		}
		Object rows = rawPack.get(SERVERS);
		if (JSONUtil.isNull(rows)) {
			return null; // ConfService skips both lists in this case.
		}
		if (!(rows instanceof JSONArray servers)) {
			return new Rejection(SERVERS, null, null);
		}
		if (!(rawPack.get(LOCATIONS) instanceof JSONArray locations)) {
			return new Rejection(LOCATIONS, null, null);
		}
		for (int i = 0; i < servers.size(); i++) {
			Object value = servers.get(i);
			if (JSONUtil.isNull(value)) {
				continue;
			}
			String field = value instanceof JSONObject row ? firstAlias(row, Server.class, null) : "id";
			if (field != null) {
				return new Rejection(SERVERS, i + 1, field);
			}
		}
		for (int i = 0; i < locations.size(); i++) {
			String field = locations.get(i) instanceof JSONObject row ? firstAlias(row, Location.class, null) : "path";
			if (field != null) {
				return new Rejection(LOCATIONS, i + 1, field);
			}
		}
		return null;
	}

	/** 先整理再檢查；只傳入由通過 checkRaw 的同一個 JSONObject 綁定的包。 */
	public static Rejection checkBeans(String home, AsycPack pack) {
		if (pack.getServerList() == null) {
			return null;
		}
		int index = 0;
		for (Server server : pack.getServerList()) {
			index++;
			String field = server == null ? "id" : firstInvalidField(home, server);
			if (field != null) {
				return new Rejection(SERVERS, index, field);
			}
		}
		List<Location> locations = pack.getLocationList();
		if (locations == null) {
			return new Rejection(LOCATIONS, null, null);
		}
		index = 0;
		for (Location location : locations) {
			index++;
			if (location != null) {
				tidyFields(location);
			}
			String field = ServerInputValidator.firstInvalidLocationField(location, true);
			if (field != null) {
				return new Rejection(LOCATIONS, index, field);
			}
		}
		return null;
	}

	public static String message(MessageUtils m, Rejection r) {
		if (r.index() == null) {
			return MessageArgs.fillArgs(m.get("exportStr.packServerListInvalid"), r.list());
		}
		return MessageArgs.fillArgs(m.get("exportStr.packServerInvalid"), r.list(), r.index(), r.field());
	}

	private static String firstInvalidField(String home, Server server) {
		tidyFields(server);
		// proxyType 的預設與略過改存的路徑只用來判斷，不能寫回資料。
		Server copy = BeanUtil.copyProperties(server, Server.class);
		if (copy.getProxyType() == null) {
			copy.setProxyType(0);
		}
		if (ImportFileGuard.needsRelocation(home, server.getPem(), server.getPemStr())) {
			copy.setPem(null);
		}
		if (ImportFileGuard.needsRelocation(home, server.getKey(), server.getKeyStr())) {
			copy.setKey(null);
		}
		return ServerInputValidator.firstInvalidServerField(copy, ServerInputValidator.rewriteActive(copy));
	}

	private static void tidyFields(Server server) {
		server.setServerName(tidyServerName(server.getServerName()));
		server.setListen(tidy(server.getListen()));
		server.setRewriteListen(tidy(server.getRewriteListen()));
		server.setProtocols(tidy(server.getProtocols()));
		server.setDescr(tidyDescr(server.getDescr()));
	}

	private static void tidyFields(Location location) {
		location.setPath(tidy(location.getPath()));
		location.setValue(tidy(location.getValue()));
		location.setUpstreamType(tidy(location.getUpstreamType()));
		location.setUpstreamPath(tidy(location.getUpstreamPath()));
		location.setHeaderHost(tidy(location.getHeaderHost()));
		location.setReturnUrl(tidy(location.getReturnUrl()));
		location.setRootType(tidy(location.getRootType()));
		location.setRootPage(tidy(location.getRootPage()));
		location.setDescr(tidyDescr(location.getDescr()));
	}

	/** 去掉開頭空白，再去掉結尾交錯的空白與分號。用索引掃描，不用會回溯的正規表示式。 */
	static String tidy(String value) {
		if (value == null) {
			return null;
		}
		int start = 0;
		int end = value.length();
		while (start < end && isNginxBlank(value.charAt(start))) {
			start++;
		}
		while (end > start && (isNginxBlank(value.charAt(end - 1)) || value.charAt(end - 1) == ';')) {
			end--;
		}
		return value.substring(start, end);
	}

	/** 同後台存檔的正規化，再去掉結尾的分號與 trim 會去掉的字元，重跑結果才會相同。 */
	static String tidyServerName(String value) {
		if (value == null) {
			return null;
		}
		String name = ConfValueUtils.normalizeServerName(value);
		int end = name.length();
		while (end > 0 && (name.charAt(end - 1) <= ' ' || name.charAt(end - 1) == ';')) {
			end--;
		}
		return name.substring(0, end);
	}

	/** 換行前連續的 CR 全部去掉；整段只有空格時存成空字串。 */
	static String tidyDescr(String value) {
		if (value == null) {
			return null;
		}
		StringBuilder text = new StringBuilder(value.length());
		boolean onlySpaces = true;
		for (int i = 0; i < value.length(); i++) {
			char c = value.charAt(i);
			if (c == '\n') {
				int end = text.length();
				while (end > 0 && text.charAt(end - 1) == '\r') {
					end--;
				}
				text.setLength(end);
			}
			onlySpaces &= c == ' ';
			text.append(c);
		}
		return onlySpaces ? "" : text.toString();
	}

	/** nginx 認的四種空白 */
	private static boolean isNginxBlank(char c) {
		return c == ' ' || c == '\t' || c == '\n' || c == '\r';
	}

	/** hutool 找不到正式鍵名時會改用駝峰比對，別名可能蓋掉已檢查的值；only 為 null 時比對全部屬性。 */
	private static String firstAlias(JSONObject object, Class<?> type, Set<String> only) {
		Set<String> properties = BeanUtil.getBeanDesc(type).getPropMap(false).keySet();
		for (String key : object.keySet()) {
			if (properties.contains(key)) {
				continue;
			}
			String property = StrUtil.toCamelCase(key);
			if (properties.contains(property) && (only == null || only.contains(property))) {
				return property;
			}
		}
		return null;
	}
}
