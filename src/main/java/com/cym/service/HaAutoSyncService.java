package com.cym.service;

import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.stream.Collectors;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.AsycPack;
import com.cym.ext.AsycPushResult;
import com.cym.ext.HaApplyResult;
import com.cym.ext.HaConfig;
import com.cym.model.Remote;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.MessageArgs;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONUtil;

/**
 * 主機套用成功後，自動把 9 類同步給備機並請它套用（E-1010）。只送已經套用的那一份；沒送到的由定期檢查補送，
 * 要不要補送看存下的同步基準，重新啟動後也一樣。登入帳號與郵件設定不必套用，接在 9 類後面送，見 {@link HaAccountSync}。
 * 傳送都在同一條背景執行緒，套用與排程都不等它。
 */
@Component
public class HaAutoSyncService {
	/** step 是停在哪一步的代碼，reason 是給人看的原因；沒有就是 null */
	public record SyncResult(boolean ok, String step, String reason) {
	}

	enum PackStatus {
		READY, PENDING_APPLY, BUSY, CERT_FILES_MISSING
	}

	/** 已套用的 9 類；只有 READY 才有封包的 JSON 與各類指紋。JSON 帶有密碼與私鑰，不可以印出來 */
	record AppliedPack(PackStatus status, String json, Map<String, String> fingerprints) {
		@Override
		public String toString() {
			return "AppliedPack[status=" + status + "]";
		}
	}

	/** 9 類沒有確認送到：step 是停在哪一步的代碼，detail 是給人看的原因，不知道時是空字串 */
	record Problem(String step, String detail) {
		/** detail 可能是備機給的文字，不印 */
		@Override
		public String toString() {
			return "Problem[step=" + step + "]";
		}
	}

	/**
	 * 一次背景工作。send 是 9 類一定要送；false 是先檢查，兩台不一致才送。all 是帳號與郵件設定也一定要送；false 是有變更才送。
	 * 由 queue 保護；開始做之後就不會再併進新的要求。
	 */
	private static final class Run {
		boolean send;
		boolean all;
		final CompletableFuture<SyncResult> done = new CompletableFuture<>();
	}

	/** 最近一次沒有成功的原因，只屬於 pair 這組配對 */
	private record Failure(HaConfig pair, String step, String reason) {
	}

	private static final List<String> CATEGORIES = HaSyncService.CATEGORIES;
	private static final String PENDING_APPLY = "pendingApply";
	private static final String RETRYING = "retrying";
	private static final String SYNCING = "syncing";
	private static final String UNKNOWN = "unknown";
	private static final String SAME = "same";
	private static final String CONFIG_SAME = "ha.configSame";
	/** 途中丟了例外時的 step */
	private static final String ERROR = "error";
	/** 沒有送達，或備機沒有收下 */
	static final String SEND = "send";
	/** 備機的憑證檔沒有換掉 */
	static final String FILES = "files";
	private static final SyncResult DONE = new SyncResult(true, null, null);
	/** 沒有送，也不是失敗：不是啟用中的主機、還不能送，或途中換了配對 */
	private static final SyncResult NOT_READY = new SyncResult(false, "notReady", null);
	/** 備機停在哪一步 → 確定失敗、無法確認時的訊息鍵 */
	private static final Map<String, List<String>> STEP_KEYS = Map.of("check", List.of("haCheck", "haCheckUnknown"), "replace",
			List.of("haApplyStep", "haApplyUnknown"), "reload", List.of("haReload", "haReloadUnknown"), "files",
			List.of("haFiles", "haFiles"));

	private final Logger logger = LoggerFactory.getLogger(HaAutoSyncService.class);
	private final Object queue = new Object();
	/** 下一次要做的；執行中再來的都併進這一個，所以結束後只再做一次 */
	private Run next;
	private Run current;
	private Thread worker;
	private volatile Failure failure;
	/** 帳號或郵件設定沒有送到；和 9 類分開記，一邊恢復不會蓋掉另一邊 */
	private volatile Failure accountFailure;

	@Inject
	SettingService settingService;
	@Inject
	ConfService confService;
	@Inject
	HaPeerService haPeerService;
	@Inject
	HaSyncService haSyncService;
	@Inject
	HaAppliedConf haAppliedConf;
	@Inject
	HaAccountSync haAccountSync;
	@Inject
	MessageUtils m;

	/** 確認重新載入成功後呼叫：交給背景執行緒就返回，不會丟例外。不是啟用中的主機時什麼都不做 */
	public void trigger() {
		start(true);
	}

