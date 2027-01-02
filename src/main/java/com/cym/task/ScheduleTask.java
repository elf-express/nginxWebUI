package com.cym.task;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.noear.solon.scheduling.annotation.Scheduled;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.HaPortGuard;
import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.controller.adminPage.CertController;
import com.cym.controller.adminPage.ConfController;
import com.cym.controller.adminPage.RemoteController;
import com.cym.ext.HaConfig;
import com.cym.model.Cert;
import com.cym.model.DenyAllow;
import com.cym.model.Remote;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.service.AsnMetaService;
import com.cym.service.CreditService;
import com.cym.service.CrowdSecClient;
import com.cym.service.CrowdSecHubService;
import com.cym.service.CrowdSecWhitelistService;
import com.cym.service.DenyAllowService;
import com.cym.service.GeoipService;
import com.cym.service.HaAutoSyncService;
import com.cym.service.HaHeartbeat;
import com.cym.service.HaPeerService;
import com.cym.service.HaRekeyService;
import com.cym.service.HaRequestService;
import com.cym.service.HaService;
import com.cym.service.HaSyncService;
import com.cym.service.HttpService;
import com.cym.service.LogService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.service.WafEventSyncService;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.IpMatch;
import com.cym.utils.MessageArgs;
import com.cym.utils.MessageUtils;
import com.cym.utils.NginxUtils;
import com.cym.utils.SendMailUtils;
import com.cym.utils.TelnetUtils;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.core.date.DateUtil;
import cn.hutool.core.exceptions.ExceptionUtil;
import cn.hutool.core.lang.TypeReference;
import cn.hutool.core.util.StrUtil;
import cn.hutool.http.HttpUtil;
import cn.hutool.json.JSONUtil;

@Component
public class ScheduleTask {
	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject("${server.port}")
	Integer port;
	@Inject("${solon.logging.appender.file.maxHistory}")
	Integer maxHistory;
	@Inject
	SqlHelper sqlHelper;
	@Inject
	CertController certController;
	@Inject
	SettingService settingService;
	@Inject
	ConfController confController;
	@Inject
	RemoteController remoteController;
	@Inject
	RemoteService remoteService;
	@Inject
	UpstreamService upstreamService;
	@Inject
	LogService logInfoService;
	@Inject
	SendMailUtils sendMailUtils;
	@Inject
	HttpService httpService;
	@Inject
	DenyAllowService denyAllowService;
	@Inject
	GeoipService geoipService;
	@Inject
	AsnMetaService asnMetaService;
	@Inject
	MessageUtils m;
	@Inject
	HomeConfig homeConfig;
	@Inject
	VersionConfig versionConfig;
	@Inject
	CrowdSecWhitelistService crowdSecWhitelistService;
	@Inject
	CrowdSecClient crowdSecClient;
	@Inject
	CrowdSecHubService crowdSecHubService;
	@Inject
	WafEventSyncService wafEventSyncService;
	@Inject
	CreditService creditService;
	@Inject
	HaService haService;
	@Inject
	HaSyncService haSyncService;
	@Inject
	HaAutoSyncService haAutoSyncService;
	@Inject
	HaPeerService haPeerService;
	@Inject
	HaRekeyService haRekeyService;
	@Inject
	HaRequestService haRequestService;
	@Inject
	HaPortGuard haPortGuard;
	@Inject
	HaHeartbeat haPeerHeartbeat;

	// 舊版「CrowdSec 白名單」建立的 type=whitelist decision 清除一次（E-385）；CrowdSec 未設定或連不上就下次再試
	@Scheduled(cron = "0 */5 * * * ?")
	public void cleanupLegacyCrowdSecWhitelist() {
		if (crowdSecClient.isConfigured() && crowdSecClient.canRead()) {
			crowdSecWhitelistService.cleanupLegacyWhitelistDecisions();
		}
	}

