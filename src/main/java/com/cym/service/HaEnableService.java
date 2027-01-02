package com.cym.service;

import java.io.IOException;
import java.nio.file.Files;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.VersionConfig;
import com.cym.ext.HaCheckFail;
import com.cym.ext.HaConfig;
import com.cym.ext.HaHost;
import com.cym.ext.HaNic;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.HaRequestService.HaRequest;
import com.cym.service.HaSyncService.PairState;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.IpMatch;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.MissingNode;

import cn.hutool.core.exceptions.ExceptionUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.http.HttpRequest;
import cn.hutool.http.HttpResponse;

/** 在主機對一台節點啟用主備（E-958） */
@Component
public class HaEnableService {
	private static final Logger logger = LoggerFactory.getLogger(HaEnableService.class);
	/** 對方給的原因最多顯示幾個字（code point） */
	private static final int REASON_LIMIT = 200;
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
	private static final SecureRandom RANDOM = new SecureRandom();
	private static final String AUTH_PASS_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
	/** 主機斷線時只有備機能寄信，而這些設定不在同步項目內，所以啟用時一起帶給備機 */
	public static final List<String> MAIL_KEYS = List.of("mail", "mail_host", "mail_port", "mail_from", "mail_user", "mail_pass",
			"mail_ssl");
	private static final String PEER_NODE_ID = "ha.peerNodeId";
	/** 有值代表有人請這一台放掉 VIP；這裡只讀，還原時也不可以動 */
	private static final String RELEASE_PENDING = "ha.releasePending";
	/** 說的是上一組配對；停用當下剛好在做定期判斷的話，清掉之後還會再寫回來 */
	private static final Set<String> STALE_KEYS = Set.of("ha.configSame", "ha.configCheckTime");
	/** HaService.save 會寫的鍵；中途失敗時要還原 */
	private static final List<String> SAVED_KEYS = List.of("ha.enabled", "ha.role", "ha.vip", "ha.peerId", "ha.peerIp", "ha.selfIp",
			"ha.interface", "ha.routerId", "ha.authPass");

	/**
	 * 沒有啟用的原因；key 是訊息鍵，由控制器翻譯，arg 是訊息裡的 {0}，沒有時是 null。
	 * standbyWritten 是備機已經或可能已經寫入這一台送去的設定：解除只還原主備設定，其他的（例如通知信箱）會留著。
	 */
	public record Failure(String key, String arg, boolean standbyWritten) {
		public Failure(String key, String arg) {
			this(key, arg, false);
		}

		/** arg 可能是對方節點給的文字，可能帶到機密，不印內容 */
		@Override
		public String toString() {
			return "Failure[key=" + key + "]";
		}
	}

	/** 寫本機的結果：PAIRED 是已在一組主備中、NODE_GONE 是備機節點或要求已刪除，都沒有寫；RESTORED 是沒寫成、已還原 */
	private enum Commit {
		DONE, PAIRED, NODE_GONE, RESTORED
	}

	@Inject
	SqlHelper sqlHelper;
	@Inject
	SettingService settingService;
	@Inject
	HaService haService;
	@Inject
	HaSyncService haSyncService;
	@Inject
	HaAutoSyncService haAutoSyncService;
	@Inject
	HaAccountSync haAccountSync;
	@Inject
	VersionConfig versionConfig;
	@Inject
	MessageUtils m;

	/** 連對方的逾時；不是常數，測試才能縮短 */
	int connectTimeoutMs = 3_000;
	/** 查版本與網卡的讀取逾時 */
	int queryReadTimeoutMs = 5_000;
	/** 要比對方等探測的上限（HaService.probeWaitMs，10 秒）長 */
	int probeReadTimeoutMs = 15_000;
	/** 對方要檢查、替換、重新載入 nginx，可能要幾分鐘 */
	int applyReadTimeoutMs = 300_000;
	/** 啟用時等備機收下 9 類的上限。比平常同步的 10 分鐘短：備機的授權只有 15 分鐘，後面還要套用 */
	long syncWaitMs = 300_000;
	/** 請對方寫入主備設定 */
	int pairReadTimeoutMs = 15_000;
	/** 要比對方等釋放回執的上限（HaService.releaseWaitMs，10 秒）長 */
	int releaseReadTimeoutMs = 15_000;

	/** 等 host.json 換成新的一份的上限；keepalived 服務每 10 秒寫一次，另加每輪與寫檔的時間 */
	long hostWaitMs = 15_000;
	long hostPollMs = 500;

	/** 同時只啟用一個 */
	private final ReentrantLock enabling = new ReentrantLock();
	/**
	 * 包住「再核對沒有主備」到寫完。等對方回應時不可以持有，否則兩台互相啟用會互等。
	 * 解除（ha/release、disable）不拿這把鎖：它要等回執最多 10 秒，會卡住 apply；改由 commit 寫完後再核對有沒有人請求解除。
	 */
	private final Object commitLock = new Object();