	/** 定期檢查時呼叫：存下的基準顯示兩台不一致才補送，已經一致就不送。和 {@link #trigger} 一樣立刻返回 */
	public void retry() {
		start(false);
	}

	/**
	 * 現在就全部送一次（沒有變更的也送）並等到結果，備機套用可能要幾分鐘。持有 ConfWriteLock 時不可以呼叫，打包會等不到鎖。
	 * 9 類沒有成功就回它的結果；step 是 accounts 或 mail 時，9 類已經送到並套用。
	 */
	public SyncResult syncNow() {
		if (haSyncService.activeMaster() == null) {
			return NOT_READY;
		}
		try {
			return enqueue(true, true).done.get();
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			return new SyncResult(false, "interrupted", null);
		} catch (ExecutionException e) {
			// 背景執行緒只會交出結果，不會交出例外
			throw new IllegalStateException(e);
		}
	}

	/**
	 * 給畫面的同步狀態：state、reason（沒有就是 null）與 mailPending；這一台不是啟用中的主機時回 null。
	 * 會一直被讀，所以不問備機，也不等 ConfWriteLock。同時符合多種時取最前面的：未套用的修改要管理者處理，排在重試前面。
	 * 帳號沒有送到就不算一致；郵件設定沒有送到不影響 state，只看 mailPending。
	 */
	public Map<String, Object> state() {
		HaConfig pair = haSyncService.activeMaster();
		if (pair == null) {
			return null;
		}
		if (hasUnapplied()) {
			return view(PENDING_APPLY, m.get("remoteStr.haSyncPendingApply"));
		}
		if (!haPeerService.syncReady()) {
			return view(UNKNOWN, null);
		}
		Failure failed = failureOf(pair);
		if (failed != null) {
			return view(RETRYING, failed.reason());
		}
		boolean accountsPending = haAccountSync.accountsPending();
		Failure accounts = ofPair(accountFailure, pair);
		if (accountsPending && accounts != null && !HaAccountSync.MAIL.equals(accounts.step())) {
			return view(RETRYING, accounts.reason());
		}
		// 重新啟動後沒有上面那一筆，存下的待套用仍看得出上次沒有成功
		Map<String, String> unconfirmed = haSyncService.pending(pair.peerId());
		if (!unconfirmed.isEmpty()) {
			return view(RETRYING, unconfirmed(unconfirmed.keySet()));
		}
		if (accountsPending || isSending() || !haSyncService.changedSince(pair.peerId()).isEmpty()) {
			return view(SYNCING, null);
		}
		String judged = settingService.get(CONFIG_SAME);
		if (SAME.equals(judged)) {
			return view(SAME, null);
		}
		if ("different".equals(judged)) {
			// 9 類都送到了，只剩待推的憑證；它另外有 certPushPending。其餘是備機自己改過，下一次檢查會補送
			return view(isCertPushPending() ? SAME : SYNCING, null);
		}
		return view(UNKNOWN, null);
	}

	/**
	 * 在同一次 ConfWriteLock 內打包 9 類並和已套用的記錄比對，相同才交出來；之後才存的修改不會混進去。
	 * 只打包不傳送，呼叫端要在放開鎖之後才送。啟用主備時也用它取同一份。
	 */
	AppliedPack packApplied() {
		if (ConfWriteLock.tryAcquire("op=haAutoSync") != ConfWriteLock.Result.ACQUIRED) {
			return new AppliedPack(PackStatus.BUSY, null, null);
		}
		AsycPack pack;
		Map<String, String> fingerprints;
		try {
			pack = confService.getAsycPack(CATEGORIES.toArray(new String[0]));
			fingerprints = haSyncService.fingerprints(pack, CATEGORIES);
			if (!haAppliedConf.isCurrent(fingerprints)) {
				return new AppliedPack(PackStatus.PENDING_APPLY, null, null);
			}
		} finally {
			ConfWriteLock.unlock();
		}
		return haSyncService.certFilesPacked(pack)
				? new AppliedPack(PackStatus.READY, JSONUtil.toJsonPrettyStr(pack), fingerprints)
				: new AppliedPack(PackStatus.CERT_FILES_MISSING, null, null);
	}