	// 規則更新（E-982）：補寫主備錯開檔；規則目錄換新後重套已存的 WAF 調整
	@Scheduled(cron = "0 */5 * * * ?")
	public void crowdSecHubTasks() {
		crowdSecHubService.tick();
	}

	// WAF 事件同步（E-394）：每分鐘第 30 秒把 CrowdSec AppSec alert 抄進資料庫；沒有 machine 憑證時直接略過
	@Scheduled(cron = "30 * * * * ?")
	public void syncWafEvents() {
		wafEventSyncService.sync(System.currentTimeMillis());
	}

	// 每天 03:40 清掉超過保留天數（預設 30 天）的 WAF 事件
	@Scheduled(cron = "0 40 3 * * ?")
	public void cleanupWafEvents() {
		wafEventSyncService.cleanup(System.currentTimeMillis());
	}

	// 每天 03:50 清掉已過期的 creditKey
	@Scheduled(cron = "0 50 3 * * ?")
	public void cleanupExpiredCredits() {
		creditService.deleteExpired();
	}

	// --project.skipCreditRenew=true 關閉每小時換新節點 creditKey（E2E 用），預設開啟。
	@Inject("${project.skipCreditRenew:false}")
	Boolean skipCreditRenew;

	// 每小時第 17 分檢查一次，把滿 24 小時沒換的節點 creditKey 換新
	@Scheduled(cron = "0 17 * * * ?")
	public void renewCreditKeys() {
		if (Boolean.TRUE.equals(skipCreditRenew)) {
			return;
		}
		remoteService.renewCreditKeys(System.currentTimeMillis());
	}

	// 检查更新
	@Scheduled(cron = "0 0 0 * * ?")
	public void checkUpdate() {
		versionConfig.checkVersion();
	}

	// 每分鐘檢查需要從遠端抓取的 DenyAllow 黑名單
	// 邏輯：找出 fetchTime == 當下 HH:mm 且 sourceUrl 非空的清單，呼叫
	// DenyAllowService.refreshForSchedule() 更新 ip 與 lastFetchAt（與另一類型名單衝突時保留原 IP）。
	@Scheduled(cron = "0 * * * * ?")
	public void fetchDenyAllowLists() {
		String nowHHmm = DateUtil.format(new Date(), "HH:mm");
		List<DenyAllow> list = sqlHelper.findListByQuery(
				new ConditionAndWrapper().eq("fetchTime", nowHHmm), DenyAllow.class);

		for (DenyAllow da : list) {
			denyAllowService.refreshForSchedule(da);
		}
	}
		
	// GeoIP MMDB 自動下載：解決「排程只在 Docker cron、JAR 模式不會自動更新」的問題。
	// (a) 每日到 geoip.fetchTime（預設 03:00）下載全部；
	// (b) 每小時整點補抓「缺檔或過期（>7 天）」的庫（處理全新安裝 / 錯過時段）。
	// 下載走背景執行緒（City 約 60MB），避免卡住排程；同時只允許一個下載進行（鎖在 GeoipService，與手動下載共用）。

	// --project.skipGeoipFetch=true 關閉自動下載（E2E、離線環境用），預設開啟。
	@Inject("${project.skipGeoipFetch:false}")
	Boolean skipGeoipFetch;

	// --project.skipAsnMetaSync=true 關閉每日 ASN 目錄排程同步（E2E、離線環境用），預設開啟。
	@Inject("${project.skipAsnMetaSync:false}")
	Boolean skipAsnMetaSync;

	/** 這一分鐘該做什麼：all＝下載全部、stale＝只補缺檔／過期、null＝不下載（關閉或不在時段） */
	static String geoipFetchMode(boolean skip, String fetchTime, String nowHHmm) {
		if (skip) {
			return null;
		}
		if (nowHHmm.equals(fetchTime)) {
			return "all";
		}
		return nowHHmm.endsWith(":00") ? "stale" : null;
	}

