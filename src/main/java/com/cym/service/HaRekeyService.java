package com.cym.service;

import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.VersionConfig;
import com.cym.ext.HaConfig;
import com.cym.model.Remote;
import com.cym.service.HaPeerService.Rekey;
import com.cym.service.HaPeerService.Rekey.Step;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.core.util.StrUtil;
import cn.hutool.http.HttpRequest;
import cn.hutool.http.HttpResponse;

/**
 * 升級前用節點啟用的配對，自動換成兩台專用的授權（E-1018）：creditKey 屬於帳號，帳號同步之後就會失效。
 * 主機產生授權、送給備機、用它確認兩台同版，然後才開始同步。每一步都先存下，中斷或重新啟動後接著做。全程不動 VIP。
 */
@Component
public class HaRekeyService {
	/** 換好授權之後還沒送過第一次；三種資料都成功才清 */
	static final String FIRST_SYNC = "ha.firstSync";

	private static final String VERSION_PATH = "/adminPage/remote/version";
	private static final String REKEY_PATH = "/adminPage/remote/ha/rekey";
	private static final String LOGIN_PATH = "/adminPage/login";
	private static final String VERSION_DIFFERS = "remoteStr.haVersion";
	private static final String EXPIRED = "remoteStr.haRekeyExpired";
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);

	/** 這一輪定期檢查可以做什麼 */
	public enum Round {
		/** 還不能送任何資料給備機 */
		WAITING,
		/** 這一輪只做換授權後的第一次同步，不管成不成功，都不可以再另外補送 9 類 */
		FIRST_SYNC,
		READY
	}

	/** REFUSED 是備機不接受這個授權；UNKNOWN 是連不到、逾時或看不懂，下一輪再問 */
	private enum Answer {
		OK, DIFFERENT_VERSION, REFUSED, UNKNOWN
	}

	/** 暫停的原因（訊息鍵），只屬於 pair 這組配對 */
	private record Pause(HaConfig pair, String key) {
	}

	private final Logger logger = LoggerFactory.getLogger(HaRekeyService.class);

	@Inject
	SqlHelper sqlHelper;
	@Inject
	SettingService settingService;
	@Inject
	HaService haService;
	@Inject
	HaPeerService haPeerService;
	@Inject
	CreditService creditService;
	@Inject
	VersionConfig versionConfig;
	@Inject
	HaAutoSyncService haAutoSyncService;
	@Inject
	MessageUtils m;

	/**
	 * 用自動同步（E-1010）送一次 9 類、帳號與郵件並等到結果，三種都成功才是 true，{@link #FIRST_SYNC} 才會清掉；
	 * 呼叫時不持有任何鎖。測試才換掉。
	 */
	BooleanSupplier firstSync = () -> haAutoSyncService.syncNow().ok();
	/** 連線與讀取各自的上限；不是常數，測試才能縮短 */
	int timeoutMs = 5_000;

	private final AtomicBoolean running = new AtomicBoolean();
	private final AtomicBoolean failed = new AtomicBoolean();
	private volatile Pause pause;

	/** 主機的定期檢查呼叫：做到不能再往下為止。第一次同步可能要幾分鐘，這段時間別的輪次不重做，只回目前的階段；不丟例外 */
	public Round run() {
		boolean first = running.compareAndSet(false, true);
		try {
			if (!first) {
				return current();
			}
			HaConfig pair = haService.load();
			Round round = pair != null && "master".equals(pair.role()) ? advance(pair) : Round.WAITING;
			failed.set(false);
			return round;
		} catch (RuntimeException e) {
			// 資料庫的例外訊息可能帶到授權，只記類別；每 30 秒一次，連續失敗只記一次
			if (failed.compareAndSet(false, true)) {
				logger.warn("cannot replace the pair key ({})", e.getClass().getSimpleName());
			}
			return Round.WAITING;
		} finally {
			if (first) {
				running.set(false);
			}
		}
	}

	private Round current() {
		if (isDisabling() || !hasPairKey() || haPeerService.rekey() != null) {
			return Round.WAITING;
		}
		return isFirstSyncPending() ? Round.FIRST_SYNC : Round.READY;
	}

	private Round advance(HaConfig pair) {
		if (isDisabling() || !hasPairKey() && !handOver(pair)) {
			return Round.WAITING;
		}
		Rekey rekey = haPeerService.rekey();
		if (rekey != null && !confirmVersion(pair, rekey)) {
			return Round.WAITING;
		}
		if (!isFirstSyncPending()) {
			return current();
		}
		if (firstSync.getAsBoolean()) {
			write(pair, null, () -> settingService.remove(FIRST_SYNC));
		}
		return Round.FIRST_SYNC;
	}

	/** 把新的授權交給備機，備機收下才回 true */
	private boolean handOver(HaConfig pair) {
		Remote node = haPeerService.peer();
		if (node == null) {
			// 節點刪掉了，位址與 creditKey 都沒了，和過期一樣只能重新設定
			pause(pair, EXPIRED);
			return false;
		}
		Rekey rekey = haPeerService.rekey();
		if (rekey == null) {
			rekey = new Rekey(Step.NEW, HaRequestService.newPairKey());
			if (!save(pair, null, rekey, Map.of())) {
				return false;
			}
		}
		if (rekey.step() == Step.NEW) {
			// 舊版的備機不認得新的授權，同版才送
			if (!isSameVersion(pair, node)) {
				return false;
			}
			Rekey sent = rekey.at(Step.SENT);
			// 先記再送：反過來的話，送完就中斷會不知道備機可能已經存下
			if (!save(pair, rekey, sent, Map.of())) {
				return false;
			}
			rekey = sent;
		}
		switch (send(node, rekey.key())) {
		case OK:
			pause(pair, null);
			return save(pair, rekey, rekey.at(Step.CHECK),
					HaPeerService.pairSettings(rekey.key(), node.getProtocol(), node.getPort()));
		case REFUSED:
			pause(pair, EXPIRED);
			return false;
		case DIFFERENT_VERSION:
			pause(pair, VERSION_DIFFERS);
			return false;
		default:
			return false;
		}
	}

	/** 用新的授權確認兩台同版，才可以開始同步 */
	private boolean confirmVersion(HaConfig pair, Rekey rekey) {
		if (!isSameVersion(pair, haPeerService.peer())) {
			return false;
		}
		boolean done = write(pair, rekey, () -> {
			settingService.set(FIRST_SYNC, "true");
			settingService.remove(HaPeerService.REKEY);
		});
		if (done) {
			logger.info("the pair key has been replaced");
		}
		return done;
	}

	/** 問備機的版本並記下暫停的原因；問不到時不知道有沒有變，原因留著 */
	private boolean isSameVersion(HaConfig pair, Remote peer) {
		switch (askVersion(peer)) {
		case OK:
			pause(pair, null);
			return true;
		case DIFFERENT_VERSION:
			pause(pair, VERSION_DIFFERS);
			return false;
		case REFUSED:
			// 換好之後被拒絕是備機自己解除了，不是授權過期
			if (!HaPeerService.hasPairKey(peer)) {
				pause(pair, EXPIRED);
			}
			return false;
		default:
			return false;
		}
	}

	private Answer askVersion(Remote peer) {
		try (HttpResponse response = post(peer, VERSION_PATH, Map.of())) {
			if (isSentToLogin(response)) {
				return Answer.REFUSED;
			}
			String version = response.getStatus() == 200 ? JSON.readTree(response.body()).path("version").textValue() : null;
			if (StrUtil.isBlank(version)) {
				return Answer.UNKNOWN;
			}
			return version.equals(versionConfig.currentVersion) ? Answer.OK : Answer.DIFFERENT_VERSION;
		} catch (Exception e) {
			// 每 30 秒一次，備機關機時不重複記
			return Answer.UNKNOWN;
		}
	}

	private Answer send(Remote node, String key) {
		Map<String, Object> params = new HashMap<>();
		params.put("key", key);
		params.put("protocol", node.getProtocol());
		params.put("port", node.getPort());
		try (HttpResponse response = post(node, REKEY_PATH, params)) {
			if (isSentToLogin(response)) {
				return Answer.REFUSED;
			}
			if (response.getStatus() == 404) {
				// 送出之後備機換回舊版
				return Answer.DIFFERENT_VERSION;
			}
			JsonNode success = response.getStatus() == 200 ? JSON.readTree(response.body()).path("success") : null;
			if (success == null || !success.isBoolean()) {
				return Answer.UNKNOWN;
			}
			return success.booleanValue() ? Answer.OK : Answer.REFUSED;
		} catch (Exception e) {
			return Answer.UNKNOWN;
		}
	}

	private HttpResponse post(Remote peer, String path, Map<String, Object> params) {
		return HttpRequest.post(RemoteService.nodeUrl(peer, path)).form(HaPeerService.form(peer, params)).timeout(timeoutMs)
				.setMaxRedirectCount(0).execute();
	}

	/** 授權無效時 AppFilter 會轉到登入頁；別的轉址（例如轉到 HTTPS）不算 */
	private static boolean isSentToLogin(HttpResponse response) {
		return response.getStatus() == 302 && StrUtil.contains(response.header("Location"), LOGIN_PATH);
	}

	/** 備機收下主機送來的授權；sourceIp 是連線的來源位址。還沒有授權時要有效的 creditKey，已經有的只認同一把 */
	public boolean accept(String key, String protocol, String port, String creditKey, String sourceIp) {
		int peerPort = HaRequestService.parsePort(port);
		if (!HaRequestService.isPairKey(key) || !HaRequestService.isProtocol(protocol) || !HaRequestService.isPort(peerPort)) {
			return false;
		}
		boolean credited = creditService.check(creditKey);
		boolean[] result = { false, false };
		// 檢查與寫入要在同一個交易：中間解除主備的話，寫進去的授權會留給下一組配對
		sqlHelper.runInTx(() -> {
			if (!haPeerService.isFromPrimary(sourceIp)) {
				return;
			}
			if (hasPairKey()) {
				result[0] = HaPeerService.isSameKey(settingService.get(HaPeerService.PAIR_KEY), key);
			} else if (credited) {
				HaPeerService.pairSettings(key, protocol, peerPort).forEach(settingService::set);
				result[0] = true;
				result[1] = true;
			}
		});
		if (result[1]) {
			// 立刻改用新配對的路徑清單
			haService.refreshPort();
		}
		return result[0];
	}

	/** 暫停同步的原因，已經翻譯；沒有暫停回 null。重新啟動後要等下一次定期檢查才知道 */
	public String pausedReason() {
		Pause current = pause;
		return current != null && isCurrentPair(current.pair()) ? m.get(current.key()) : null;
	}

	/** key 是 null 代表沒有暫停；原因變了才記 log */
	private void pause(HaConfig pair, String key) {
		Pause before = pause;
		if (key != null && (before == null || !before.key().equals(key))) {
			logger.warn("the pair key cannot be replaced yet ({})", key);
		}
		pause = key == null ? null : new Pause(pair, key);
	}

	private boolean save(HaConfig pair, Rekey expected, Rekey next, Map<String, String> others) {
		return write(pair, expected, () -> {
			others.forEach(settingService::set);
			settingService.set(HaPeerService.REKEY, next.stored());
		});
	}

	/**
	 * 等備機回應時，這一台可能已經在取消主備，或取消後又重新配對：配對、授權與進度都沒變才寫，否則不寫並回 false。
	 * 核對與寫入在同一個交易，取消的標記不會落在中間。
	 */
	private boolean write(HaConfig pair, Rekey expected, Runnable change) {
		boolean[] written = { false };
		sqlHelper.runInTx(() -> {
			if (!isDisabling() && isCurrentPair(pair) && Objects.equals(expected, haPeerService.rekey())) {
				change.run();
				written[0] = true;
			}
		});
		return written[0];
	}

	/** 只讀資料庫，可以放在交易裡；haService.load 會讀檔 */
	private boolean isCurrentPair(HaConfig pair) {
		return "true".equals(settingService.get("ha.enabled")) && "master".equals(settingService.get("ha.role"))
				&& Objects.equals(pair.peerId(), settingService.get("ha.peerId"))
				&& Objects.equals(pair.vip(), settingService.get("ha.vip"))
				&& Objects.equals(pair.authPass(), settingService.get("ha.authPass"));
	}

	private boolean isDisabling() {
		return "true".equals(settingService.get(HaService.DISABLING));
	}

	private boolean hasPairKey() {
		return StrUtil.isNotEmpty(settingService.get(HaPeerService.PAIR_KEY));
	}

	private boolean isFirstSyncPending() {
		return "true".equals(settingService.get(FIRST_SYNC));
	}
}