	/**
	 * 有沒有存了還沒套用的修改：都套用了是 READY，否則 PENDING_APPLY；等不到 ConfWriteLock 時是 BUSY，不可以當成都套用了。
	 * 只比對不打包，送出主備要求前用；真的要送設定時仍以 {@link #packApplied} 為準。
	 */
	PackStatus checkApplied() {
		if (ConfWriteLock.tryAcquire("op=haRequest") != ConfWriteLock.Result.ACQUIRED) {
			return PackStatus.BUSY;
		}
		try {
			return haAppliedConf.isCurrent(haSyncService.fingerprints(CATEGORIES)) ? PackStatus.READY : PackStatus.PENDING_APPLY;
		} finally {
			ConfWriteLock.unlock();
		}
	}

	private void start(boolean send) {
		try {
			if (haSyncService.activeMaster() != null) {
				enqueue(send, false);
			}
		} catch (RuntimeException e) {
			// 例外訊息可能帶到設定內容，只記類別名
			logger.warn("Automatic sync not started ({})", e.getClass().getSimpleName());
		}
	}

	private Run enqueue(boolean send, boolean all) {
		synchronized (queue) {
			if (next == null) {
				next = new Run();
			}
			next.send |= send;
			next.all |= all;
			if (worker == null) {
				Thread thread = new Thread(this::work, "ha-auto-sync");
				thread.setDaemon(true);
				thread.start();
				worker = thread;
			}
			return next;
		}
	}

	/** 背景執行緒：做到沒有下一個就結束 */
	private void work() {
		while (true) {
			Run run;
			synchronized (queue) {
				run = next;
				current = run;
				next = null;
				if (run == null) {
					worker = null;
					return;
				}
			}
			SyncResult result = new SyncResult(false, ERROR, null);
			try {
				result = execute(run);
			} catch (RuntimeException | Error e) {
				// 這條執行緒停掉的話，之後都不會再同步
				logger.warn("Automatic sync run failed ({})", e.getClass().getSimpleName());
			}
			// 先收掉 current 再交出結果，等結果的人接著讀狀態才不會還是同步中
			synchronized (queue) {
				current = null;
			}
			run.done.complete(result);
		}
	}

	private SyncResult execute(Run run) {
		HaConfig pair = haSyncService.activeMaster();
		if (pair == null) {
			return NOT_READY;
		}
		SyncResult categories = syncCategories(pair, run);
		// 9 類到這裡就做完了，之後只剩郵件設定時不算同步中
		setForced(run, false);
		// 帳號與郵件設定不必等套用，9 類沒有送成也照送
		SyncResult accounts = syncAccounts(pair, run.all);
		return categories.ok() ? accounts : categories;
	}

	private SyncResult syncAccounts(HaConfig pair, boolean all) {
		Failure before = ofPair(accountFailure, pair);
		SyncResult result;
		try {
			Remote peer = haPeerService.peer();
			result = haAccountSync.push(peer, all, () -> canSend(pair, peer));
		} catch (RuntimeException e) {
			if (before == null || !ERROR.equals(before.step())) {
				// 例外訊息可能帶到帳號或郵件設定，只記類別名
				logger.warn("Automatic sync of accounts and mail settings failed ({})", e.getClass().getSimpleName());
			}
			result = new SyncResult(false, ERROR, unconfirmed(CATEGORIES));
		}
		if (result.ok()) {
			if (accountFailure != null) {
				accountFailure = null;
				logger.info("Automatic sync recovered");
			}
		} else if (!NOT_READY.step().equals(result.step())) {
			if (before == null || !before.step().equals(result.step())) {
				logger.warn("Automatic sync to the standby not confirmed ({})", result.step());
			}
			accountFailure = new Failure(pair, result.step(), result.reason());
		}
		return result;
	}

	private SyncResult syncCategories(HaConfig pair, Run run) {
		try {
			return sync(pair, run);
		} catch (RuntimeException e) {
			Failure before = failureOf(pair);
			if (before == null || !ERROR.equals(before.step())) {
				// 例外訊息可能帶到設定內容，只記類別名；之後的重試不重複記
				logger.warn("Automatic sync failed ({})", e.getClass().getSimpleName());
			}
			return failed(pair, ERROR, unconfirmed(CATEGORIES));
		}
	}