	@Scheduled(cron = "0 * * * * ?")
	public void fetchGeoip() {
		String fetchTime = geoipService.getFetchTime(); // 已驗證 HH:mm，無效則 03:00（code review I-1）
		String nowHHmm = DateUtil.format(new Date(), "HH:mm");

		String mode = geoipFetchMode(Boolean.TRUE.equals(skipGeoipFetch), fetchTime, nowHHmm);
		if (mode == null) {
			return;
		}

		if (!geoipService.tryBeginDownload()) {
			return; // 已有下載進行中（排程或手動），跳過
		}
		final boolean doAll = "all".equals(mode);
		new Thread(() -> {
			try {
				if (doAll) {
					geoipService.download("all");
				} else {
					long weekAgo = System.currentTimeMillis() - 7L * 24 * 60 * 60 * 1000;
					for (String key : new String[] { "country", "city", "asn" }) {
						String updatedAt = settingService.get("geoip." + key + ".updatedAt");
						boolean stale = StrUtil.isBlank(updatedAt);
						if (!stale) {
							try {
								stale = Long.parseLong(updatedAt) < weekAgo;
							} catch (NumberFormatException e) {
								stale = true;
							}
						}
						if (stale) {
							geoipService.download(key);
						}
					}
				}
			} finally {
				geoipService.endDownload();
			}
		}, "geoip-download").start();
	}

	/** 這一分鐘該不該同步 ASN 目錄：關閉時一律 false；時間空白或格式不符用 04:15 */
	static boolean asnMetaSyncDue(boolean skip, String fetchTime, String nowHHmm) {
		if (skip) {
			return false;
		}
		String time = fetchTime;
		if (StrUtil.isBlank(time) || !time.matches("^([01]\\d|2[0-3]):[0-5]\\d$")) {
			time = "04:15";
		}
		return nowHHmm.equals(time);
	}

	/** syncAsMeta、haHeartbeat、haConfigCheck 用的時鐘；測試換成固定時間，避免跨分鐘界線時結果不穩 */
	Supplier<Date> now = Date::new;

	// AsMeta (ipverse as-metadata) daily sync at asn.meta.syncTime (default 04:15).
	// Single-flight shared with AsnController via AsnMetaService.tryBeginSync().
	@Scheduled(cron = "0 * * * * ?")
	public void syncAsMeta() {
		String fetchTime = settingService.get("asn.meta.syncTime");
		String nowHHmm = DateUtil.format(now.get(), "HH:mm");
		if (!asnMetaSyncDue(Boolean.TRUE.equals(skipAsnMetaSync), fetchTime, nowHHmm)) {
			return;
		}
		if (!asnMetaService.tryBeginSync()) {
			return;
		}
		new Thread(() -> {
			try {
				asnMetaService.syncFromRemote();
			} catch (Throwable e) {
				logger.error("AsMeta sync failed", e);
			} finally {
				asnMetaService.endSync();
			}
		}, "as-meta-sync").start();
	}

	// 续签证书
	@Scheduled(cron = "0 0 0/2 * * ?")
	public void certTasks() {
		// 備機不自動續期（E-960）：否則兩台會各簽一張，備機的憑證由主機推送過來
		HaConfig config = haService.load();
		if (config != null && "backup".equals(config.role())) {
			return;
		}

		List<Cert> certList = sqlHelper.findListByQuery(new ConditionAndWrapper().in(Cert::getType, new Integer[] { 0, 2 }), Cert.class);

		// 检查需要续签的证书
		long time = System.currentTimeMillis();
		for (Cert cert : certList) {
			// 大于60天的续签
			if (cert.getMakeTime() != null && cert.getAutoRenew() == 1 && time - cert.getMakeTime() > TimeUnit.DAYS.toMillis(60)) {
				certController.apply(cert.getId(), "renew");
			}
		}
	}