	/**
	 * 在這一台（主機）對一台節點啟用主備，成功回 null。備機先寫，確認成功後主機才寫。
	 * 一般最久約 5 分半（探測 10＋15 秒、備機套用 nginx 設定 5 分鐘）；備機寫入主備設定與解除時都等不到回應的話，再多 30 秒。
	 * 網卡清單裡已經有這個 VIP 時，每台另外最多等 hostWaitMs，備機再加最後一次查詢的逾時。
	 */
	public Failure enable(Admin admin, String remoteId, String vip) {
		if (!enabling.tryLock()) {
			return new Failure("remoteStr.haChecking", null);
		}
		try {
			Remote checked = sqlHelper.findById(remoteId, Remote.class);
			HaCheckFail fail = precheck(admin, checked, vip);
			if (fail != null) {
				return new Failure(fail.key(), fail.arg());
			}
			// 檢查可能花了好幾分鐘，這時節點還可以刪除或改位址
			Remote b = sqlHelper.findById(remoteId, Remote.class);
			if (b == null || !checked.getIp().equals(b.getIp()) || !checked.getPort().equals(b.getPort())) {
				logger.warn("the standby node was changed during the checks");
				return new Failure("remoteStr.haFailed", null);
			}
			return pair(b, vip);
		} finally {
			enabling.unlock();
		}
	}

	/**
	 * 第一台在背景啟用第二台確認過的要求，成功回 null。位址固定用要求裡的；不比對兩台的設定，直接把備機換成和這一台一樣。
	 * 沒有成功時這一台沒有啟用，備機由呼叫端再請它解除一次，已經同步過去的設定不還原。
	 * 每一步都有上限，加起來約 13 分鐘，要比第二台的授權期限（HaRequestService.CONFIRMED_LIMIT_MS，15 分鐘）短；另外要等正在進行的啟用。
	 */
	public Failure enablePair(HaRequest request) {
		enabling.lock();
		try {
			Remote peer = HaPeerService.peer(request);
			// 備機要記下是哪一台寫入的；從來沒有同步過的這時才有識別
			haSyncService.ensureNodeId();
			HaCheckFail fail = precheck(peer, request.vip(), request.primaryIp(), false);
			if (fail != null) {
				return new Failure(fail.key(), fail.arg());
			}
			Failure failure = prepareStandby(peer);
			if (failure != null) {
				return failure;
			}
			failure = pair(peer, request.vip());
			if (failure != null) {
				// 主備設定可能沒有寫，但同步過去的已經寫了
				return new Failure(failure.key(), failure.arg(), true);
			}
			markSame(peer);
			return null;
		} finally {
			enabling.unlock();
		}
	}

	/**
	 * 寫入主備設定之前先讓備機和這一台一樣（E-1010），成功回 null：送 9 類 → 請它檢查、替換、重新載入 → 登入帳號 → 郵件設定，
	 * 任何一步沒有確認成功就停。只送已經套用的那一份，要求送出之後才存的修改要先套用。
	 * 開始送之後備機就可能已經寫入，所以從那裡起的失敗 standbyWritten 都是 true；備機不還原。
	 */
	Failure prepareStandby(Remote peer) {
		HaAutoSyncService.AppliedPack pack;
		try {
			pack = haAutoSyncService.packApplied();
		} catch (RuntimeException e) {
			logFailure("cannot pack the configuration for the standby", e);
			return new Failure("remoteStr.haFailed", null);
		}
		String refused = switch (pack.status()) {
			case READY -> null;
			case PENDING_APPLY -> "remoteStr.haSyncPendingApply";
			case BUSY -> "confStr.busyRetry";
			case CERT_FILES_MISSING -> "remoteStr.haFiles";
		};
		if (refused != null) {
			return new Failure(refused, null);
		}

		// 先只寫入，套用另外請：這時備機還不認得這一台是配對的主機，不接受寫入後接著套用
		String syncId = UUID.randomUUID().toString();
		HaAutoSyncService.Problem problem = haAutoSyncService.deliver(peer, pack, syncId, Map.of(), syncWaitMs);
		if (problem != null) {
			return HaAutoSyncService.FILES.equals(problem.step()) ? new Failure("remoteStr.haFiles", null, true)
					: stepFailed("remoteStr.asycData", problem.detail());
		}
		HaCheckFail fail = applyOnStandby(peer, HaSyncService.CATEGORIES);
		if (fail != null) {
			// 沒有明確的答案時看不出停在哪一步，能說的是沒有確認重新載入
			return "remoteStr.haFailed".equals(fail.key()) ? new Failure("remoteStr.haReloadUnknown", "-", true)
					: new Failure(fail.key(), fail.arg(), true);
		}
		haSyncService.commitSource(peer.getId(), syncId, pack.fingerprints());

		HaAutoSyncService.SyncResult accounts = haAccountSync.push(peer);
		if (!accounts.ok()) {
			return stepFailed(HaAccountSync.MAIL.equals(accounts.step()) ? "remoteStr.haStepMail" : "remoteStr.haStepAccounts", null);
		}
		return null;
	}