	private SyncResult sync(HaConfig pair, Run run) {
		buildRecord();
		// 先用便宜的比對擋掉；真正算數的是 packApplied 在鎖內的那一次
		if (hasUnapplied()) {
			return pendingApply();
		}
		if (!haPeerService.syncReady()) {
			return NOT_READY;
		}
		boolean check = !isForced(run);
		if (check && failureOf(pair) == null && SAME.equals(settingService.get(CONFIG_SAME))) {
			return DONE;
		}
		// 沒有識別時 pairState 不會問對方
		haSyncService.ensureNodeId();
		HaSyncService.PairState state = haSyncService.pairState(haPeerService.peer());
		if (!state.reachable()) {
			String reason = MessageArgs.fillArgs(m.get("remoteStr.haStandbyDown"), pair.peerIp());
			boolean nothingToSend = check && failureOf(pair) == null && state.localPending().isEmpty()
					&& haSyncService.changedSince(pair.peerId()).isEmpty();
			return nothingToSend ? new SyncResult(false, "connect", reason) : failed(pair, "connect", reason);
		}
		if (check && SAME.equals(state.baseline()) && state.localPending().isEmpty() && state.peerPending().isEmpty()) {
			recovered();
			return DONE;
		}
		setForced(run, true);
		SyncResult result;
		// 和續期推送輪流：交錯的話，兩台記下的憑證編號會對不上
		haSyncService.certPushLock.lock();
		try {
			result = send(pair);
		} finally {
			haSyncService.certPushLock.unlock();
		}
		if (result.ok()) {
			// 這段時間續期的憑證拿不到鎖，接著推，不必等下一次檢查
			haSyncService.pushCertToPeer(null);
			if (!isCertPushPending()) {
				haSyncService.ifStillPaired(pair, () -> settingService.applyChanges(Map.of(CONFIG_SAME, SAME), Set.of()));
			}
		}
		return result;
	}

	/** 只在持有 certPushLock 時呼叫 */
	private SyncResult send(HaConfig pair) {
		AppliedPack pack = packApplied();
		switch (pack.status()) {
			case PENDING_APPLY:
				return pendingApply();
			case BUSY:
				return new SyncResult(false, "busy", m.get("confStr.busyRetry"));
			case CERT_FILES_MISSING:
				return failed(pair, FILES, m.get("remoteStr.haFiles"));
			default:
		}
		String syncId = UUID.randomUUID().toString();
		String token = haSyncService.haToken(syncId);
		if (token == null) {
			return failed(pair, "token", unconfirmed(CATEGORIES));
		}
		// 等鎖與打包都要時間，送出前再看一次
		Remote peer = haPeerService.peer();
		if (!canSend(pair, peer)) {
			return NOT_READY;
		}
		Problem problem = deliver(peer, pack, syncId, Map.of("haApply", "true", "haToken", token), haSyncService.certPushWaitMs);
		// 途中停用或換了配對時，結果不屬於現在這一組，什麼都不記
		if (problem != null) {
			return haSyncService.ifStillPaired(pair, () -> haSyncService.markFailed(pair.peerId(), CATEGORIES))
					? failed(pair, problem.step(), retryReason(problem))
					: NOT_READY;
		}
		boolean saved = haSyncService.ifStillPaired(pair, () -> {
			haSyncService.commitSource(pair.peerId(), syncId, pack.fingerprints());
			haSyncService.clearPending(pair.peerId(), CATEGORIES);
		});
		if (!saved) {
			return NOT_READY;
		}
		recovered();
		return DONE;
	}

	/** 送出前才看：可以送設定，配對還是開始時的那一組，而且 peer 就是它的備機 */
	private boolean canSend(HaConfig pair, Remote peer) {
		return haPeerService.syncReady() && HaSyncService.samePair(pair, haSyncService.activeMaster()) && peer != null
				&& Objects.equals(peer.getId(), pair.peerId());
	}

	/**
	 * 把 9 類送給 peer 並驗回執，最多等 waitMs；確認成功回 null。背景同步與啟用主備共用，配對還在不在由呼叫端先看。
	 * apply 是請備機寫入後接著套用的授權欄位；空的就只寫入，這時只看有沒有收下與換掉憑證檔。不記同步基準。
	 */
	Problem deliver(Remote peer, AppliedPack pack, String syncId, Map<String, String> apply, long waitMs) {
		Map<String, String> extra = new HashMap<>(apply);
		extra.put("syncId", syncId);
		extra.put("syncCategories", String.join(",", CATEGORIES));
		extra.put("sourceId", haSyncService.ensureNodeId());
		return problem(haSyncService.sendInTime(peer, pack.json(), extra, waitMs), syncId, !apply.isEmpty());
	}