	// 检查远程服务器
	@Scheduled(cron = "0/30 * * * * ?")
	public void nginxTasks() {

		String lastNginxSend = settingService.get("lastNginxSend");
		String mail = settingService.get("mail");
		String nginxMonitor = settingService.get("nginxMonitor");
		String mailInterval = settingService.get("mail_interval");
		if (StrUtil.isEmpty(mailInterval)) {
			mailInterval = "30";
		}

		if ("true".equals(nginxMonitor) && StrUtil.isNotEmpty(mail)
				&& (StrUtil.isEmpty(lastNginxSend) || System.currentTimeMillis() - Long.parseLong(lastNginxSend) > TimeUnit.MINUTES.toMillis(Integer.parseInt(mailInterval)))) {
			List<String> names = new ArrayList<>();

			// 测试远程
			List<Remote> remoteList = remoteService.getMonitorRemoteList();
			for (Remote remote : remoteList) {
				try {
					String json = HttpUtil.post(RemoteService.nodeUrl(remote, "/adminPage/remote/version"),
							RemoteService.creditForm(remote), 1000);
					Map<String, Object> map = JSONUtil.toBean(json, new TypeReference<Map<String, Object>>() {
					}.getType(), false);

					if ((Integer) map.get("nginx") == 0 && remote.getMonitor() == 1) {
						names.add(remote.getDescr() + "[" + remote.getIp() + ":" + remote.getPort() + "]");
					}
				} catch (Exception e) {
					logger.error(e.getMessage(), e);

					names.add(remote.getDescr() + "[" + remote.getIp() + ":" + remote.getPort() + "]");
				}
			}

			// 测试本地
			if ("1".equals(settingService.get("monitorLocal"))) {
				Map<String, Object> map = remoteController.version();
				if ((Integer) map.get("nginx") == 0) {
					names.add(0, m.get("remoteStr.local") + "[127.0.0.1:" + port + "]");
				}
			}

			if (names.size() > 0) {
				sendMailUtils.sendMailSmtp(mail, m.get("mailStr.nginxFail"), m.get("mailStr.nginxTips") + StrUtil.join(" ", names));
				settingService.set("lastNginxSend", String.valueOf(System.currentTimeMillis()));
			}
		}

	}

	// 检查负载节点情况
	@Scheduled(cron = "0/30 * * * * ?")
	public void nodeTasks() {
		String lastUpstreamSend = settingService.get("lastUpstreamSend");
		String mail = settingService.get("mail");
		String upstreamMonitor = settingService.get("upstreamMonitor");
		String mailInterval = settingService.get("mail_interval");
		if (StrUtil.isEmpty(mailInterval)) {
			mailInterval = "30";
		}

		if ("true".equals(upstreamMonitor)) {

			List<UpstreamServer> upstreamServers = upstreamService.getAllServer();

			List<String> ips = new ArrayList<>();
			for (UpstreamServer upstreamServer : upstreamServers) {
				if (!TelnetUtils.isRunning(upstreamServer.getServer(), upstreamServer.getPort())) {
					Upstream upstream = sqlHelper.findById(upstreamServer.getUpstreamId(), Upstream.class);
					// E-612：孤兒節點（父 upstream 不存在）或 monitor 為 null 都不列入通知，也不可中斷整輪檢查
					if (upstream != null && Integer.valueOf(1).equals(upstream.getMonitor()) && StrUtil.isNotEmpty(mail)
							&& (StrUtil.isEmpty(lastUpstreamSend) || System.currentTimeMillis() - Long.parseLong(lastUpstreamSend) > TimeUnit.MINUTES.toMillis(Integer.parseInt(mailInterval)))) {
						ips.add(upstreamServer.getServer() + ":" + upstreamServer.getPort());
					}
					upstreamServer.setMonitorStatus(0);
				} else {
					upstreamServer.setMonitorStatus(1);
				}

				sqlHelper.updateById(upstreamServer);
			}

			if (ips.size() > 0) {
				String dateStr = DateUtil.format(new Date(), "yyyy-MM-dd HH:mm:ss");
				if (settingService.get("lang") != null && settingService.get("lang").equals("en_US")) {

					SimpleDateFormat dateFormat = new SimpleDateFormat("MMM dd, yyyy HH:mm:ss", Locale.ENGLISH);
					dateStr = dateFormat.format(new Date());
				}

				sendMailUtils.sendMailSmtp(mail, m.get("mailStr.upstreamFail"), m.get("mailStr.upstreamTips") + StrUtil.join(" ", ips) + "\r\n" + dateStr);
				settingService.set("lastUpstreamSend", String.valueOf(System.currentTimeMillis()));
			}
		}
	}

