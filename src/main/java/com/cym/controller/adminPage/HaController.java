package com.cym.controller.adminPage;

import static com.cym.utils.MessageArgs.fillArgs;

import java.io.IOException;
import java.net.ConnectException;
import java.net.MalformedURLException;
import java.net.NoRouteToHostException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.locks.ReentrantLock;

import org.noear.snack4.Feature;
import org.noear.snack4.ONode;
import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.VersionConfig;
import com.cym.ext.HaApplyResult;
import com.cym.ext.HaHost;
import com.cym.ext.HaNic;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.HaAccountSync;
import com.cym.service.HaAutoSyncService;
import com.cym.service.HaEnableService;
import com.cym.service.HaHeartbeat;
import com.cym.service.HaPeerService;
import com.cym.service.HaRekeyService;
import com.cym.service.HaRequestService;
import com.cym.service.HaService;
import com.cym.service.HaSyncService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.core.util.StrUtil;
import cn.hutool.http.HttpRequest;
import cn.hutool.http.HttpResponse;

/** 主備（E-957）。路徑在 adminPage/remote 底下，AppFilter 不會把它轉發到遠端節點；回應不可放進 authPass、routerId */
@Controller
@Mapping("/adminPage/remote/ha")
public class HaController extends BaseController {
	private static final Logger logger = LoggerFactory.getLogger(HaController.class);

