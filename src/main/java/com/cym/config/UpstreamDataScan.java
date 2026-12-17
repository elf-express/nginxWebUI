package com.cym.config;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.HashMap;
import java.util.regex.Pattern;

import org.slf4j.Logger;

import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.UpstreamPackValidator;

import cn.hutool.core.bean.BeanUtil;
import cn.hutool.json.JSONUtil;

/**
 * Startup scan of stored upstream rows. Read-only: every row is copied before it is validated,
 * nothing is written back, and each invalid row becomes one English log line.
 */
final class UpstreamDataScan {
	private static final Pattern PLAIN_ID = Pattern.compile("^[A-Za-z0-9._-]{1,64}$");
	private static final String TAIL = "; edit it on the Upstream page";

	private UpstreamDataScan() {
	}

	/** Lines to log, upstream rows first, then servers, each in findAll order. Writes nothing. */
	static List<String> run(SqlHelper sqlHelper) {
		List<Upstream> upstreams = sqlHelper.findAll(Upstream.class);
		List<UpstreamServer> servers = sqlHelper.findAll(UpstreamServer.class);
		Map<String, Upstream> byId = new HashMap<>();
		for (Upstream upstream : upstreams) {
			if (upstream.getId() != null) {
				byId.putIfAbsent(upstream.getId(), upstream);
			}
		}

		List<String> lines = new ArrayList<>();
		for (Upstream upstream : upstreams) {
			String field = UpstreamPackValidator.firstInvalidField(BeanUtil.copyProperties(upstream, Upstream.class), true);
			if (field != null) {
				lines.add("Invalid upstream data: upstream " + text(upstream.getName()) + " (id=" + id(upstream.getId())
						+ ") field " + field + TAIL);
			}
		}
		for (UpstreamServer server : servers) {
			String field = UpstreamPackValidator.firstInvalidField(BeanUtil.copyProperties(server, UpstreamServer.class));
			if (field != null) {
				Upstream parent = server.getUpstreamId() == null ? null : byId.get(server.getUpstreamId());
				String parentName = parent == null ? "(missing)" : text(parent.getName());
				lines.add("Invalid upstream data: upstream " + parentName + " server " + text(server.getServer()) + ":"
						+ server.getPort() + " (id=" + id(server.getId()) + ") field " + field + TAIL);
			}
		}
		return lines;
	}

	/** Logs every line as a warning and one info summary; returns the count, or -1 when the scan failed. */
	static int report(SqlHelper sqlHelper, Logger logger) {
		List<String> lines;
		try {
			lines = run(sqlHelper);
		} catch (Exception e) {
			logger.warn("Upstream data check failed: {}", JSONUtil.quote(String.valueOf(e)));
			return -1;
		}
		for (String line : lines) {
			logger.warn("{}", line);
		}
		logger.info("Upstream data check: {} invalid row(s)", lines.size());
		return lines.size();
	}

	private static String text(String value) {
		return value == null ? "null" : JSONUtil.quote(value);
	}

	private static String id(String value) {
		return value != null && PLAIN_ID.matcher(value).matches() ? value : text(value);
	}
}
