package com.cym.service.ai;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.model.Basic;
import com.cym.model.Http;
import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.model.Param;
import com.cym.service.OperateLogService;
import com.cym.service.ai.AiException.Code;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.ConfValueUtils;

import cn.hutool.core.util.StrUtil;

/** 把 AI 要改的那一行對回資料庫欄位（Basic／Http／Param），唯一且安全時才寫回 */
@Component
public class ConfSourceService {
	public static final String TYPE_BASIC = "basic";
	public static final String TYPE_HTTP = "http";
	public static final String TYPE_PARAM = "param";
	private static final Pattern DIRECTIVE = Pattern.compile("([a-z_][a-z0-9_]*)\\s+(\\S.*)");

	public record Candidate(String type, String id, String line, String scope, String page, boolean writable) {
	}

	public record Located(Candidate source, List<Candidate> candidates) {
	}

	@Inject
	SqlHelper sqlHelper;
	@Inject
	OperateLogService operateLogService;

	public static String normalize(String text) {
		return ConfValueUtils.stripTrailingSemicolons(StrUtil.nullToEmpty(text)).replaceAll("\\s+", " ").trim();
	}

	public static String[] splitDirective(String text) {
		String t = ConfValueUtils.stripTrailingSemicolons(StrUtil.nullToEmpty(text)).trim();
		if (t.isEmpty() || t.contains("\n") || t.contains("{") || t.contains("}") || t.contains(";")) {
			return null;
		}
		Matcher m = DIRECTIVE.matcher(t);
		return m.matches() ? new String[] { m.group(1), m.group(2).trim() } : null;
	}

	static String line(String name, String value) {
		String n = StrUtil.trimToEmpty(name);
		String v = ConfValueUtils.stripTrailingSemicolons(value);
		return n.isEmpty() ? v : v.isEmpty() ? n : n + " " + v;
	}

	static String paramScope(Param p) {
		if (StrUtil.isNotEmpty(p.getTemplateId())) {
			return "template";
		}
		if (StrUtil.isNotEmpty(p.getLocationId())) {
			return "location";
		}
		if (StrUtil.isNotEmpty(p.getServerId())) {
			return "server";
		}
		if (StrUtil.isNotEmpty(p.getUpstreamId())) {
			return "upstream";
		}
		return "other";
	}

	static String pageOf(String scope) {
		return switch (scope) {
		case "server", "location" -> "/adminPage/server";
		case "upstream" -> "/adminPage/upstream";
		case "template" -> "/adminPage/template";
		default -> "";
		};
	}

	private static boolean writableScope(String scope) {
		return "server".equals(scope) || "location".equals(scope) || "upstream".equals(scope);
	}

	/** 與 ConfService.buildConf 一致：停用的 Http 與靜態 ASN map 不會輸出 */
	static boolean httpEmitted(Http h) {
		if (h.getEnable() == null || !h.getEnable() || h.getName() == null) {
			return false;
		}
		return !("map".equals(h.getName()) && h.getValue() != null && h.getValue().contains("geoip2_data_asn"));
	}

	static boolean basicEmitted(Basic b) {
		return b.getName() != null && !"load_module".equals(b.getName().trim());
	}

	/** 與 ConfService.buildConf 一致：Param 的擁有者（server／location／upstream）必須存在且會被輸出 */
	private boolean paramEmitted(Param p) {
		if (StrUtil.isNotEmpty(p.getTemplateId())) {
			return true;
		}
		if (StrUtil.isNotEmpty(p.getLocationId())) {
			Location l = sqlHelper.findById(p.getLocationId(), Location.class);
			return l != null && Integer.valueOf(1).equals(l.getEnable()) && serverEnabled(l.getServerId());
		}
		if (StrUtil.isNotEmpty(p.getServerId())) {
			return serverEnabled(p.getServerId());
		}
		if (StrUtil.isNotEmpty(p.getUpstreamId())) {
			Upstream u = sqlHelper.findById(p.getUpstreamId(), Upstream.class);
			return u != null && !u.isBlockMode();
		}
		return false;
	}

	private boolean serverEnabled(String serverId) {
		if (StrUtil.isEmpty(serverId)) {
			return false;
		}
		Server s = sqlHelper.findById(serverId, Server.class);
		return s != null && s.getEnable() != null && s.getEnable();
	}