	/** 說出停在哪一步；reason 沒有時只說步驟 */
	private Failure stepFailed(String stepKey, String reason) {
		String step = m.get(stepKey);
		return new Failure("remoteStr.haPreflight", StrUtil.isBlank(reason) ? step : step + ": " + reason, true);
	}

	/** 剛同步過，直接記成一致，不必等定期檢查；途中又改過的不算。這時已經啟用了，記不了也不算失敗 */
	private void markSame(Remote peer) {
		try {
			HaConfig pair = haSyncService.activeMaster();
			if (pair != null && haSyncService.changedSince(peer.getId()).isEmpty()) {
				haSyncService.ifStillPaired(pair, () -> settingService.applyChanges(Map.of("ha.configSame", "same"), Set.of()));
			}
		} catch (RuntimeException e) {
			logFailure("cannot record that both nodes have the same configuration", e);
		}
	}

	/** 請 b 寫入，成功後寫這一台；b 是節點或 {@link HaPeerService#peer} 給的對方，檢查要先做完 */
	Failure pair(Remote b, String vip) {
		String local = m.get("remoteStr.local");
		// 第 10 項可能等了好幾分鐘，keepalived 服務這時可能已經停了
		HaHost host = haService.readHost();
		if (host == null) {
			return new Failure("remoteStr.haMissing", local);
		}
		if (!haService.isFresh(host, System.currentTimeMillis())) {
			return new Failure("remoteStr.haStale", local);
		}
		// 第二台確認過的是這個位址，不可以改用別張網卡
		HaNic nic = haService.nicFor(host, vip, b instanceof HaPeerService.PairedPeer peer ? peer.selfIp : null);
		if (nic == null) {
			return new Failure("remoteStr.haInterface", local);
		}
		HaConfig config = new HaConfig("master", vip, b.getId(), b.getIp(), nic.address(), nic.name(), nic.prefix(),
				RANDOM.nextInt(255) + 1, newAuthPass());
		// 在請備機寫入之前就要知道這一台寫得成
		if (!isValid(config)) {
			return new Failure("remoteStr.haInterface", local);
		}

		JsonNode reply = postPeer(b, "/adminPage/remote/ha/apply", applyForm(config), pairReadTimeoutMs);
		JsonNode success = reply == null ? MissingNode.getInstance() : reply.path("success");
		if (success.isBoolean() && !success.booleanValue()) {
			// 明確拒絕代表備機沒有寫，不可以請它解除：它可能正和別台配對
			return new Failure("remoteStr.haApply", null);
		}
		if (!success.booleanValue() || !reply.path("obj").path("applied").booleanValue()) {
			// 備機可能已經寫了
			releaseStandby(b);
			return new Failure("remoteStr.haFailed", null, true);
		}

		Commit commit = null;
		try {
			Map<String, String> pairSettings = HaPeerService.pairSettings(b);
			commit = commit(config, pairSettings, pairSettings.isEmpty() ? Set.of() : Set.of(HaRequestService.REQUEST_KEY));
		} catch (RuntimeException e) {
			// 這一台的狀態不明，備機放掉了也不能說已復原
			logFailure("cannot tell whether failover is enabled on this node", e);
		}
		if (commit == Commit.DONE) {
			return null;
		}
		boolean released = releaseStandby(b);
		return new Failure(released && commit != null ? "remoteStr.haRollback" : "remoteStr.haFailed", null, true);
	}

	private Map<String, Object> applyForm(HaConfig config) {
		Map<String, Object> form = new HashMap<>();
		form.put("role", "backup");
		form.put("vip", config.vip());
		form.put("peerIp", config.selfIp());
		form.put("selfIp", config.peerIp());
		form.put("peerNodeId", haSyncService.nodeId());
		form.put("routerId", String.valueOf(config.routerId()));
		form.put("authPass", config.authPass());
		for (String key : MAIL_KEYS) {
			String value = settingService.get(key);
			if (value != null) {
				form.put(key, value);
			}
		}
		return form;
	}

