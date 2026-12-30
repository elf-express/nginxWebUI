package com.cym.controller.adminPage;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.Server;
import com.cym.service.DashboardService;
import com.cym.service.StatusEndpointApplier;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.StrUtil;

/** 首頁儀表板（E-381）：流量與 WAF 事件的快照 */
@Controller
@Mapping("/adminPage/dashboard")
public class DashboardController extends BaseController {
	private static final Logger logger = LoggerFactory.getLogger(DashboardController.class);
	static final String INVALID_SECONDS = "invalid_seconds";
	static final String INVALID_SERVER = "invalid_server";

	@Inject
	DashboardService dashboardService;
	@Inject
	StatusEndpointApplier statusEndpointApplier;

	/** serverId 空白表示全部站台；seconds 只接受 3600、86400、604800，空白為 86400 */
	@Mapping("snapshot")
	public JsonResult snapshot(String serverId, Integer seconds) {
		Integer span = span(seconds);
		if (span == null) {
			return renderError(INVALID_SECONDS);
		}
		String id = StrUtil.trimToEmpty(serverId);
		// 指定站台時才取站台清單，且只取一次，驗證與快照篩選共用
		List<Server> servers = id.isEmpty() ? List.of() : dashboardService.servers();
		if (!id.isEmpty() && !DashboardService.isSelectable(servers, id)) {
			return renderError(INVALID_SERVER);
		}
		return renderSuccess(dashboardService.snapshot(id, span, Instant.now(), servers));
	}

	/** 只有 WAF 區段的趨勢（E-939）；serverId 規則同 snapshot，seconds 規則見 {@link #customSpan}，沒有預設值 */
	@Mapping("wafTrend")
	public JsonResult wafTrend(String serverId, Integer seconds) {
		Integer span = customSpan(seconds, dashboardService.wafRetentionDays());
		if (span == null) {
			return renderError(INVALID_SECONDS);
		}
		String id = StrUtil.trimToEmpty(serverId);
		List<Server> servers = id.isEmpty() ? List.of() : dashboardService.servers();
		if (!id.isEmpty() && !DashboardService.isSelectable(servers, id)) {
			return renderError(INVALID_SERVER);
		}
		return renderSuccess(dashboardService.wafTrend(id, span, Instant.now(), servers));
	}

	/** 可選站台：與 snapshot 驗證 serverId 用同一份清單與 {@link DashboardService#isSelectable(Server)} 判定 */
	@Mapping("servers")
	public JsonResult servers() {
		List<Map<String, String>> list = new ArrayList<>();
		for (Server s : dashboardService.servers()) {
			if (DashboardService.isSelectable(s)) {
				Map<String, String> row = new LinkedHashMap<>();
				row.put("id", s.getId());
				row.put("name", label(s));
				list.add(row);
			}
		}
		return renderSuccess(list);
	}

	/** 站名；serverName 與 descr 都空白時用 id */
	static String label(Server s) {
		String name = CrowdSecGuardController.serverLabel(s);
		return StrUtil.isBlank(name) ? s.getId() : name;
	}

	/** 期間（秒）；null 為預設值，不在允許清單內回 null */
	static Integer span(Integer seconds) {
		if (seconds == null) {
			return DashboardService.DEFAULT_SPAN;
		}
		return DashboardService.SPANS.contains(seconds) ? seconds : null;
	}

	/** 自訂期間（秒）：3600 的正整數倍，最長到保留天數；其餘（含 null）回 null */
	static Integer customSpan(Integer seconds, int retentionDays) {
		if (seconds == null || seconds < 3600 || seconds % 3600 != 0 || seconds > retentionDays * 86400L) {
			return null;
		}
		return seconds;
	}

	/** 首頁全站 QPS（E-485）：唯讀，前端每 5 秒輪詢 */
	@Mapping("qps")
	public JsonResult qps() {
		return renderSuccess(dashboardService.qpsSection());
	}

	/** 重新套用監控端點，等交易結束後回傳最新區段；看遠端節點時不動本機 nginx */
	@Mapping("qpsRetry")
	public JsonResult qpsRetry() {
		if (!dashboardService.viewingRemote()) {
			runQuietly("retry", statusEndpointApplier::retry);
		}
		return renderSuccess(dashboardService.qpsSection());
	}

	/** 停用監控端點，等交易結束後回傳最新區段；看遠端節點時不動本機 nginx */
	@Mapping("qpsDisable")
	public JsonResult qpsDisable() {
		if (!dashboardService.viewingRemote()) {
			runQuietly("disable", statusEndpointApplier::disable);
		}
		return renderSuccess(dashboardService.qpsSection());
	}

	/** 執行監控端點動作；例外只記類別名稱，結果由回傳的區段呈現 */
	private static void runQuietly(String action, Runnable task) {
		try {
			task.run();
		} catch (RuntimeException e) {
			logger.warn("qps monitor {} failed: {}", action, e.getClass().getSimpleName());
		}
	}
}
