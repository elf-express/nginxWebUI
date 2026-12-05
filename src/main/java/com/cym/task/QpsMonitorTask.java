package com.cym.task;

import java.lang.management.ManagementFactory;
import java.util.function.LongSupplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.noear.solon.scheduling.annotation.Scheduled;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.service.DashboardQpsCollector;
import com.cym.service.StatusEndpointApplier;

/** 首頁 QPS 監控（E-485）：每分鐘處理 pending 的套用，每 5 秒採樣一次；例外只記類別名稱，不往外丟 */
@Component
public class QpsMonitorTask {
	private static final Logger logger = LoggerFactory.getLogger(QpsMonitorTask.class);
	/** 啟動時 InitConfig 會非同步重啟 nginx，這段期間不套用 */
	static final long STARTUP_GRACE_MS = 60_000L;

	@Inject
	StatusEndpointApplier statusEndpointApplier;
	@Inject
	DashboardQpsCollector dashboardQpsCollector;

	LongSupplier uptimeMs = () -> ManagementFactory.getRuntimeMXBean().getUptime();

	@Scheduled(cron = "15 * * * * ?")
	public void applyPending() {
		if (uptimeMs.getAsLong() < STARTUP_GRACE_MS) {
			return;
		}
		try {
			statusEndpointApplier.checkPending();
		} catch (RuntimeException e) {
			logger.warn("qps monitor apply check failed: {}", e.getClass().getSimpleName());
		}
	}

	@Scheduled(cron = "0/5 * * * * ?")
	public void sample() {
		try {
			dashboardQpsCollector.tick();
		} catch (RuntimeException e) {
			logger.debug("qps monitor sample failed: {}", e.getClass().getSimpleName());
		}
	}
}