	/** 請備機解除，回傳是否已確認放掉；只做一次，不論結果 */
	boolean releaseStandby(Remote b) {
		JsonNode reply = postPeer(b, "/adminPage/remote/ha/release", Map.of(), releaseReadTimeoutMs);
		// 不是布林時 booleanValue 回 false，字串的 "true" 不算
		return reply != null && reply.path("success").booleanValue() && reply.path("obj").path("released").booleanValue();
	}

	/**
	 * 主機請這一台當備機，寫入成功回 null；回 Failure 代表什麼都沒改。寫到一半又還原不了時丟例外，主機會當成無法確認。
	 * selfIp 是主機登記的這一台的位址；mail 沒有的鍵會從這一台移除，讓兩台的信箱設定相同。
	 */
	public Failure apply(String role, String vip, String peerIp, String selfIp, String peerNodeId, String routerId, String authPass,
			Map<String, String> mail) {
		return apply(role, vip, peerIp, selfIp, peerNodeId, routerId, authPass, mail, false, null);
	}

	/** 同上，由帶專用授權的主機送來：只能寫入這一台確認過的三個 IP。confirmed 是 null 時只接受已經寫入過的重送 */
	public Failure applyFromPeer(String role, String vip, String peerIp, String selfIp, String peerNodeId, String routerId,
			String authPass, Map<String, String> mail, HaRequest confirmed) {
		return apply(role, vip, peerIp, selfIp, peerNodeId, routerId, authPass, mail, true, confirmed);
	}

	private Failure apply(String role, String vip, String peerIp, String selfIp, String peerNodeId, String routerId, String authPass,
			Map<String, String> mail, boolean fromPeer, HaRequest confirmed) {
		// 整段都在鎖裡：重送的請求可能在第一次寫到一半時就到
		synchronized (commitLock) {
			HaConfig request = new HaConfig(role, vip, null, peerIp, selfIp, null, null, parseRouterId(routerId), authPass);
			HaConfig current = haService.load();
			if (current != null && isSameRequest(current, request, peerNodeId)) {
				return null;
			}
			if (current != null || haService.recheckRelease()) {
				return new Failure("remoteStr.haExists", null);
			}
			if (fromPeer && (confirmed == null || !confirmed.matches(peerIp, selfIp, vip))) {
				return new Failure("remoteStr.haMismatchSummary", null);
			}
			if (!"backup".equals(role) || !HaSyncService.isValidId(peerNodeId)) {
				return new Failure("remoteStr.haApply", null);
			}
			if (!isIpv4(vip)) {
				return new Failure("remoteStr.haFormat", null);
			}
			String local = m.get("remoteStr.local");
			HaHost host = haService.readHost();
			if (host == null) {
				return new Failure("remoteStr.haMissing", local);
			}
			if (!haService.isFresh(host, System.currentTimeMillis())) {
				return new Failure("remoteStr.haStale", local);
			}
			// nicFor 的 expectIp 是 null 時不比對位址，會選到別張網卡
			HaNic nic = selfIp == null ? null : haService.nicFor(host, vip, selfIp);
			if (nic == null) {
				return new Failure("remoteStr.haInterface", local);
			}
			HaConfig config = new HaConfig(role, vip, null, peerIp, selfIp, nic.name(), nic.prefix(), request.routerId(), authPass);
			if (!isValid(config)) {
				return new Failure("remoteStr.haApply", null);
			}

			Map<String, String> extra = new HashMap<>();
			extra.put(PEER_NODE_ID, peerNodeId);
			Set<String> remove = new HashSet<>();
			if (fromPeer) {
				extra.putAll(HaPeerService.pairSettings(confirmed.key(), confirmed.protocol(), confirmed.port()));
				remove.add(HaRequestService.INCOMING_KEY);
			}
			for (String key : MAIL_KEYS) {
				String value = mail.get(key);
				if (value == null) {
					remove.add(key);
				} else {
					extra.put(key, value);
				}
			}
			return switch (commit(config, extra, remove)) {
				case DONE -> null;
				case PAIRED -> new Failure("remoteStr.haExists", null);
				case NODE_GONE, RESTORED -> new Failure("remoteStr.haApply", null);
			};
		}
	}

	/** JDK 在連線中斷時會自動重送一次 POST：第一次已寫入的話，拒絕第二次會讓主機以為這一台沒有寫 */
	private boolean isSameRequest(HaConfig current, HaConfig request, String peerNodeId) {
		return "backup".equals(request.role()) && "backup".equals(current.role()) && StrUtil.equals(current.vip(), request.vip())
				&& StrUtil.equals(current.peerIp(), request.peerIp()) && StrUtil.equals(current.selfIp(), request.selfIp())
				&& peerNodeId != null && peerNodeId.equals(settingService.get(PEER_NODE_ID))
				&& current.routerId() == request.routerId() && request.authPass() != null
				&& request.authPass().equals(current.authPass()) && Files.exists(haService.haDir().resolve("keepalived.conf"));
	}