	public List<Candidate> candidates() {
		List<Candidate> list = new ArrayList<>();
		for (Basic b : sqlHelper.findAll(Basic.class)) {
			if (!basicEmitted(b)) {
				continue;
			}
			list.add(new Candidate(TYPE_BASIC, b.getId(), line(b.getName(), b.getValue()), "basic", "/adminPage/basic", true));
		}
		for (Http h : sqlHelper.findAll(Http.class)) {
			if (!httpEmitted(h)) {
				continue;
			}
			list.add(new Candidate(TYPE_HTTP, h.getId(), line(h.getName(), h.getValue()), "http", "/adminPage/http", StrUtil.isEmpty(h.getUnit())));
		}
		for (Param p : sqlHelper.findAll(Param.class)) {
			if (StrUtil.isNotEmpty(p.getTemplateValue()) || !paramEmitted(p)) {
				continue;
			}
			String scope = paramScope(p);
			list.add(new Candidate(TYPE_PARAM, p.getId(), line(p.getName(), p.getValue()), scope, pageOf(scope), writableScope(scope)));
		}
		return list;
	}

	public Located locate(String original, String replacement) {
		String target = normalize(original);
		List<Candidate> matched = new ArrayList<>();
		if (!target.isEmpty()) {
			for (Candidate c : candidates()) {
				if (normalize(c.line()).equals(target)) {
					matched.add(c);
				}
			}
		}
		Candidate source = null;
		if (matched.size() == 1 && matched.get(0).writable() && !StrUtil.nullToEmpty(original).strip().contains("\n")
				&& splitDirective(original) != null && splitDirective(replacement) != null) {
			source = matched.get(0);
		}
		return new Located(source, matched);
	}

	public synchronized void apply(String type, String id, String original, String replacement, String adminName) throws AiException {
		String[] parts = splitDirective(replacement);
		if (parts == null || splitDirective(original) == null) {
			throw new AiException(Code.NOT_WRITABLE);
		}
		String before;
		switch (StrUtil.nullToEmpty(type)) {
		case TYPE_BASIC -> {
			Basic b = sqlHelper.findById(id, Basic.class);
			if (b == null) {
				throw new AiException(Code.SOURCE_CHANGED);
			}
			if (!basicEmitted(b)) {
				throw new AiException(Code.NOT_WRITABLE);
			}
			before = line(b.getName(), b.getValue());
			requireSame(before, original);
			b.setName(parts[0]);
			b.setValue(parts[1]);
			sqlHelper.updateById(b);
		}
		case TYPE_HTTP -> {
			Http h = sqlHelper.findById(id, Http.class);
			if (h == null || h.getName() == null) {
				throw new AiException(Code.SOURCE_CHANGED);
			}
			if (!httpEmitted(h) || StrUtil.isNotEmpty(h.getUnit())) {
				throw new AiException(Code.NOT_WRITABLE);
			}
			before = line(h.getName(), h.getValue());
			requireSame(before, original);
			h.setName(parts[0]);
			h.setValue(parts[1]);
			sqlHelper.updateById(h);
		}
		case TYPE_PARAM -> {
			Param p = sqlHelper.findById(id, Param.class);
			if (p == null) {
				throw new AiException(Code.SOURCE_CHANGED);
			}
			if (StrUtil.isNotEmpty(p.getTemplateValue()) || !writableScope(paramScope(p)) || !paramEmitted(p)) {
				throw new AiException(Code.NOT_WRITABLE);
			}
			before = line(p.getName(), p.getValue());
			requireSame(before, original);
			p.setName(parts[0]);
			p.setValue(parts[1]);
			sqlHelper.updateById(p);
		}
		default -> throw new AiException(Code.NOT_WRITABLE);
		}
		String label = "[AI] " + type + " " + id + ": ";
		operateLogService.addLog(label + before, label + parts[0] + " " + parts[1], adminName);
	}

	private static void requireSame(String current, String original) throws AiException {
		if (!normalize(current).equals(normalize(original))) {
			throw new AiException(Code.SOURCE_CHANGED);
		}
	}
}