	BooleanSupplier nginxRunning = NginxUtils::isRun;
	/** 已記過失敗、已記過略過：各自只在開始時記一次 log，不會每 2 秒一筆。分開記，略過之後的例外才查得到原因 */
	private final AtomicBoolean haHeartbeatFailed = new AtomicBoolean();
	private final AtomicBoolean haHeartbeatSkipLogged = new AtomicBoolean();
	private final AtomicBoolean haHeartbeatRunning = new AtomicBoolean();
	/** 執行中的這一輪期間有沒有略過別的輪次 */
	private volatile boolean haHeartbeatSkipped;

	// 主備心跳（E-957）：超過 10 秒沒有新的心跳，keepalived 就讓出 VIP。這裡不可讀資料庫，連線被占住時會跟著停
	@Scheduled(cron = "0/2 * * * * ?")
	public void haHeartbeat() {
		// 排程器不等上一輪結束：ps 很慢時，晚回來的舊結果會蓋掉新的，卡住的輪次還會占滿所有排程共用的執行緒
		if (!haHeartbeatRunning.compareAndSet(false, true)) {
			haHeartbeatSkipped = true;
			if (haHeartbeatSkipLogged.compareAndSet(false, true)) {
				logger.warn("ha heartbeat skipped, the previous one is still running");
			}
			return;
		}
		try {
			haService.writeHeartbeat(now.get().getTime(), nginxRunning);
			// 期間有略過就還不算恢復，否則 ps 一直很慢時會輪流記略過與恢復
			if (!haHeartbeatSkipped) {
				boolean failed = haHeartbeatFailed.getAndSet(false);
				boolean skipped = haHeartbeatSkipLogged.getAndSet(false);
				if (failed || skipped) {
					logger.info("ha heartbeat recovered");
				}
			}
		} catch (IOException | RuntimeException e) {
			if (haHeartbeatFailed.compareAndSet(false, true)) {
				logger.error("ha heartbeat failed", e);
			}
		} finally {
			// 在釋放前清掉，不在取得後清：剛取得時別的輪次可能已經記了略過，會被蓋掉
			haHeartbeatSkipped = false;
			haHeartbeatRunning.set(false);
		}
	}

	private final AtomicBoolean haPortRefreshing = new AtomicBoolean();
	private final AtomicBoolean haPortFailed = new AtomicBoolean();

	// 備機的連接埠要不要關閉（E-1018）：別的行程也會改主備設定，每 2 秒重讀。要讀資料庫，所以不放進 haHeartbeat
	@Scheduled(cron = "1/2 * * * * ?")
	public void refreshHaPort() {
		// 排程器不等上一輪結束：資料庫卡住時會占滿所有排程共用的執行緒
		if (!haPortRefreshing.compareAndSet(false, true)) {
			return;
		}
		try {
			haPortGuard.refresh();
			haPortFailed.set(false);
		} catch (RuntimeException e) {
			// 維持原來的判斷，下一輪再試。資料庫的例外訊息可能帶到設定的值，只記類別
			if (haPortFailed.compareAndSet(false, true)) {
				logger.error("cannot read the failover settings for the port ({})", e.getClass().getSimpleName());
			}
		} finally {
			haPortRefreshing.set(false);
		}
	}

	private final AtomicBoolean haPeerFailed = new AtomicBoolean();