	/**
	 * 寫這一台的設定與 keepalived.conf；已在一組主備中就不寫。失敗時還原，還原不了丟 IllegalStateException。
	 * 先存設定再寫檔：反過來的話中斷後 keepalived 已持有 VIP，畫面卻是未啟用，停不掉。
	 * 存好設定之後就可能有人請求解除，這時才寫的設定檔不會有人刪，所以寫完要再核對一次。
	 */
	private Commit commit(HaConfig config, Map<String, String> extra, Set<String> remove) {
		synchronized (commitLock) {
			if (haService.load() != null || haService.recheckRelease()) {
				return Commit.PAIRED;
			}
			// 等備機回應時節點還可以刪除；刪掉後就沒有辦法請它放掉 VIP。兩台各自輸入 IP 的配對沒有節點，看要求還在不在
			if ("master".equals(config.role()) && (extra.containsKey(HaPeerService.PAIR_KEY)
					? StrUtil.isEmpty(settingService.get(HaRequestService.REQUEST_KEY))
					: sqlHelper.findById(config.peerId(), Remote.class) == null)) {
				logger.warn("the standby node or the request was deleted while it was being paired");
				return Commit.NODE_GONE;
			}
			Set<String> removed = new HashSet<>(remove);
			removed.addAll(STALE_KEYS);
			Set<String> touched = new HashSet<>(SAVED_KEYS);
			touched.addAll(extra.keySet());
			touched.addAll(removed);
			// 值是 null 代表原本沒有
			Map<String, String> before = new HashMap<>();
			for (String key : touched) {
				before.put(key, settingService.get(key));
			}
			try {
				// 一起寫：要求先清掉的話，狀態會短暫變成未啟用，這時中斷還會留下授權
				haService.save(config, extra, removed);
				haService.writeConf(config);
				// 一開始沒有請求，現在有就是剛發出的；已確認的也算：解除的那一邊可能還沒清設定
				if (haService.load() != null && StrUtil.isEmpty(settingService.get(RELEASE_PENDING))) {
					return Commit.DONE;
				}
				logger.warn("failover was released while it was being enabled");
			} catch (IOException | RuntimeException e) {
				logFailure("cannot save the failover settings", e);
			}
			restore(before);
			return Commit.RESTORED;
		}
	}

	private void restore(Map<String, String> before) {
		boolean restored = true;
		try {
			haService.removeConf();
		} catch (IOException | RuntimeException e) {
			logFailure("cannot remove keepalived.conf", e);
			restored = false;
		}
		// 設定檔刪不掉也要還原設定
		Map<String, String> set = new HashMap<>();
		Set<String> absent = new HashSet<>();
		before.forEach((key, value) -> {
			if (value == null) {
				absent.add(key);
			} else {
				set.put(key, value);
			}
		});
		try {
			settingService.applyChanges(set, absent);
		} catch (RuntimeException e) {
			logFailure("cannot restore the settings", e);
			restored = false;
		}
		if (!restored) {
			// 不帶原因：這個例外會被 AppFilter 整個記進 log
			throw new IllegalStateException("cannot undo the failover settings");
		}
	}

	/** 資料庫的例外訊息可能帶到寫入的值（密碼），只記類別；檔案的例外只有路徑 */
	private static void logFailure(String action, Exception e) {
		if (e instanceof IOException) {
			logger.error(action, e);
		} else {
			logger.error("{} ({})", action, ExceptionUtil.getRootCause(e).getClass().getSimpleName());
		}
	}

	private boolean isValid(HaConfig config) {
		try {
			haService.buildConf(config);
			return true;
		} catch (IllegalArgumentException e) {
			// 訊息只有欄位名
			logger.warn("cannot build keepalived.conf: {}", e.getMessage());
			return false;
		}
	}

	private static String newAuthPass() {
		StringBuilder pass = new StringBuilder();
		for (int i = 0; i < 8; i++) {
			pass.append(AUTH_PASS_CHARS.charAt(RANDOM.nextInt(AUTH_PASS_CHARS.length())));
		}
		return pass.toString();
	}

	/** 看不懂的回 0，buildConf 會拒絕 */
	private static int parseRouterId(String value) {
		return value != null && value.matches("[0-9]{1,3}") ? Integer.parseInt(value) : 0;
	}

