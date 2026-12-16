package com.cym.utils;

import java.math.BigInteger;
import java.util.Set;
import java.util.regex.Pattern;

import com.cym.ext.AsycPack;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;

import cn.hutool.core.bean.BeanUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** Validate raw values before Hutool conversion, then normalize the bound rows before writing. */
public final class UpstreamPackValidator {
	private static final String UPSTREAMS = "upstreamList";
	private static final String SERVERS = "upstreamServerList";
	private static final Pattern PROXY_TYPE = Pattern.compile("0*[01]");

	private UpstreamPackValidator() {
	}

	/** One-based row index, or null together with field for a list error. */
	public record Rejection(String list, Integer index, String field) {}

	public static Rejection checkRaw(JSONObject rawPack) {
		String alias = firstAlias(rawPack, AsycPack.class);
		if (alias != null) {
			return new Rejection(alias, null, null);
		}
		Object rows = rawPack.get(UPSTREAMS);
		if (JSONUtil.isNull(rows)) {
			return null; // ConfService skips both lists in this case.
		}
		if (!(rows instanceof JSONArray upstreams)) {
			return new Rejection(UPSTREAMS, null, null);
		}
		if (!(rawPack.get(SERVERS) instanceof JSONArray servers)) {
			return new Rejection(SERVERS, null, null);
		}
		for (int i = 0; i < upstreams.size(); i++) {
			if (!(upstreams.get(i) instanceof JSONObject row)) {
				return new Rejection(UPSTREAMS, i + 1, "name");
			}
			String field = firstAlias(row, Upstream.class);
			if (field != null) {
				return new Rejection(UPSTREAMS, i + 1, field);
			}
			if (!validProxyType(row.get("proxyType"))) {
				return new Rejection(UPSTREAMS, i + 1, "proxyType");
			}
		}
		for (int i = 0; i < servers.size(); i++) {
			if (!(servers.get(i) instanceof JSONObject row)) {
				return new Rejection(SERVERS, i + 1, "port");
			}
			String field = firstAlias(row, UpstreamServer.class);
			if (field == null) {
				field = UpstreamInputValidator.firstInvalidNumericField(row);
			}
			if (field != null) {
				return new Rejection(SERVERS, i + 1, field);
			}
		}
		return null;
	}

	// Match Hutool's exact-then-camel lookup. A later alias can overwrite an already checked value.
	private static String firstAlias(JSONObject object, Class<?> type) {
		Set<String> properties = BeanUtil.getBeanDesc(type).getPropMap(false).keySet();
		for (String key : object.keySet()) {
			if (properties.contains(key)) {
				continue;
			}
			String property = StrUtil.toCamelCase(key);
			if (type == AsycPack.class && !UPSTREAMS.equals(property) && !SERVERS.equals(property)) {
				continue;
			}
			if (properties.contains(property)) {
				return property;
			}
		}
		return null;
	}

	private static boolean validProxyType(Object value) {
		if (JSONUtil.isNull(value) || (value instanceof String text && text.isEmpty())) {
			return true;
		}
		// Decimal and exponent tokens may stringify as integers. Check the parsed type first.
		return (value instanceof Integer || value instanceof Long || value instanceof BigInteger || value instanceof String)
				&& PROXY_TYPE.matcher(value.toString()).matches();
	}

	/** Only call with a bean bound from the same JSONObject that passed checkRaw. */
	public static Rejection checkBeans(AsycPack pack) {
		if (pack.getUpstreamList() == null) {
			return null;
		}
		int index = 0;
		for (Upstream row : pack.getUpstreamList()) {
			index++;
			String field = firstInvalidField(row, false);
			if (field != null) {
				return new Rejection(UPSTREAMS, index, field);
			}
		}
		index = 0;
		for (UpstreamServer row : pack.getUpstreamServerList()) {
			index++;
			String field = firstInvalidField(row);
			if (field != null) {
				return new Rejection(SERVERS, index, field);
			}
		}
		return null;
	}

	public static String firstInvalidField(Upstream upstream, boolean stored) {
		Integer proxyType = upstream.getProxyType();
		if (proxyType == null ? stored : proxyType != 0 && proxyType != 1) {
			return "proxyType";
		}
		if (!upstream.isBlockMode()) {
			UpstreamInputValidator.normalize(upstream);
			return UpstreamInputValidator.firstInvalidTextField(upstream, false);
		}
		String name = upstream.getName();
		if (name == null || name.trim().isEmpty()) {
			return "name";
		}
		upstream.setName(name.trim());
		if (upstream.getRawContent() == null) {
			upstream.setRawContent("");
		}
		try {
			NginxBlockCodec.validate("upstream " + upstream.getName(), upstream.getRawContent(),
					Integer.valueOf(1).equals(proxyType) ? "stream-upstream" : "http-upstream");
		} catch (NginxBlockCodec.BlockException invalidBlock) {
			return "rawContent";
		}
		return null;
	}

	public static String firstInvalidField(UpstreamServer server) {
		String field = UpstreamInputValidator.firstInvalidNumericField(server);
		if (field != null) {
			return field;
		}
		UpstreamInputValidator.normalize(server);
		return UpstreamInputValidator.firstInvalidTextField(server);
	}

	public static String message(MessageUtils m, Rejection r) {
		if (r.index() == null) {
			return MessageArgs.fillArgs(m.get("exportStr.packUpstreamListInvalid"), r.list());
		}
		return MessageArgs.fillArgs(m.get("exportStr.packUpstreamInvalid"), r.list(), r.index(), r.field());
	}
}