	/** 備機確認收到同一組、換掉憑證檔，applies 時還要套用成功，才回 null；否則是停在哪一步與原因 */
	private Problem problem(AsycPushResult reply, String syncId, boolean applies) {
		if (reply == null || !reply.ok()) {
			return new Problem(SEND, reply == null ? "" : StrUtil.nullToEmpty(reply.reason()));
		}
		HaApplyResult apply = reply.apply();
		boolean matches = syncId.equals(reply.syncId()) && reply.categories() != null && reply.categories().size() == CATEGORIES.size()
				&& new HashSet<>(reply.categories()).equals(Set.copyOf(CATEGORIES));
		if (!matches || applies && apply == null) {
			return new Problem("receipt", m.get("remoteStr.haUnknown"));
		}
		if (applies && !apply.ok()) {
			List<String> keys = STEP_KEYS.get(StrUtil.nullToEmpty(apply.step()));
			String own = keys == null ? m.get("remoteStr.haUnknown")
					: MessageArgs.fillArgs(m.get("remoteStr." + keys.get(apply.unknown() ? 1 : 0)), "-");
			// 步驟名稱是備機給的文字，不認得的不往外帶
			return new Problem(keys == null ? "apply" : apply.step(), StrUtil.blankToDefault(apply.reason(), own));
		}
		return Boolean.TRUE.equals(reply.filesOk()) ? null : new Problem(FILES, m.get("remoteStr.haFiles"));
	}

	/** 背景同步之後會自己重試，所以原因帶上這句；send 以外的是備機寫入了，但沒有確認套用成功 */
	private String retryReason(Problem problem) {
		if (SEND.equals(problem.step())) {
			return StrUtil.isBlank(problem.detail()) ? unconfirmed(CATEGORIES) : problem.detail();
		}
		return MessageArgs.fillArgs(m.get("remoteStr.haSyncReason"), problem.detail());
	}

	private SyncResult pendingApply() {
		return new SyncResult(false, PENDING_APPLY, m.get("remoteStr.haSyncPendingApply"));
	}

	private String unconfirmed(Collection<String> categories) {
		String names = categories.size() == CATEGORIES.size() ? m.get("serverStr.all")
				: categories.stream().map(category -> m.get("remoteStr.data" + StrUtil.upperFirst(category)))
						.collect(Collectors.joining(", "));
		return MessageArgs.fillArgs(m.get("remoteStr.haApplyPending"), names);
	}

	/** 定期檢查會一直重試，停在同一步只記一次；reason 可能有備機給的文字，不記 */
	private SyncResult failed(HaConfig pair, String step, String reason) {
		Failure before = failureOf(pair);
		if (before == null || !before.step().equals(step)) {
			logger.warn("Automatic sync to the standby not confirmed ({})", step);
		}
		failure = new Failure(pair, step, reason);
		return new SyncResult(false, step, reason);
	}

	private void recovered() {
		if (failure != null) {
			failure = null;
			logger.info("Automatic sync recovered");
		}
	}

	private Failure failureOf(HaConfig pair) {
		return ofPair(failure, pair);
	}

	/** 上一組配對留下的不算 */
	private static Failure ofPair(Failure last, HaConfig pair) {
		return last != null && HaSyncService.samePair(last.pair(), pair) ? last : null;
	}

	/** 有沒有存了還沒套用的修改；還沒有記錄、無法確定時也算 */
	private boolean hasUnapplied() {
		return !haAppliedConf.matchesRecord(haSyncService.fingerprints(CATEGORIES));
	}

	/** 升級之前就在用的主機沒有記錄：線上檔案和資料庫相同就建立 */
	private void buildRecord() {
		if (haAppliedConf.hasRecord() || ConfWriteLock.tryAcquire("op=haAppliedRecord") != ConfWriteLock.Result.ACQUIRED) {
			return;
		}
		try {
			haAppliedConf.isCurrent(haSyncService.fingerprints(CATEGORIES));
		} finally {
			ConfWriteLock.unlock();
		}
	}

	private boolean isCertPushPending() {
		return "true".equals(settingService.get("ha.certPushPending"));
	}

	private boolean isSending() {
		synchronized (queue) {
			return next != null && next.send || current != null && current.send;
		}
	}

	private boolean isForced(Run run) {
		synchronized (queue) {
			return run.send;
		}
	}

	private void setForced(Run run, boolean send) {
		synchronized (queue) {
			run.send = send;
		}
	}

	private Map<String, Object> view(String state, String reason) {
		Map<String, Object> view = new LinkedHashMap<>();
		view.put("state", state);
		view.put("reason", reason);
		view.put("mailPending", haAccountSync.mailPending());
		return view;
	}
}
