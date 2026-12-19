package com.cym.config;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

import org.slf4j.Logger;

import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.ListenPortRule;
import com.cym.utils.ServerInputValidator;

import cn.hutool.json.JSONUtil;

/**
 * Startup scan of stored server and location rows. Read-only: nothing is written back, field values
 * are never logged, and each invalid row becomes one English log line naming the first bad field.
 */
final class ServerDataScan {
	private static final Pattern PLAIN_ID = Pattern.compile("^[A-Za-z0-9._-]{1,64}$");
	private static final String TAIL = " is invalid; edit it on the Reverse Proxy page";

	private ServerDataScan() {
	}

	/** Lines to log, servers first, then locations, each in findAll order. Writes nothing. */
	static List<String> run(SqlHelper sqlHelper) {
		List<Server> servers = sqlHelper.findAll(Server.class);
		List<Location> locations = sqlHelper.findAll(Location.class);

		List<String> lines = new ArrayList<>();
		for (Server server : servers) {
			String field = ServerInputValidator.firstInvalidServerField(server, ServerInputValidator.rewriteActive(server));
			if (!ListenPortRule.canGenerate(server)) {
				lines.add("Server data check: server " + id(server.getId()) + " listen cannot be generated"
						+ (field != null ? ", field " + field + TAIL : "; edit it on the Reverse Proxy page"));
			} else if (field != null) {
				lines.add("Server data check: server " + id(server.getId()) + " field " + field + TAIL);
			}
		}
		for (Location location : locations) {
			String field = ServerInputValidator.firstInvalidLocationField(location, true);
			if (field != null) {
				lines.add("Server data check: location " + id(location.getId()) + " of server " + id(location.getServerId())
						+ " field " + field + TAIL);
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
			logger.warn("Server data check failed: {}", JSONUtil.quote(String.valueOf(e)));
			return -1;
		}
		for (String line : lines) {
			logger.warn("{}", line);
		}
		logger.info("Server data check: {} issue(s)", lines.size());
		return lines.size();
	}

	private static String id(String value) {
		if (value == null) {
			return "null";
		}
		return PLAIN_ID.matcher(value).matches() ? value : JSONUtil.quote(value);
	}
}