	/**
	 * 啟用前的檢查，停在第一個不過的項目，全過回 null。順序照 Spec「錯誤處理」，第 1 到 4 項不必問對方，
	 * 只有第 3 項的「等於對方其他網卡的位址」要等第 5 項拿到對方的網卡才能查。
	 * 剛停用時 host.json 還是放掉 VIP 之前寫的那份，所以網卡上有這個 VIP 時要等到下一份才算數；過期的不算，由第 6 項擋。
	 * 本機在第 6 項重讀的那份有這個 VIP 時，也回第 3 項。
	 * 不寫主備設定與 keepalived.conf。會動到的只有：第 2 項收掉已確認的舊釋放請求、第 8 項探測用的暫時檔案，
	 * 以及第 10 項請對方套用 nginx 設定，成功時清掉兩端這一組的待套用。
	 */
	public HaCheckFail precheck(Admin admin, Remote b, String vip) {
		if (!RemoteService.isSuperAdmin(admin) || b == null) {
			return new HaCheckFail(1, "remoteStr.noPermission", null);
		}
		return precheck(b, vip, null, true);
	}

	/**
	 * 第 2 項以後。selfIp 是這一台固定要用的位址，null 代表不指定；compareConfig 是 false 時不做第 9、10 項：
	 * 不比對兩台的設定，同步與套用由 {@link #prepareStandby} 做。
	 */
	private HaCheckFail precheck(Remote b, String vip, String selfIp, boolean compareConfig) {
		// 不用只讀的 releaseConfirmed：已確認的舊請求留到啟用之後，下次停用會沿用它，等不到新 VIP 的回執
		if (haService.load() != null || haService.recheckRelease()) {
			return new HaCheckFail(2, "remoteStr.haExists", null);
		}
		if (!isIpv4(vip)) {
			return new HaCheckFail(3, "remoteStr.haFormat", null);
		}
		if (isStillOnThisNode(vip)) {
			return new HaCheckFail(3, "remoteStr.haSamePrimary", null);
		}
		if (vip.equals(b.getIp())) {
			return new HaCheckFail(3, "remoteStr.haSameStandby", null);
		}
		if (!isIpv4(b.getIp())) {
			return new HaCheckFail(4, "remoteStr.haDomain", null);
		}

		String peer = b.getIp() + ":" + b.getPort();
		// 先比版本：版本不同時 ha/host 可能不存在，或欄位的意思不一樣
		JsonNode version = postPeer(b, "/adminPage/remote/version", Map.of(), queryReadTimeoutMs);
		String peerVersion = version == null ? null : version.path("version").textValue();
		if (StrUtil.isBlank(peerVersion)) {
			return new HaCheckFail(5, "remoteStr.haUnreachable", peer);
		}
		if (!peerVersion.equals(versionConfig.currentVersion)) {
			return new HaCheckFail(5, "remoteStr.haVersion", peer);
		}
		long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(hostWaitMs);
		JsonNode peerStatus;
		HaHost peerHost;
		while (true) {
			JsonNode reply = postPeer(b, "/adminPage/remote/ha/host", Map.of(), queryReadTimeoutMs);
			HaCheckFail fail = checkPeerStatus(reply, peer);
			if (fail != null) {
				return fail;
			}
			peerStatus = reply.path("obj");
			peerHost = peerHost(peerStatus.path("interfaces"));
			if (!peerStatus.path("hostFresh").booleanValue() || !hasAddress(peerHost, vip)) {
				break;
			}
			// 對方沒有回 host.json 的時間，分不出是不是新的一份，只能等到 VIP 不見或時間到
			if (!pauseUntil(deadline)) {
				return new HaCheckFail(3, "remoteStr.haSameStandby", null);
			}
		}

		String local = m.get("remoteStr.local");
		// 重讀：等對方回應可能花了好幾秒，用第 3 項那份會誤判成過期
		HaHost host = haService.readHost();
		if (host == null) {
			return new HaCheckFail(6, "remoteStr.haMissing", local);
		}
		if (!haService.isFresh(host, System.currentTimeMillis())) {
			return new HaCheckFail(6, "remoteStr.haStale", local);
		}
		// 第 3 項看的那份沒有 VIP 或已過期，這份有就是真的在這一台。後面的 nicFor 會略過 VIP，ARP 也問不到自己，不擋就漏掉了
		if (hasAddress(host, vip)) {
			return new HaCheckFail(3, "remoteStr.haSamePrimary", null);
		}
		if (!peerStatus.path("hostExists").booleanValue()) {
			return new HaCheckFail(6, "remoteStr.haMissing", peer);
		}
		// 是否過期由對方自己算，兩台的時鐘可能不同
		if (!peerStatus.path("hostFresh").booleanValue()) {
			return new HaCheckFail(6, "remoteStr.haStale", peer);
		}

		HaNic nic = haService.nicFor(host, vip, selfIp);
		if (nic == null) {
			return new HaCheckFail(7, "remoteStr.haInterface", local);
		}
		if (haService.nicFor(peerHost, vip, null) == null) {
			return new HaCheckFail(7, "remoteStr.haInterface", peer);
		}
		// 有同網段的網卡，但節點登記的位址不在上面
		if (haService.nicFor(peerHost, vip, b.getIp()) == null) {
			return new HaCheckFail(7, "remoteStr.haSubnet", peer);
		}

		HaCheckFail used = checkVipUnused(b, vip, nic.name());
		return used != null || !compareConfig ? used : checkConfigApplied(b);
	}

