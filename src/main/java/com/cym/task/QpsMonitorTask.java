package com.cym.task;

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
	/** 從第一次排程觸發起算，這段時間內不處理 pending */
	static final long STARTUP_GRACE_MS = 60_000L;

	@Inject
	StatusEndpointApplier statusEndpointApplier;
	@Inject
	DashboardQpsCollector dashboardQpsCollector;

	/** 單調遞增的毫秒時鐘 */
	LongSupplier nowMs = () -> System.nanoTime() / 1_000_000L;
	/** 第一次觸發 applyPending 的時間；尚未觸發為 null */
	private Long firstTriggerMs;

	@Scheduled(cron = "15 * * * * ?")
	public void applyPending() {
		if (!graceOver()) {
			return;
		}
		try {
			statusEndpointApplier.checkPending();
		} catch (RuntimeException e) {
			logger.warn("qps monitor apply check failed: {}", e.getClass().getSimpleName());
		}
	}

	/** 第一次呼叫時記下時間；距第一次呼叫滿 STARTUP_GRACE_MS 才回 true */
	private synchronized boolean graceOver() {
		long now = nowMs.getAsLong();
		if (firstTriggerMs == null) {
			firstTriggerMs = now;
		}
		return now - firstTriggerMs >= STARTUP_GRACE_MS;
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