	// 主機量到備機的來回時間與兩台的服務，只給畫面看（E-1018）；上一輪沒做完時它自己略過，連不到備機不算失敗
	@Scheduled(cron = "3/5 * * * * ?")
	public void measureHaPeer() {
		try {
			haPeerHeartbeat.run();
			haPeerFailed.set(false);
		} catch (RuntimeException e) {
			// 資料庫的例外訊息可能帶到設定的值，只記類別；連續失敗只記一次
			if (haPeerFailed.compareAndSet(false, true)) {
				logger.error("cannot measure the standby ({})", e.getClass().getSimpleName());
			}
		}
	}

	// 主備設定是否一致（E-964）：只有啟用中的主機才判斷。連不到備機不寫 log，否則備機關機時每 30 秒重複一筆
	@Scheduled(cron = "0/30 * * * * ?")
	public void haConfigCheck() {
		HaConfig config = haService.load();
		if (config == null || !"master".equals(config.role())) {
			return;
		}
		// 授權還沒換好、或還沒確認兩台同版時，不可以送任何資料（E-1018）；它不丟例外
		HaRekeyService.Round round = haRekeyService.run();
		if (round != HaRekeyService.Round.WAITING) {
			// 還沒推給備機的憑證先重試（E-960），判斷才會看到最新的結果；它不丟例外
			haSyncService.pushCertToPeer(null);
		}
		// 還沒換成主備授權的節點不問：備機換好之後不收節點的 creditKey
		Remote peer = haPeerService.peer();
		String result = haSyncService.judge(HaPeerService.hasPairKey(peer) ? peer : null);
		// 推送可能要幾分鐘，途中停用或換了配對時，這個結果不屬於現在這一組
		if (!HaSyncService.samePair(config, haService.load())) {
			return;
		}
		settingService.applyChanges(
				Map.of("ha.configSame", result, "ha.configCheckTime", String.valueOf(now.get().getTime())), Set.of());
		// 還沒送到的 9 類、登入帳號與郵件設定由背景執行緒補送（E-1010），這裡不等。換授權後的第一次同步這一輪已經全部送過，不再補送
		if (round == HaRekeyService.Round.READY) {
			haAutoSyncService.retry();
		}
	}

	// 啟動之後收掉上次執行到一半的啟用（E-1004）；只有第一次會檢查，之後直接返回
	@Scheduled(cron = "0/5 * * * * ?")
	public void haInterrupted() {
		haRequestService.endInterrupted();
	}

	/** 不用 hutool：它對不合格的 JSON 很寬鬆 */
	private static final ObjectMapper HA_EVENT_JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
	private static final Set<String> HA_EVENT_STATES = Set.of("MASTER", "BACKUP", "FAULT");
	private final AtomicBoolean haEventsRunning = new AtomicBoolean();
	/** 各自只在開始時記一次 log，不會每 5 秒一筆 */
	private final AtomicBoolean haEventsSkipLogged = new AtomicBoolean();
	private final AtomicBoolean haEventsFailed = new AtomicBoolean();
	/** 處理過但還沒刪掉、讀不到而記過 log 的事件檔名；只在取得 haEventsRunning 時存取 */
	private final Set<String> haEventsHandled = new HashSet<>();
	private final Set<String> haEventsUnreadable = new HashSet<>();
	/** 寄一封切換通知信的上限；不是常數，測試才能縮短 */
	long haMailWaitMs = TimeUnit.MINUTES.toMillis(2);