	/** 本機的 host.json 有這個 VIP 時，等到下一份還有才回 true；等不到下一份也當成還在。過期的回 false，由第 6 項擋 */
	boolean isStillOnThisNode(String vip) {
		long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(hostWaitMs);
		HaHost first = haService.readHost();
		HaHost host = first;
		while (host != null && hasAddress(host, vip) && haService.isFresh(host, System.currentTimeMillis())) {
			if (host.time() != first.time() || !pauseUntil(deadline)) {
				return true;
			}
			host = haService.readHost();
		}
		return false;
	}

	/** 第 5 項裡看對方 ha/host 的部分 */
	private static HaCheckFail checkPeerStatus(JsonNode reply, String peer) {
		if (reply == null) {
			return new HaCheckFail(5, "remoteStr.haUnreachable", peer);
		}
		JsonNode success = reply.path("success");
		if (success.isBoolean() && !success.booleanValue()) {
			// 節點的 creditKey 屬於對方的受限帳號
			return new HaCheckFail(5, "remoteStr.noPermission", peer);
		}
		JsonNode enabled = reply.path("obj").path("enabled");
		JsonNode releasePending = reply.path("obj").path("releasePending");
		// 不是布林時 booleanValue 回 false，會把看不懂的回應當成沒有主備
		if (!success.booleanValue() || !enabled.isBoolean() || !releasePending.isBoolean()) {
			return new HaCheckFail(5, "remoteStr.haVersion", peer);
		}
		return enabled.booleanValue() || releasePending.booleanValue() ? new HaCheckFail(5, "remoteStr.haPeerActive", peer) : null;
	}

	static boolean hasAddress(HaHost host, String address) {
		return host.interfaces().stream().anyMatch(nic -> address.equals(nic.address()));
	}

	/** 停一下再重看；時間已到或執行緒被中斷時不等，回 false */
	private boolean pauseUntil(long deadline) {
		long left = deadline - System.nanoTime();
		if (left <= 0) {
			return false;
		}
		try {
			TimeUnit.NANOSECONDS.sleep(Math.min(left, TimeUnit.MILLISECONDS.toNanos(hostPollMs)));
			return true;
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			return false;
		}
	}

	/** 第 8 項：兩台都要問，只有其中一台碰得到的機器也算有人用。沒有明確的答案不可以當成沒有人用 */
	private HaCheckFail checkVipUnused(Remote b, String vip, String iface) {
		Boolean inUse = haService.probe(vip, iface);
		if (inUse == null) {
			logger.warn("no clear answer to the VIP probe on this node");
		} else if (!inUse) {
			inUse = probeOnPeer(b, vip);
			if (inUse == null) {
				logger.warn("no clear answer to the VIP probe on the standby");
			}
		}
		if (inUse == null) {
			return new HaCheckFail(8, "remoteStr.haFailed", null);
		}
		return inUse ? new HaCheckFail(8, "remoteStr.haUsed", null) : null;
	}

	private Boolean probeOnPeer(Remote b, String vip) {
		JsonNode reply = postPeer(b, "/adminPage/remote/ha/probe", Map.of("ip", vip), probeReadTimeoutMs);
		if (reply == null || !reply.path("success").booleanValue()) {
			return null;
		}
		JsonNode inUse = reply.path("obj").path("inUse");
		return inUse.isBoolean() ? inUse.booleanValue() : null;
	}

	/** 第 9、10 項：兩台設定一致、兩端都沒有套用失敗的類別，再請對方實際套用一次；確認成功才清主機這一組的待套用 */
	private HaCheckFail checkConfigApplied(Remote b) {
		PairState state = haSyncService.pairState(b);
		if (!state.reachable()) {
			return new HaCheckFail(9, "remoteStr.haSyncUnknown", null);
		}
		if (!"same".equals(state.baseline()) || state.anyFailed()) {
			return new HaCheckFail(9, "remoteStr.haSyncFirst", null);
		}
		// 沒有失敗的，剩下的都是已重新同步
		List<String> resynced = HaSyncService.CATEGORIES.stream()
				.filter(category -> state.localPending().containsKey(category) || state.peerPending().containsKey(category)).toList();
		HaCheckFail fail = applyOnStandby(b, resynced);
		if (fail != null) {
			return fail;
		}

		// 等對方時同一組可能又有套用失敗。推送端標記失敗時不在 exclusively 裡，所以用 HaSyncService 讀寫待套用的那把鎖
		synchronized (haSyncService) {
			if (haSyncService.pending(b.getId()).containsValue("failed")) {
				return new HaCheckFail(9, "remoteStr.haSyncFirst", null);
			}
			if (!resynced.isEmpty()) {
				haSyncService.clearPending(b.getId(), resynced);
			}
		}
		return null;
	}