	/** {@link #host} 回的欄位裡轉給前端的；releasePending 與對方多回的都不轉 */
	private static final List<String> HOST_FIELDS = List.of("hostExists", "hostFresh", "interfaces", "enabled", "role", "state",
			"vipHere", "version");
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);

	@Inject
	HaService haService;
	@Inject
	HaSyncService haSyncService;
	@Inject
	HaEnableService haEnableService;
	@Inject
	HaRequestService haRequestService;
	@Inject
	HaPeerService haPeerService;
	@Inject
	HaRekeyService haRekeyService;
	@Inject
	HaHeartbeat haHeartbeat;
	@Inject
	HaAutoSyncService haAutoSyncService;
	@Inject
	HaAccountSync haAccountSync;
	@Inject
	SettingService settingService;
	@Inject
	VersionConfig versionConfig;

	/** 請備機解除的逾時；不是常數，測試才能縮短 */
	int releaseConnectTimeoutMs = 3_000;
	/** 要比備機等回執的上限（HaService.releaseWaitMs，10 秒）長 */
	int releaseReadTimeoutMs = 15_000;
	/** 同時只取消一次：後到的會再問已經解除的備機，也會在清完之後又寫入取消的標記 */
	private final ReentrantLock disabling = new ReentrantLock();

	/** 這一台的主備狀態、設定是否一致、心跳與兩台的服務，登入即可讀；這一台是主機時多回 peer（備機的狀態） */
	@Mapping("status")
	public JsonResult status() {
		Map<String, Object> status = haService.localStatus();
		boolean superAdmin = RemoteService.isSuperAdmin(getAdmin());
		status.put("superAdmin", superAdmin);
		putConfigFields(status);
		status.putAll(haRequestService.status(superAdmin));
		Map<String, Object> heartbeat = haHeartbeat.status();
		status.putAll(heartbeat);
		status.put("sync", autoSync(superAdmin));
		// 沒有啟用時 role 是 null
		if ("master".equals(status.get("role"))) {
			status.put("peer", peer(superAdmin, heartbeat));
			String paused = haRekeyService.pausedReason();
			if (paused != null) {
				status.put("sync", pausedSync(status.get("sync"), paused));
			}
		}
		return writeWithNulls(renderSuccess(status));
	}

	/** 授權還沒換好，同步暫停；自動同步（E-1010）自己的狀態這時沒有意義，只留它的其他欄位 */
	private static Map<String, Object> pausedSync(Object sync, String reason) {
		Map<String, Object> paused = new LinkedHashMap<>();
		paused.put("mailPending", false);
		if (sync instanceof Map<?, ?> fields) {
			fields.forEach((name, value) -> paused.put(String.valueOf(name), value));
		}
		paused.put("state", "paused");
		paused.put("reason", reason);
		return paused;
	}

	/** 這一台的網卡與主備狀態，啟用前檢查與主機查備機都用它；只限超管與配對的主機 */
	@Mapping("host")
	public JsonResult host() {
		if (!RemoteService.isSuperAdmin(getAdmin()) && !isPeerCall()) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		// 只讀一次，網卡與是否過期才會來自同一份內容；所以不用會再讀一次的 localStatus()
		HaHost host = haService.readHost();
		boolean hostFresh = haService.isFresh(host, System.currentTimeMillis());
		boolean enabled = "true".equals(settingService.get("ha.enabled"));
		String state = enabled ? haService.readState() : null;
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("hostExists", host != null);
		obj.put("hostFresh", hostFresh);
		obj.put("interfaces", interfaces(host));
		obj.put("enabled", enabled);
		obj.put("role", enabled ? settingService.get("ha.role") : null);
		obj.put("state", state);
		obj.put("vipHere", enabled ? hostFresh && "MASTER".equals(state) : null);
		obj.put("version", versionConfig.currentVersion);
		obj.put("releasePending", haService.recheckRelease());
		return writeWithNulls(renderSuccess(obj));
	}

	/**
	 * 從這一台問 ip 有沒有人在用，主機啟用前用它；只限超管與配對的主機。inUse 是 null 代表沒有明確的答案（也包含沒有同網段的網卡），
	 * 不可以當成沒有人用。
	 */
	@Mapping("probe")
	public JsonResult probe(String ip) {
		if (!RemoteService.isSuperAdmin(getAdmin()) && !isPeerCall()) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		HaNic nic = haService.nicFor(haService.readHost(), ip, null);
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("inUse", nic == null ? null : haService.probe(ip, nic.name()));
		return writeWithNulls(renderSuccess(obj));
	}

	/**
	 * 這一台要當主機，請第二台確認；只限登入這一台的超管。協定與埠取自管理者開這一頁的網址，兩台要相同。
	 * 要等兩台探測 VIP，最久約 1 分鐘，見 {@link HaRequestService#request}；呼叫端的逾時要比它長。
	 */
	@Mapping("request")
	public JsonResult request(String primaryIp, String standbyIp, String vip) {
		if (!isLocalSuperAdmin()) {
			return renderError(m.get("remoteStr.haPermission"));
		}
		String protocol = null;
		int port = -1;
		try {
			// 不用 URI：主機名有底線時它讀不出埠
			URL page = new URL(Context.current().url());
			protocol = page.getProtocol();
			port = page.getPort() < 0 ? page.getDefaultPort() : page.getPort();
		} catch (MalformedURLException e) {
			// 交給 request 拒絕
			logger.warn("cannot read the page address");
		}
		return renderResult(haRequestService.request(primaryIp, standbyIp, vip, protocol, port));
	}

	/** 第一台取消還沒確認的要求；只限登入這一台的超管 */
	@Mapping("cancelRequest")
	public JsonResult cancelRequest() {
		if (!isLocalSuperAdmin()) {
			return renderError(m.get("remoteStr.haPermission"));
		}
		return renderResult(haRequestService.cancel());
	}

	/** 第二台確認要求：管理者再輸入一次三個 IP，和第一台的相同才啟用；只限登入這一台的超管 */
	@Mapping("confirm")
	public JsonResult confirm(String primaryIp, String standbyIp, String vip) {
		if (!isLocalSuperAdmin()) {
			return renderError(m.get("remoteStr.haConfirmPermission"));
		}
		return renderResult(haRequestService.confirm(primaryIp, standbyIp, vip));
	}

	/**
	 * 第二台確認之後請第一台啟用；不用登入，AppFilter 只放行 POST。key 是之後兩台互相呼叫的授權。
	 * 只回結果、原因的訊息鍵、不相同的欄位名稱與看到的來源位址，第二台用自己的語言顯示。
	 */
	@Mapping("accept")
	public JsonResult accept(String id, String primaryIp, String standbyIp, String vip, String key) {
		String sourceIp = Context.current().remoteIp();
		HaRequestService.Result accepted = haRequestService.accept(id, primaryIp, standbyIp, vip, key, sourceIp);
		JsonResult result = accepted.key() == null ? renderSuccess() : renderError();
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("reason", accepted.key());
		obj.put("fields", List.copyOf(accepted.fields().keySet()));
		obj.put("seenIp", HaRequestService.ipv4Of(sourceIp));
		result.setObj(obj);
		return writeWithNulls(result);
	}

	/** 第一台請這一台當備機；不用登入，AppFilter 只放行 POST。只回結果、原因的訊息鍵與看到的來源位址 */
	@Mapping("invite")
	public JsonResult invite(String id, String version, String protocol, String port, String primaryIp, String standbyIp, String vip) {
		HaRequestService.InviteReply reply = haRequestService.invite(id, version, protocol, port, primaryIp, standbyIp, vip,
				Context.current().remoteIp());
		JsonResult result = reply.reason() == null ? renderSuccess() : renderError();
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("reason", reply.reason());
		obj.put("seenIp", reply.seenIp());
		result.setObj(obj);
		return writeWithNulls(result);
	}

	/** 第一台撤回要求；不用登入，AppFilter 只放行 POST。編號或來源不符時什麼都不做，也一樣回成功 */
	@Mapping("withdraw")
	public JsonResult withdraw(String id) {
		haRequestService.withdraw(id, Context.current().remoteIp());
		return writeWithNulls(renderSuccess());
	}

	/** 主機把升級前的配對換成專用授權（E-1018）；不用登入，AppFilter 只放行主機送來的 POST，授權由 HaRekeyService 驗 */
	@Mapping("rekey")
	public JsonResult rekey(String key, String protocol, String port, String creditKey) {
		boolean accepted = haRekeyService.accept(key, protocol, port, creditKey, Context.current().remoteIp());
		return writeWithNulls(accepted ? renderSuccess() : renderError(m.get("remoteStr.noPermission")));
	}

	/** 不用 getAdmin()：它也收 token 與 creditKey。帶了 creditKey 的一律拒絕，有效的 creditKey 會讓 AppFilter 略過 CSRF 檢查 */
	private static boolean isLocalSuperAdmin() {
		Context ctx = Context.current();
		return Boolean.TRUE.equals(ctx.session("isLogin")) && ctx.session("admin") instanceof Admin admin
				&& RemoteService.isSuperAdmin(admin) && ctx.param("creditKey") == null;
	}

	/** 配對的主機帶專用授權送來的；它沒有帳號 */
	private boolean isPeerCall() {
		return haPeerService.isPeerCall(Context.current());
	}

	private JsonResult renderResult(HaRequestService.Result result) {
		JsonResult json = result.key() == null ? renderSuccess() : renderError(fillArgs(m.get(result.key()), result.arg()));
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("fields", result.fields());
		obj.put("phase", haRequestService.phase());
		json.setObj(obj);
		return writeWithNulls(json);
	}

	/**
	 * 在這一台對一台節點啟用主備，這一台是主機；只限超管。mailMissing 是沒有設定通知信箱。
	 * 要等備機套用 nginx 設定，最久可能 6 分鐘，見 {@link HaEnableService#enable}；呼叫端的逾時要比它長。
	 */
	@Mapping("enable")
	public JsonResult enable(String remoteId, String vip) {
		Admin admin = getAdmin();
		if (!RemoteService.isSuperAdmin(admin)) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		HaEnableService.Failure failure = haEnableService.enable(admin, remoteId, vip);
		return failure != null ? renderFailure(failure)
				: writeWithNulls(renderSuccess(Map.of("mailMissing", StrUtil.isBlank(settingService.get("mail")))));
	}

	/** 主機啟用時請這一台當備機；只限超管與配對的主機，後者只能寫入這一台確認過的 IP。拒絕時什麼都沒改；內容相同的重送也回 applied */
	@Mapping("apply")
	public JsonResult apply(String role, String vip, String peerIp, String selfIp, String peerNodeId, String routerId,
			String authPass) {
		boolean peerCall = !RemoteService.isSuperAdmin(getAdmin());
		if (peerCall && !isPeerCall()) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		Map<String, String> mail = new LinkedHashMap<>();
		for (String key : HaEnableService.MAIL_KEYS) {
			mail.put(key, Context.current().param(key));
		}
		HaEnableService.Failure failure = peerCall
				? haEnableService.applyFromPeer(role, vip, peerIp, selfIp, peerNodeId, routerId, authPass, mail,
						haRequestService.confirmedRequest())
				: haEnableService.apply(role, vip, peerIp, selfIp, peerNodeId, routerId, authPass, mail);
		return failure != null ? renderFailure(failure) : writeWithNulls(renderSuccess(Map.of("applied", true)));
	}

	/** arg 可能是對方節點給的純文字，前端也當純文字顯示，所以不跳脫 */
	private JsonResult renderFailure(HaEnableService.Failure failure) {
		return renderError(fillArgs(m.get(failure.key()), failure.arg()));
	}

	/**
	 * 解除這一台的主備；released 是否已確認 VIP 不在網卡上。可重複呼叫，回執晚到時再呼叫一次就會是 true。
	 * 只限超管與配對的主機。沒確認也回 success，看 obj.released。
	 */
	@Mapping("release")
	public JsonResult release() {
		if (!RemoteService.isSuperAdmin(getAdmin()) && !isPeerCall()) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		boolean released = false;
		try {
			released = haService.releaseVip();
			haService.clear();
			if (released) {
				haService.completeRelease();
			}
		} catch (IOException e) {
			// 設定要留著：請求可能沒發出去，清掉的話下一次會當成沒啟用過而回 true
			logger.error("cannot release the VIP", e);
		}
		return writeWithNulls(renderSuccess(Map.of("released", released)));
	}

	/**
	 * 停用主備；只限超管，只能在主機按。連備機一起解除，備機沒確認時只解除主機，回 partial 與 reason；結果也記下來，重新整理後看得到。
	 * 正在背景啟用時不能停用，回目前的 phase。這一台沒確認放掉 VIP 就回錯誤、設定留著，再按一次會接著確認，已經確認的備機不重問。
	 */
	@Mapping("disable")
	public JsonResult disable() {
		if (!RemoteService.isSuperAdmin(getAdmin())) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		if ("enabling".equals(haRequestService.phase())) {
			return renderResult(new HaRequestService.Result("remoteStr.haChecking", null, Map.of()));
		}
		if (!disabling.tryLock()) {
			return renderError(m.get("remoteStr.haChecking"));
		}
		try {
			return disableNow(settingService.get("ha.role"));
		} finally {
			disabling.unlock();
		}
	}

	private JsonResult disableNow(String role) {
		if ("backup".equals(role)) {
			// 只解除備機的話主機不知道，會繼續持有 VIP
			return renderError(m.get("remoteStr.haPrimaryDisables"));
		}
		boolean master = "master".equals(role);
		// 先請備機放掉：主機先放的話，備機會接手 VIP
		String reason = master ? releaseStandby() : null;
		boolean released = false;
		try {
			released = haService.releaseVip();
		} catch (IOException e) {
			logger.error("cannot release the VIP", e);
		}
		if (!released) {
			return renderError(m.get(master ? "remoteStr.haDisableError" : "remoteStr.haLocalError"));
		}
		haService.clear(master ? haRequestService.disabledResult(reason) : Map.of());
		haService.completeRelease();
		Map<String, Object> obj = new LinkedHashMap<>();
		if (master) {
			obj.put("partial", reason != null);
			if (reason != null) {
				obj.put("reason", reason);
			}
		} else {
			obj.put("localOnly", true);
		}
		return writeWithNulls(renderSuccess(obj));
	}

	/**
	 * 在這一台檢查、替換、重新載入；三步都確認成功才清 sourceId 這一組裡 clearPending 列出的類別（逗號分隔，all 是全部）。
	 * 只限超管與配對的主機。套用失敗也回 success，看 obj.ok。
	 */
	@Mapping("applyConf")
	public JsonResult applyConf(String sourceId, String clearPending) {
		boolean peerCall = !RemoteService.isSuperAdmin(getAdmin());
		if (peerCall && !isPeerCall()) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		List<String> categories = HaSyncService.expand(StrUtil.nullToEmpty(clearPending).split(","));
		HaApplyResult result = haSyncService.exclusively(() -> {
			HaApplyResult applied = peerCall ? haSyncService.applyLocal(HaPeerService.OPERATOR) : haSyncService.applyLocal();
			if (applied.ok() && HaSyncService.isValidId(sourceId) && !categories.isEmpty()) {
				haSyncService.clearPending(sourceId, categories);
			}
			return applied;
		});
		return writeWithNulls(renderSuccess(result.toMap()));
	}

	/**
	 * 給主機判斷兩台設定是否一致：categories 是別人同步進這一台的 9 類（編號、之後有沒有改過），
	 * pending 是 sourceId 這一組還沒確認套用的類別，別組的不回。只限超管與配對的主機。
	 */
	@Mapping("syncState")
	public JsonResult syncState(String sourceId) {
		if (!RemoteService.isSuperAdmin(getAdmin()) && !isPeerCall()) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		List<Map<String, Object>> categories = new ArrayList<>();
		for (HaSyncService.CategoryState state : haSyncService.selfStates()) {
			Map<String, Object> item = new LinkedHashMap<>();
			item.put("category", state.category());
			item.put("syncId", state.syncId());
			item.put("changed", state.changed());
			categories.add(item);
		}
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("categories", categories);
		obj.put("pending", HaSyncService.isValidId(sourceId) ? haSyncService.pending(sourceId) : Map.of());
		return writeWithNulls(renderSuccess(obj));
	}

	/** 收下主機的全部登入帳號，取代這一台的。只限配對的主機，超級管理員也不行 */
	@Mapping("syncAccounts")
	public JsonResult syncAccounts(String accounts) {
		return receive(() -> haAccountSync.receiveAccounts(accounts));
	}

	/** 收下主機的郵件設定。只限配對的主機，超級管理員也不行 */
	@Mapping("syncMail")
	public JsonResult syncMail() {
		Map<String, String> mail = new LinkedHashMap<>();
		for (String key : HaEnableService.MAIL_KEYS) {
			mail.put(key, Context.current().param(key));
		}
		return receive(() -> haAccountSync.receiveMail(mail));
	}

	private JsonResult receive(Runnable action) {
		if (!isPeerCall()) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		try {
			action.run();
		} catch (RuntimeException e) {
			// 內容有密碼雜湊與郵件密碼，例外訊息可能帶到，只記類別名
			logger.warn("cannot save the data from the primary ({})", e.getClass().getSimpleName());
			return renderError(m.get("remoteStr.haApply"));
		}
		return writeWithNulls(renderSuccess(Map.of("applied", true)));
	}

	/**
	 * 設定是否一致的欄位，每次都有；沒有啟用時不算指紋。只有主機會問備機，這次的結果存回 ha.configSame。
	 * changed 是和配對的那一台同步之後改過的類別，localChanged 是別人同步進來之後這一台有沒有改過。
	 */
	private void putConfigFields(Map<String, Object> status) {
		boolean master = "master".equals(status.get("role"));
		boolean backup = "backup".equals(status.get("role"));
		String configSame = null;
		List<String> applyPending = List.of();
		List<String> changed = List.of();
		boolean localChanged = false;
		if (master) {
			String peerId = (String) status.get("peerId");
			Remote peer = haPeerService.peer();
			// 還沒換授權的舊配對不問備機：給 null 就只看本機，待套用也只有本機記的
			boolean askPeer = HaPeerService.hasPairKey(peer);
			HaSyncService.Judgement judgement = haSyncService.snapshot(askPeer ? peer : null);
			configSame = judgement.result();
			settingService.applyChanges(Map.of("ha.configSame", configSame), Set.of());
			applyPending = askPeer ? judgement.applyPending() : List.copyOf(haSyncService.pending(peerId).keySet());
			changed = haSyncService.changedSince(peerId);
			localChanged = haSyncService.localChanged();
		} else if (backup) {
			String sourceId = settingService.get("ha.peerNodeId");
			if (HaSyncService.isValidId(sourceId)) {
				applyPending = List.copyOf(haSyncService.pending(sourceId).keySet());
			}
			// 備機的基準就是別人同步進來的那組，和 localChanged() 相同，不必再算一次指紋
			changed = haSyncService.selfChanged();
			localChanged = !changed.isEmpty();
		}
		status.put("configSame", configSame);
		status.put("certPushPending", (master || backup) && "true".equals(settingService.get("ha.certPushPending")));
		status.put("applyPending", applyPending);
		status.put("changed", changed);
		status.put("localChanged", localChanged);
		status.put("firstCertPending", (master || backup) && "true".equals(settingService.get("ha.firstCertPending")));
	}

	/** 9 類自動同步的狀態，不是啟用中的主機時是 null。原因可能帶備機 nginx 的輸出，和 lastResult 一樣只給超管 */
	private Map<String, Object> autoSync(boolean superAdmin) {
		Map<String, Object> state = haAutoSyncService.state();
		if (state == null || superAdmin) {
			return state;
		}
		Map<String, Object> limited = new LinkedHashMap<>(state);
		limited.put("reason", null);
		return limited;
	}

	/**
	 * 向備機查狀態；任何失敗都是 reachable=false。前端定時查詢，失敗不寫 log，否則備機關機時會一直重複。
	 * 網卡清單只給超管：host() 本身就限超管，不能經 status 讓受限帳號讀到。
	 * 還沒換授權的舊配對不問備機：連不連得到看心跳，其他欄位都是 null（未知）。
	 */
	private Map<String, Object> peer(boolean superAdmin, Map<String, Object> heartbeat) {
		Map<String, Object> peer = new LinkedHashMap<>();
		Remote remote = haPeerService.peer();
		boolean askPeer = HaPeerService.hasPairKey(remote);
		JsonNode host = askPeer ? fetchHost(remote) : null;
		boolean reachable = askPeer ? host != null
				: heartbeat.get("heartbeat") instanceof Map<?, ?> beat && Boolean.TRUE.equals(beat.get("connected"));
		peer.put("reachable", reachable);
		if (reachable) {
			for (String field : HOST_FIELDS) {
				if (superAdmin || !"interfaces".equals(field)) {
					peer.put(field, host == null ? null : JSON.convertValue(host.get(field), Object.class));
				}
			}
		}
		return peer;
	}

	/** 對方 host() 的 obj；任何失敗都回 null */
	private static JsonNode fetchHost(Remote remote) {
		return HaSyncService.postPeer(remote, "/adminPage/remote/ha/host", Map.of());
	}

	/** 主機取消的第一步：停止同步再請備機解除，回傳沒有確認的原因。上次已經確認過就不再問，它解除後不會再接受這一台 */
	private String releaseStandby() {
		settingService.set(HaService.DISABLING, "true");
		if ("true".equals(settingService.get(HaService.PEER_RELEASED))) {
			return null;
		}
		String reason = releasePeer(haPeerService.peer());
		if (reason == null) {
			settingService.set(HaService.PEER_RELEASED, "true");
		}
		return reason;
	}

	/** 請備機解除；確認放掉回 null，否則回原因。不用 postPeer：它等不到備機的上限，也分不出兩種原因 */
	private String releasePeer(Remote remote) {
		if (remote == null) {
			return HaRequestService.UNREACHABLE;
		}
		try (HttpResponse response = HttpRequest.post(RemoteService.nodeUrl(remote, "/adminPage/remote/ha/release"))
				.form(HaPeerService.form(remote, Map.of())).setConnectionTimeout(releaseConnectTimeoutMs)
				.setReadTimeout(releaseReadTimeoutMs).setMaxRedirectCount(0).execute()) {
			if (response.getStatus() == 200) {
				JsonNode json = JSON.readTree(response.body());
				// 不是布林時 booleanValue 回 false，字串的 "true" 不算
				if (json.path("success").booleanValue() && json.path("obj").path("released").booleanValue()) {
					return null;
				}
			}
			logger.warn("the standby did not confirm the VIP release, HTTP {}", response.getStatus());
			return HaRequestService.UNCONFIRMED;
		} catch (Exception e) {
			logger.warn("cannot confirm the VIP release on the standby", e);
			return isConnectFailure(e) ? HaRequestService.UNREACHABLE : HaRequestService.UNCONFIRMED;
		}
	}

	/** 是不是連線就沒建立起來；連上之後才失敗的不算，備機可能已經收到請求 */
	static boolean isConnectFailure(Throwable e) {
		for (Throwable cause = e; cause != null; cause = cause.getCause()) {
			if (cause instanceof ConnectException || cause instanceof UnknownHostException || cause instanceof NoRouteToHostException) {
				return true;
			}
			// 連線與讀取逾時是同一個類別，JDK 只在訊息裡區分
			if (cause instanceof SocketTimeoutException && StrUtil.startWithIgnoreCase(cause.getMessage(), "connect timed out")) {
				return true;
			}
			// 沒有路由時 JDK 只丟一般的 SocketException，訊息來自系統：glibc 有 is，image 用的 musl 沒有
			if (cause instanceof SocketException && (StrUtil.startWithIgnoreCase(cause.getMessage(), "network is unreachable")
					|| StrUtil.startWithIgnoreCase(cause.getMessage(), "network unreachable"))) {
				return true;
			}
		}
		return false;
	}

	private static List<Map<String, Object>> interfaces(HaHost host) {
		List<Map<String, Object>> list = new ArrayList<>();
		if (host != null) {
			for (HaNic nic : host.interfaces()) {
				Map<String, Object> item = new LinkedHashMap<>();
				item.put("name", nic.name());
				item.put("address", nic.address());
				item.put("prefix", nic.prefix());
				list.add(item);
			}
		}
		return list;
	}

	/** snack4 預設丟掉值為 null 的鍵；前端要分得出 null 與沒有這個鍵，所以自己寫出 null */
	private static JsonResult writeWithNulls(JsonResult result) {
		Context ctx = Context.current();
		ctx.outputAsJson(ONode.serialize(result, Feature.Write_Nulls));
		ctx.setRendered(true);
		return result;
	}
}
