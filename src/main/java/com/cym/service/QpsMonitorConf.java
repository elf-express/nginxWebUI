package com.cym.service;

import java.util.regex.Pattern;

import com.cym.config.AdminCsrfGuard;

import cn.hutool.core.util.StrUtil;

/**
 * 首頁全站 QPS（E-485）的監控端點：設定鍵、狀態、原因代碼與 nginx server 區塊。
 * qpsMonitorState 是唯一閘門，只有 applying 與 applied 時產生的設定才帶監控區塊。
 */
public final class QpsMonitorConf {
	public static final String STATE_KEY = "qpsMonitorState";
	public static final String TOKEN_KEY = "qpsMonitorToken";
	public static final String PORT_KEY = "qpsMonitorPort";

	public static final String PENDING = "pending";
	public static final String APPLYING = "applying";
	public static final String APPLIED = "applied";
	public static final String DISABLED = "disabled";
	public static final String FAILED_PREFIX = "failed:";

	public static final int DEFAULT_PORT = 18081;
	public static final String PATH = "/__nginxwebui_status";
	public static final String TOKEN_HEADER = "X-NWU-Status-Token";

	public static final String PENDING_CHANGES = "pendingChanges";
	public static final String MODULE_MISSING = "moduleMissing";
	public static final String PORT_IN_USE = "portInUse";
	public static final String NGINX_NOT_RUNNING = "nginxNotRunning";
	public static final String APPLY_FAILED = "applyFailed";
	public static final String TOKEN_MISMATCH = "tokenMismatch";
	public static final String WARMING_UP = "warmingUp";
	public static final String SAMPLE_GAP = "sampleGap";
	public static final String REMOTE_NODE = "remoteNode";
	public static final String REASON_DISABLED = "disabled";

	private static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9_-]{32,128}");

	private QpsMonitorConf() {
	}

	/** 監控端點的埠與回應標頭 token */
	public record Endpoint(int port, String token) {
	}

	/** 目前狀態與端點；端點設定不合法時 endpoint 為 null */
	public record Settings(String state, Endpoint endpoint) {
	}

	public static Settings read(SettingService settingService) {
		return new Settings(settingService.get(STATE_KEY), endpoint(settingService.get(PORT_KEY), settingService.get(TOKEN_KEY)));
	}

	/** 埠須在 1024–65535，token 只能是 32–128 個 URL-safe 字元；不合法回 null */
	public static Endpoint endpoint(String port, String token) {
		if (token == null || !TOKEN.matcher(token).matches()) {
			return null;
		}
		int value = parsePort(port);
		return value < 0 ? null : new Endpoint(value, token);
	}

	/** 解析埠，須為 1024–65535 的整數；不合法回 -1 */
	private static int parsePort(String port) {
		if (port == null) {
			return -1;
		}
		int value;
		try {
			value = Integer.parseInt(port.trim());
		} catch (NumberFormatException e) {
			return -1;
		}
		return value < 1024 || value > 65535 ? -1 : value;
	}

	/** 產生設定時是否帶監控區塊 */
	public static boolean emitsBlock(String state) {
		return APPLYING.equals(state) || APPLIED.equals(state);
	}

	public static String failed(String reason) {
		return FAILED_PREFIX + reason;
	}

	public static boolean isFailed(String state) {
		return state != null && state.startsWith(FAILED_PREFIX);
	}

	/** 狀態對應的 unavailable 原因；applied 回 null，表示改看採樣結果 */
	public static String unavailableReason(String state, String pendingReason) {
		if (APPLIED.equals(state)) {
			return null;
		}
		if (DISABLED.equals(state)) {
			return REASON_DISABLED;
		}
		if (isFailed(state)) {
			return APPLY_FAILED;
		}
		return StrUtil.isNotBlank(pendingReason) ? pendingReason : PENDING_CHANGES;
	}

	/**
	 * 監控端點的 server 區塊。內層各行帶絕對縮排（server 內 8 格、location 內 12 格），
	 * 結尾的 } 由 ConfService.restoreRawBlocks 補上 http 層縮排。
	 * crowdSec 為 true 時在監控 location 內加一個空的 access_by_lua_block，取代 http 層的 access_by_lua_block。
	 */
	public static String render(int port, String token, boolean crowdSec) {
		if (endpoint(String.valueOf(port), token) == null) {
			throw new IllegalArgumentException("invalid qps monitor endpoint");
		}
		StringBuilder sb = new StringBuilder();
		sb.append("server {\n");
		sb.append("        listen 127.0.0.1:").append(port).append(";\n");
		sb.append("        access_log off;\n");
		sb.append("        location = ").append(PATH).append(" {\n");
		sb.append("            stub_status;\n");
		sb.append("            add_header ").append(TOKEN_HEADER).append(' ').append(token).append(" always;\n");
		if (crowdSec) {
			sb.append("            access_by_lua_block {\n");
			sb.append("                return\n");
			sb.append("            }\n");
		}
		sb.append("        }\n");
		sb.append("        location / {\n");
		sb.append("            return 404;\n");
		sb.append("        }\n");
		sb.append("}");
		return sb.toString();
	}

	/**
	 * 啟動時呼叫。qpsMonitorState 沒有值時補上缺少或不合法的 token 與埠，最後寫 pending；
	 * 已有值就不再初始化，只把上次中斷的 applying 退回 pending。
	 * 中斷時區塊若已寫進主檔，由 StatusEndpointApplier 的 enable 預檢驗證端點後直接記 applied。
	 */
	public static void migrate(SettingService settingService) {
		String state = settingService.get(STATE_KEY);
		if (state == null) {
			String token = settingService.get(TOKEN_KEY);
			if (token == null || !TOKEN.matcher(token).matches()) {
				settingService.set(TOKEN_KEY, AdminCsrfGuard.newToken());
			}
			if (parsePort(settingService.get(PORT_KEY)) < 0) {
				settingService.set(PORT_KEY, String.valueOf(DEFAULT_PORT));
			}
			settingService.set(STATE_KEY, PENDING);
		} else if (APPLYING.equals(state)) {
			settingService.set(STATE_KEY, PENDING);
		}
	}
}
