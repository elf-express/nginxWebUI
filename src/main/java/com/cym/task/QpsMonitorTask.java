package com.cym.task;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.noear.solon.scheduling.annotation.Scheduled;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.service.DashboardQpsCollector;
import com.cym.service.StatusEndpointApplier;

/** 首頁 QPS 監控（E-485）：每分鐘處理 pending 的套用（第一次觸發略過），每 5 秒採樣一次；例外只記類別名稱，不往外丟 */
@Component
public class QpsMonitorTask {
	private static final Logger logger = LoggerFactory.getLogger(QpsMonitorTask.class);

	@Inject
	StatusEndpointApplier statusEndpointApplier;
	@Inject
	DashboardQpsCollector dashboardQpsCollector;

	/** applyPending 是否已被觸發過 */
	private boolean triggered;

	@Scheduled(cron = "15 * * * * ?")
	public void applyPending() {
		if (firstTrigger()) {
			return;
		}
		try {
			statusEndpointApplier.checkPending();
		} catch (RuntimeException e) {
			logger.warn("qps monitor apply check failed: {}", e.getClass().getSimpleName());
		}
	}

	/** 第一次呼叫回 true，之後都回 false */
	private synchronized boolean firstTrigger() {
		if (triggered) {
			return false;
		}
		triggered = true;
		return true;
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