	/** 第 10 項：請對方實際套用一次 nginx 設定，確認成功回 null；成功時對方清掉 resynced 這幾類的待套用 */
	private HaCheckFail applyOnStandby(Remote b, List<String> resynced) {
		JsonNode reply = postPeer(b, "/adminPage/remote/ha/applyConf",
				Map.of("sourceId", haSyncService.nodeId(), "clearPending", String.join(",", resynced)), applyReadTimeoutMs);
		HaCheckFail unconfirmed = new HaCheckFail(10, "remoteStr.haFailed", null);
		if (reply == null) {
			return unconfirmed;
		}
		JsonNode success = reply.path("success");
		if (success.isBoolean() && !success.booleanValue()) {
			return new HaCheckFail(10, "remoteStr.haPreflight", shorten(StrUtil.blankToDefault(reply.path("msg").textValue(), "-")));
		}
		// 套用失敗時 success 仍是 true，只能看 obj.ok
		JsonNode ok = reply.path("obj").path("ok");
		if (!success.booleanValue() || !ok.isBoolean()) {
			return unconfirmed;
		}
		if (!ok.booleanValue()) {
			// 對方的原因已經是完整的句子，包含停在哪一步
			String reason = reply.path("obj").path("reason").textValue();
			return StrUtil.isBlank(reason) ? unconfirmed : new HaCheckFail(10, "remoteStr.haPreflight", shorten(reason));
		}
		return null;
	}

	/**
	 * 呼叫對方的端點，回整份 JSON。沒有得到回應（連不到、逾時、斷線）回 null，這時對方可能已經做了；
	 * 有回應但不是 200 或不是 JSON 回 MissingNode，這也不代表對方沒做（做到一半出錯的 500、內容被截斷）。
	 * 只有 JSON 裡明確的 success:false 才是對方拒絕。不用 HaSyncService.postPeer：它分不出這兩種，逾時也是固定的。
	 */
	private JsonNode postPeer(Remote remote, String path, Map<String, Object> params, int readTimeoutMs) {
		return post(RemoteService.nodeUrl(remote, ""), path, HaPeerService.form(remote, params), readTimeoutMs);
	}

	/** 同上，不另外帶授權；base 是協定、位址與埠 */
	JsonNode post(String base, String path, Map<String, Object> form, int readTimeoutMs) {
		int status;
		String body;
		try (HttpResponse response = HttpRequest.post(base + path).form(form)
				.setConnectionTimeout(connectTimeoutMs).setReadTimeout(readTimeoutMs).setMaxRedirectCount(0).execute()) {
			status = response.getStatus();
			body = response.body();
		} catch (Exception e) {
			logger.warn("no reply from the standby, {}", path, e);
			return null;
		}
		if (status == 200) {
			try {
				return JSON.readTree(StrUtil.nullToEmpty(body));
			} catch (JsonProcessingException e) {
				// 例外的訊息帶有回應的片段，不可以寫進 log
				logger.warn("the standby did not reply with JSON, {}", path);
				return MissingNode.getInstance();
			}
		}
		logger.warn("the standby replied HTTP {}, {}", status, path);
		return MissingNode.getInstance();
	}

	private static String shorten(String reason) {
		return reason.codePointCount(0, reason.length()) > REASON_LIMIT
				? reason.substring(0, reason.offsetByCodePoints(0, REASON_LIMIT)) : reason;
	}

	/** 對方回的網卡清單，格式不對的項目當成沒有。time 沒有意義，不可以拿來判斷是否過期 */
	private static HaHost peerHost(JsonNode interfaces) {
		List<HaNic> nics = new ArrayList<>();
		for (JsonNode item : interfaces) {
			JsonNode name = item.path("name");
			JsonNode address = item.path("address");
			JsonNode prefix = item.path("prefix");
			if (name.isTextual() && address.isTextual() && prefix.isIntegralNumber() && prefix.canConvertToInt()) {
				nics.add(new HaNic(name.textValue(), address.textValue(), prefix.intValue()));
			}
		}
		return new HaHost(0, nics);
	}

	/** 只收 IPv4 字面值。IpMatch 會先去掉前後空白，這裡不接受：之後都用字串比對位址 */
	static boolean isIpv4(String s) {
		return s != null && s.equals(s.trim()) && s.indexOf(':') < 0 && IpMatch.isSingleIp(s);
	}
}