	// 切換通知信（E-960）：每次取得或失去 VIP 寄一封。只看事件檔，不看現在的主備設定：停用或換了 VIP 之後，先前的切換仍要照當時的值通知
	@Scheduled(cron = "0/5 * * * * ?")
	public void haEvents() {
		// 排程器不等上一輪結束，SMTP 很慢時同一筆會被兩輪各寄一次
		if (!haEventsRunning.compareAndSet(false, true)) {
			if (haEventsSkipLogged.compareAndSet(false, true)) {
				logger.warn("ha events skipped, the previous round is still running");
			}
			return;
		}
		try {
			List<Path> events = haService.pollEvents();
			if (!events.isEmpty()) {
				// 讀不到設定時整輪放棄、事件留著：這時還沒試著寄，刪掉就沒有人知道切換過
				String mail = settingService.get("mail");
				for (Path event : events) {
					handleHaEvent(event, mail);
				}
			}
			haEventsFailed.set(false);
		} catch (RuntimeException e) {
			if (haEventsFailed.compareAndSet(false, true)) {
				logger.error("ha events failed, trying again", e);
			}
		} finally {
			haEventsSkipLogged.set(false);
			haEventsRunning.set(false);
		}
	}

	private void handleHaEvent(Path file, String mail) {
		String name = file.getFileName().toString();
		boolean firstTime = !haEventsHandled.contains(name);
		if (firstTime) {
			byte[] content;
			try {
				content = Files.readAllBytes(file);
			} catch (NoSuchFileException e) {
				return;
			} catch (IOException e) {
				if (haEventsUnreadable.add(name)) {
					logger.warn("cannot read ha event {}, trying again", name, e);
				}
				return;
			}
			// 寄之前就記下：之後不管哪一步出錯，這一筆都不會再寄
			haEventsHandled.add(name);
			mailHaEvent(name, content, mail);
		}
		try {
			Files.deleteIfExists(file);
			haEventsHandled.remove(name);
		} catch (IOException e) {
			if (firstTime) {
				logger.warn("cannot delete ha event {}, trying again", name, e);
			}
		}
	}

	private void mailHaEvent(String name, byte[] content, String mail) {
		try {
			JsonNode event = HA_EVENT_JSON.readTree(content);
			String to = event.path("to").textValue();
			String vip = haEventAddress(event.path("vip"));
			String address = haEventAddress(event.path("address"));
			// Set.of 的 contains 不收 null
			if (to == null || !HA_EVENT_STATES.contains(to) || vip == null || address == null) {
				logger.warn("ha event {} is damaged, skipped", name);
				return;
			}
			boolean before = "MASTER".equals(event.path("from").textValue());
			boolean after = "MASTER".equals(to);
			if (before == after || StrUtil.isBlank(mail)) {
				return;
			}
			String title = MessageArgs.fillArgs(m.get(after ? "remoteStr.haMailGain" : "remoteStr.haMailLoss"), vip, address);
			String body = MessageArgs.fillArgs(m.get("remoteStr.haMailBody"), vip, address, to);
			// SMTP 沒有逾時：連線卡住時這一輪不會結束，之後的切換信全都寄不出去
			HaSyncService.callInTime("ha-event-mail", haMailWaitMs, () -> {
				sendMailUtils.sendMailSmtp(mail, title, body);
				return null;
			});
		} catch (IOException e) {
			logger.warn("ha event {} is damaged, skipped", name);
		} catch (TimeoutException e) {
			logger.error("ha event {}: the mail was not sent in time", name);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			logger.error("ha event {}: interrupted while sending the mail", name);
		} catch (ExecutionException | RuntimeException e) {
			// 只記類別名：SMTP 的例外訊息可能帶帳號或伺服器回的內容
			logger.error("ha event {}: cannot send the mail ({})", name, ExceptionUtil.getRootCause(e).getClass().getSimpleName());
		}
	}

	/** keepalived 容器查不到這一組時是 null，VIP 仍真的搬了，用「-」代替照樣通知；有值但不是 IPv4 回 null，代表事件壞了 */
	private static String haEventAddress(JsonNode node) {
		if (node.isNull() || node.isMissingNode()) {
			return "-";
		}
		String value = node.textValue();
		return value != null && value.equals(value.trim()) && value.indexOf(':') < 0 && IpMatch.isSingleIp(value) ? value : null;
	}

}