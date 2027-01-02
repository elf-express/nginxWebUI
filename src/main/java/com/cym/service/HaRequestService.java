package com.cym.service;

import static com.cym.utils.MessageArgs.fillArgs;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Consumer;
import java.util.function.LongSupplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.VersionConfig;
import com.cym.ext.HaHost;
import com.cym.ext.HaNic;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.core.util.StrUtil;

/**
 * 主備要求（E-1004）：第一台（要當主機的）填三個 IP 後請第二台確認，確認前兩台都沒有啟用。
 * 第二台的管理者再輸入一次，兩邊相同才啟用；之後兩台用確認時產生的授權互相呼叫，見 {@link HaPeerService}。
 * 第一台的要求存在 ha.request，第二台收到的存在 ha.incoming；過期在讀取時判斷。
 */
@Component
public class HaRequestService {
	private static final Logger logger = LoggerFactory.getLogger(HaRequestService.class);

	/** phase 的值；除了 off 與 enabled，也是存下來的要求的 state */
	static final String OFF = "off";
	static final String PENDING = "pending";
	static final String INCOMING = "incoming";
	static final String CONFIRMED = "confirmed";
	static final String ENABLING = "enabling";
	static final String ENABLED = "enabled";
	/** 第一台已經取消；只出現在第二台，留著才能回答確認的人原因 */
	static final String CANCELLED = "cancelled";

	static final String REQUEST_KEY = "ha.request";
	static final String INCOMING_KEY = "ha.incoming";
	static final String LAST_RESULT_KEY = "ha.lastResult";

	/** 取消主備時備機沒有確認放掉 VIP 的兩種原因：連不上，或連上了但沒有收到確認。前端依它顯示不同的警告 */
	public static final String UNREACHABLE = "unreachable";
	public static final String UNCONFIRMED = "unconfirmed";

	static final long UNCONFIRMED_LIMIT_MS = TimeUnit.MINUTES.toMillis(30);
	static final long CONFIRMED_LIMIT_MS = TimeUnit.MINUTES.toMillis(15);

	private static final String MSG = "remoteStr.";
	private static final String INVITE_PATH = "/adminPage/remote/ha/invite";
	private static final String WITHDRAW_PATH = "/adminPage/remote/ha/withdraw";
	private static final String ACCEPT_PATH = "/adminPage/remote/ha/accept";
	private static final int VERSION_LIMIT = 64;
	/** 第二台可以回的原因；值是 true 的訊息帶有 {0}，填第二台的位址。不在這裡的一律不顯示 */
	private static final Map<String, Boolean> REFUSALS = Map.of(MSG + "haFormat", false, MSG + "haVersion", false,
			MSG + "haChecking", false, MSG + "haFailed", false, MSG + "haUsed", false, MSG + "haSubnet", false, MSG + "haMissing", true,
			MSG + "haStale", true, MSG + "haInterface", true, MSG + "haPeerActive", true);
	private static final List<String> FIELDS = List.of("primaryIp", "standbyIp", "vip");
	private static final SecureRandom RANDOM = new SecureRandom();
	private static final ObjectMapper JSON = new ObjectMapper().disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);

	/**
	 * key 是訊息鍵，成功時是 null；arg 是訊息裡的 {0}，沒有時是 null。
	 * fields 的鍵是 primaryIp、standbyIp、vip，值是已經翻譯的訊息；不是欄位的錯誤時是空的。
	 */
	public record Result(String key, String arg, Map<String, String> fields) {
	}

	/** 第二台對 invite 的回答；reason 是訊息鍵，收下時是 null。seenIp 是第二台看到的來源位址 */
	public record InviteReply(String reason, String seenIp) {
	}

	/**
	 * 存下來的要求；since 是進入這個 state 的時間。第二台收到的沒有 standbyIp 與 vip，確認後是它自己輸入的。
	 * key 是兩台互相呼叫的授權，只在 confirmed 與 enabling 有；peerId 是第二台在第一台的編號，只在 enabling 有。
	 */
	public record HaRequest(String id, String state, long since, String primaryIp, String standbyIp, String vip, String protocol,
			int port, String key, String peerId) {
		/** 換成其他狀態時授權跟著作廢 */
		HaRequest withState(String newState, long time) {
			boolean keyed = CONFIRMED.equals(newState) || ENABLING.equals(newState);
			return new HaRequest(id, newState, time, primaryIp, standbyIp, vip, protocol, port, keyed ? key : null,
					keyed ? peerId : null);
		}

		boolean matches(String otherPrimaryIp, String otherStandbyIp, String otherVip) {
			return mismatches(otherPrimaryIp, otherStandbyIp, otherVip).isEmpty();
		}

		/** 不相同的欄位 */
		private List<String> mismatches(String otherPrimaryIp, String otherStandbyIp, String otherVip) {
			List<String> fields = new ArrayList<>();
			if (!StrUtil.equals(primaryIp, otherPrimaryIp)) {
				fields.add("primaryIp");
			}
			if (!StrUtil.equals(standbyIp, otherStandbyIp)) {
				fields.add("standbyIp");
			}
			if (!StrUtil.equals(vip, otherVip)) {
				fields.add("vip");
			}
			return fields;
		}

		/** 不印授權 */
		@Override
		public String toString() {
			return "HaRequest[id=" + id + ", state=" + state + "]";
		}
	}

	/** 上一次的結果；reason 讀取時才翻譯。standbyWritten 是備機是否已經寫入設定 */
	record LastResult(String type, String cause, Reason reason, boolean standbyWritten) {
	}

	record Reason(String key, String arg) {
	}

	@Inject
	SettingService settingService;
	@Inject
	HaService haService;
	@Inject
	HaEnableService haEnableService;
	@Inject
	VersionConfig versionConfig;
	@Inject
	MessageUtils m;

	LongSupplier clock = System::currentTimeMillis;
	/** 第二台最多等 host.json 15 秒（HaEnableService.hostWaitMs）、再等探測 10 秒（HaService.probeWaitMs） */
	int inviteReadTimeoutMs = 30_000;
	int withdrawReadTimeoutMs = 5_000;
	int acceptReadTimeoutMs = 15_000;
	/** 在背景執行緒啟用與收尾。同時只會有一個要求在啟用，所以用到時才開一條，不留著等 */
	Executor background = task -> {
		Thread thread = new Thread(task, "ha-enable");
		thread.setDaemon(true);
		thread.start();
	};
	/** 第二台確認之後在第一台開始啟用；呼叫時不持有鎖，要很快返回 */
	Consumer<HaRequest> starter = this::enableInBackground;

	/** 包住讀寫這兩筆要求與 ha.lastResult。呼叫對方與探測時不可以持有，否則兩台同時送出會互等 */
	private final Object stateLock = new Object();
	/** 第一台同時只送一個 */
	private final ReentrantLock requesting = new ReentrantLock();
	/** 第二台同時只檢查一個：invite 免登入，探測又慢 */
	private final ReentrantLock inviting = new ReentrantLock();
	/** 第二台同時只確認一次 */
	private final ReentrantLock confirming = new ReentrantLock();
	/** 這一次執行開始啟用的要求；只在持有 stateLock 時存取 */
	private String startedId;
	private final AtomicBoolean interruptedChecked = new AtomicBoolean();

	/** 目前的階段。這一台自己送出的排在收到的前面：收到的不用登入就能送來，不可以擋住自己的 */
	public String phase() {
		synchronized (stateLock) {
			if (isEnabled()) {
				return ENABLED;
			}
			HaRequest own = ownRequest();
			if (own != null) {
				return own.state();
			}
			HaRequest incoming = activeIncoming();
			return incoming == null ? OFF : incoming.state();
		}
	}

	/** 給畫面的欄位；要求的內容、本機位址與上一次的結果只給超管 */
	public Map<String, Object> status(boolean superAdmin) {
		Map<String, Object> status = new LinkedHashMap<>();
		synchronized (stateLock) {
			String phase = phase();
			status.put("phase", phase);
			status.put("request", superAdmin ? requestView(phase) : null);
			status.put("candidates", superAdmin ? candidates() : List.of());
			status.put("lastResult", superAdmin ? lastResultView() : null);
		}
		return status;
	}

	/** 第二台的畫面不顯示第一台填的備 IP 與 VIP，要由管理者再輸入一次 */
	private Map<String, Object> requestView(String phase) {
		HaRequest request = PENDING.equals(phase) ? ownRequest() : INCOMING.equals(phase) ? activeIncoming() : null;
		if (request == null) {
			return null;
		}
		Map<String, Object> view = new LinkedHashMap<>();
		if (PENDING.equals(phase)) {
			view.put("standbyIp", request.standbyIp());
		} else {
			view.put("requesterIp", request.primaryIp());
		}
		long left = Math.min(UNCONFIRMED_LIMIT_MS, request.since() + UNCONFIRMED_LIMIT_MS - clock.getAsLong());
		// 進位：還有效就不會顯示 0
		view.put("remainingSeconds", (left + 999) / 1000);
		return view;
	}

	private List<Map<String, Object>> candidates() {
		List<Map<String, Object>> list = new ArrayList<>();
		HaHost host = haService.readHost();
		if (host != null) {
			for (HaNic nic : host.interfaces()) {
				Map<String, Object> item = new LinkedHashMap<>();
				item.put("address", nic.address());
				item.put("prefix", nic.prefix());
				list.add(item);
			}
		}
		return list;
	}

	private Map<String, Object> lastResultView() {
		LastResult last = read(LAST_RESULT_KEY, LastResult.class);
		if (last == null || last.type() == null) {
			return null;
		}
		Map<String, Object> view = new LinkedHashMap<>();
		view.put("type", last.type());
		view.put("cause", last.cause());
		view.put("reason", last.reason() == null ? null : text(last.reason().key(), last.reason().arg()));
		view.put("standbyWritten", last.standbyWritten());
		return view;
	}

	/**
	 * 第一台送出要求；protocol 與 port 是管理者開這一頁用的，兩台要相同。失敗時不留下要求。
	 * 最久約 1 分鐘：本機等 host.json 15 秒、探測 10 秒，再等第二台 30 秒。
	 */
	public Result request(String primaryIp, String standbyIp, String vip, String protocol, int port) {
		if (!requesting.tryLock()) {
			return fail("haChecking", null);
		}
		try {
			Result refused = checkState();
			if (refused != null) {
				return refused;
			}
			if (!isProtocol(protocol) || !isPort(port)) {
				logger.warn("cannot tell the protocol and the port from the page address");
				return fail("haFailed", null);
			}
			refused = checkLocal(primaryIp, standbyIp, vip);
			if (refused != null) {
				return refused;
			}
			return send(new HaRequest(randomHex(16), PENDING, clock.getAsLong(), primaryIp, standbyIp, vip, protocol, port, null, null));
		} finally {
			requesting.unlock();
		}
	}

	private Result send(HaRequest request) {
		HaRequest replaced;
		synchronized (stateLock) {
			// 探測可能花了十幾秒，這時可能已經啟用或確認了別的要求
			Result refused = checkState();
			if (refused != null) {
				return refused;
			}
			replaced = ownRequest();
			write(REQUEST_KEY, request);
		}
		if (replaced != null) {
			withdrawFromPeer(replaced);
		}

		Result refused = invitePeer(request);
		synchronized (stateLock) {
			HaRequest current = ownRequest();
			if (current != null && current.id().equals(request.id())) {
				// 不是 pending 代表第二台已經收下又確認了，只是回應沒有送到
				if (refused == null || !PENDING.equals(current.state())) {
					settingService.remove(LAST_RESULT_KEY);
					return ok();
				}
				settingService.remove(REQUEST_KEY);
				return refused;
			}
		}
		// 等待時已經取消：那時第二台可能還沒存下來，所以再撤回一次
		withdrawFromPeer(request);
		return fail("haRequestCancelled", null);
	}

	/** 第一台取消要求；沒有要求也算成功，已經在啟用或啟用完成就不能取消 */
	public Result cancel() {
		HaRequest cancelled;
		synchronized (stateLock) {
			if (isEnabled()) {
				return fail("haCancelError", null);
			}
			// 只讀一次：再讀一次時可能剛好過期
			cancelled = ownRequest();
			if (cancelled == null) {
				return activeIncoming() == null ? ok() : fail("haCancelError", null);
			}
			if (!PENDING.equals(cancelled.state())) {
				return fail("haCancelError", null);
			}
			finishRequest(new LastResult(CANCELLED, null, null, false));
		}
		withdrawFromPeer(cancelled);
		return ok();
	}

	/**
	 * 第二台收到要求；不用登入，所以參數都不可信，慢的檢查放最後。收下後只留最新一筆，已經確認的不會被取代。
	 * standbyIp 與 vip 只用來檢查，不存下來。sourceIp 是連線的來源位址，不可以取自標頭。
	 */
	public InviteReply invite(String id, String version, String protocol, String port, String primaryIp, String standbyIp, String vip,
			String sourceIp) {
		String seenIp = ipv4Of(sourceIp);
		if (!isId(id) || version == null || version.isEmpty() || version.length() > VERSION_LIMIT || !isProtocol(protocol)
				|| !isPort(parsePort(port)) || !HaEnableService.isIpv4(primaryIp) || !HaEnableService.isIpv4(standbyIp)
				|| !HaEnableService.isIpv4(vip) || primaryIp.equals(standbyIp) || vip.equals(primaryIp) || vip.equals(standbyIp)) {
			return new InviteReply(MSG + "haFormat", seenIp);
		}
		if (!primaryIp.equals(seenIp)) {
			return new InviteReply(MSG + "haPrimaryIpSeen", seenIp);
		}
		if (!version.equals(versionConfig.currentVersion)) {
			return new InviteReply(MSG + "haVersion", seenIp);
		}
		if (!inviting.tryLock()) {
			return new InviteReply(MSG + "haChecking", seenIp);
		}
		try {
			String reason = checkAsStandby(standbyIp, vip);
			if (reason == null) {
				synchronized (stateLock) {
					// 探測可能花了十幾秒
					if (isTaken()) {
						reason = "haPeerActive";
					} else {
						write(INCOMING_KEY, new HaRequest(id, INCOMING, clock.getAsLong(), primaryIp, null, null, protocol, parsePort(port),
								null, null));
					}
				}
			}
			return new InviteReply(reason == null ? null : MSG + reason, seenIp);
		} finally {
			inviting.unlock();
		}
	}

	/** 第二台收到撤回；不用登入，編號與來源要和收到的要求相同才算。不回結果，猜的人分不出有沒有這個要求 */
	public void withdraw(String id, String sourceIp) {
		synchronized (stateLock) {
			HaRequest incoming = activeIncoming();
			if (incoming != null && incoming.id().equals(id) && incoming.primaryIp().equals(ipv4Of(sourceIp))) {
				write(INCOMING_KEY, incoming.withState(CANCELLED, clock.getAsLong()));
			}
		}
	}

	/**
	 * 第二台確認：三個 IP 是管理者在這一台輸入的，和第一台的相同才啟用。最久約 36 秒（沒有回應時再送一次）。
	 * 第一台沒有收下時授權作廢、要求保留，可以再試；已取消或已過期的要求說明之後就清掉。
	 */
	public Result confirm(String primaryIp, String standbyIp, String vip) {
		if (!confirming.tryLock()) {
			return fail("haChecking", null);
		}
		try {
			HaRequest incoming;
			HaRequest confirmed;
			synchronized (stateLock) {
				Result refused = checkIncoming();
				if (refused != null) {
					return refused;
				}
				incoming = readRequest(INCOMING_KEY);
				refused = checkConfirmValues(incoming, primaryIp, standbyIp, vip);
				if (refused != null) {
					return refused;
				}
				confirmed = new HaRequest(incoming.id(), CONFIRMED, clock.getAsLong(), primaryIp, standbyIp, vip, incoming.protocol(),
						incoming.port(), newPairKey(), null);
				// 要先存：第一台一收下就會開始呼叫這一台
				write(INCOMING_KEY, confirmed);
			}
			Result refused = askPrimary(confirmed);
			return refused == null ? ok() : undoConfirm(incoming, confirmed, refused);
		} finally {
			confirming.unlock();
		}
	}

	/** 有沒有可以確認的要求。只在持有 stateLock 時呼叫；回 null 之後到放開鎖之前 ha.incoming 都不會變 */
	private Result checkIncoming() {
		if (isEnabled() || haService.recheckRelease()) {
			return fail("haExists", null);
		}
		if (ownRequest() != null) {
			return fail("haChecking", null);
		}
		HaRequest incoming = readRequest(INCOMING_KEY);
		if (incoming == null) {
			return fail("haRequestExpired", null);
		}
		if (CANCELLED.equals(incoming.state()) || isExpired(incoming)) {
			settingService.remove(INCOMING_KEY);
			return fail(CANCELLED.equals(incoming.state()) ? "haRequestCancelled" : "haRequestExpired", null);
		}
		return CONFIRMED.equals(incoming.state()) ? fail("haChecking", null) : null;
	}

	/** 這一台自己就能判斷的，不必問第一台 */
	private Result checkConfirmValues(HaRequest incoming, String primaryIp, String standbyIp, String vip) {
		Map<String, String> keys = new LinkedHashMap<>();
		putIfBad(keys, "primaryIp", primaryIp);
		putIfBad(keys, "standbyIp", standbyIp);
		putIfBad(keys, "vip", vip);
		if (!keys.isEmpty()) {
			return failFields(keys);
		}
		if (!primaryIp.equals(incoming.primaryIp())) {
			return failMismatch(List.of("primaryIp"));
		}
		String local = m.get(MSG + "local");
		HaHost host = haService.readHost();
		if (host == null) {
			return fail("haMissing", local);
		}
		if (!haService.isFresh(host, System.currentTimeMillis())) {
			return fail("haStale", local);
		}
		return HaEnableService.hasAddress(host, standbyIp) ? null : failFields(Map.of("standbyIp", "haStandbyIpInvalid"));
	}

	/** 第一台沒有收下：授權作廢。已取消或已過期的連要求一起清掉，其他的還原成確認前的樣子 */
	private Result undoConfirm(HaRequest incoming, HaRequest confirmed, Result refused) {
		synchronized (stateLock) {
			if (isEnabled()) {
				// 第一台其實收下了，只是回應都沒有送到，而且已經寫好這一台
				return ok();
			}
			HaRequest current = readRequest(INCOMING_KEY);
			if (current == null || !current.id().equals(confirmed.id())) {
				return refused;
			}
			if (CANCELLED.equals(current.state())) {
				settingService.remove(INCOMING_KEY);
				return fail("haRequestCancelled", null);
			}
			if ((MSG + "haRequestCancelled").equals(refused.key()) || (MSG + "haRequestExpired").equals(refused.key())) {
				settingService.remove(INCOMING_KEY);
			} else {
				write(INCOMING_KEY, incoming);
			}
			return refused;
		}
	}

	/** 請第一台比對並啟用，收下了回 null。文字都用這一台的語言；不認得的原因不顯示 */
	private Result askPrimary(HaRequest confirmed) {
		Map<String, Object> form = new HashMap<>();
		form.put("id", confirmed.id());
		form.put("primaryIp", confirmed.primaryIp());
		form.put("standbyIp", confirmed.standbyIp());
		form.put("vip", confirmed.vip());
		form.put("key", confirmed.key());
		String peer = confirmed.primaryIp() + ":" + confirmed.port();
		String base = confirmed.protocol() + "://" + peer;
		JsonNode reply = haEnableService.post(base, ACCEPT_PATH, form, acceptReadTimeoutMs);
		if (reply == null) {
			// 可能只是回應沒有送到；同一把授權重送，第一台會當成同一次
			reply = haEnableService.post(base, ACCEPT_PATH, form, acceptReadTimeoutMs);
		}
		if (reply == null) {
			return fail("haUnreachable", peer);
		}
		JsonNode success = reply.path("success");
		if (!success.isBoolean()) {
			return fail("haVersion", null);
		}
		if (success.booleanValue()) {
			return null;
		}

		String reason = StrUtil.removePrefix(StrUtil.nullToEmpty(reply.path("obj").path("reason").textValue()), MSG);
		switch (reason) {
			case "haRequestCancelled", "haRequestExpired", "haChecking" -> {
				return fail(reason, null);
			}
			case "haPeerActive" -> {
				return fail(reason, peer);
			}
			case "haMismatchSummary" -> {
				Set<String> named = new HashSet<>();
				reply.path("obj").path("fields").forEach(field -> named.add(field.textValue()));
				List<String> fields = FIELDS.stream().filter(named::contains).toList();
				if (!fields.isEmpty()) {
					return failMismatch(fields);
				}
			}
			case "haStandbyIpSeen" -> {
				String seenIp = reply.path("obj").path("seenIp").textValue();
				if (HaEnableService.isIpv4(seenIp)) {
					return failField("standbyIp", reason, seenIp);
				}
			}
			default -> {
			}
		}
		logger.warn("the primary refused the confirmation for an unknown reason");
		return fail("haFailed", null);
	}

	/**
	 * 第一台收到確認；不用登入，所以參數都不可信。編號、來源與三個 IP 都相符才開始啟用，和 {@link #cancel} 只會有一個成功。
	 * 同一把授權重送回成功，不會再啟動一次。sourceIp 是連線的來源位址，不可以取自標頭。
	 */
	public Result accept(String id, String primaryIp, String standbyIp, String vip, String key, String sourceIp) {
		if (!isId(id) || !isPairKey(key) || !HaEnableService.isIpv4(primaryIp)
				|| !HaEnableService.isIpv4(standbyIp) || !HaEnableService.isIpv4(vip)) {
			return fail("haFormat", null);
		}
		String seenIp = ipv4Of(sourceIp);
		HaRequest enabling;
		synchronized (stateLock) {
			if (isEnabled()) {
				// 啟用完才到的重送
				boolean same = HaPeerService.isSameKey(settingService.get(HaPeerService.PAIR_KEY), key)
						&& StrUtil.equals(settingService.get("ha.peerIp"), seenIp);
				return same ? ok() : fail("haPeerActive", null);
			}
			HaRequest request = ownRequest();
			if (request == null || !request.id().equals(id)) {
				LastResult last = request == null ? read(LAST_RESULT_KEY, LastResult.class) : null;
				return fail(last != null && "expired".equals(last.type()) ? "haRequestExpired" : "haRequestCancelled", null);
			}
			// 先看來源再比對：不是第二台的問不出哪個值是對的
			if (!request.standbyIp().equals(seenIp)) {
				return failField("standbyIp", "haStandbyIpSeen", seenIp);
			}
			List<String> mismatches = request.mismatches(primaryIp, standbyIp, vip);
			if (ENABLING.equals(request.state())) {
				return HaPeerService.isSameKey(request.key(), key) && mismatches.isEmpty() ? ok() : fail("haChecking", null);
			}
			if (!mismatches.isEmpty()) {
				return failMismatch(mismatches);
			}
			enabling = new HaRequest(id, ENABLING, clock.getAsLong(), primaryIp, standbyIp, vip, request.protocol(), request.port(), key,
					UUID.randomUUID().toString());
			startedId = id;
			write(REQUEST_KEY, enabling);
		}
		try {
			starter.accept(enabling);
		} catch (RuntimeException | Error e) {
			// 訊息可能帶到授權，只記類別
			logger.error("cannot start enabling failover ({})", e.getClass().getSimpleName());
			failStarting(enabling);
		}
		return ok();
	}

	/** 啟用沒有開始，兩台都還沒寫入設定。第二台在等這個回覆，所以撤回也放到背景；送不出去時它的授權會自己過期 */
	private void failStarting(HaRequest request) {
		finishEnabling(request, failed("enable", MSG + "haFailed", null, false));
		try {
			background.execute(() -> withdrawFromPeer(request));
		} catch (RuntimeException | Error e) {
			logger.warn("cannot withdraw the request from the standby ({})", e.getClass().getSimpleName());
		}
	}

	private void enableInBackground(HaRequest request) {
		background.execute(() -> {
			HaEnableService.Failure failure;
			try {
				failure = haEnableService.enablePair(request);
			} catch (RuntimeException | Error e) {
				// 不知道停在哪一步，當成備機可能已經寫入
				logger.error("cannot enable failover ({})", e.getClass().getSimpleName());
				failure = new HaEnableService.Failure(MSG + "haFailed", null, true);
			}
			if (failure != null) {
				undoEnabling(request, failed("enable", failure.key(), failure.arg(), failure.standbyWritten()));
			}
		});
	}

	/**
	 * 請備機解除、撤回要求，最後才記下結果：階段變成未啟用時備機已經處理過了。前一步失敗仍做下一步；沒有送到時備機的授權會自己過期。
	 */
	private void undoEnabling(HaRequest request, LastResult result) {
		try {
			haEnableService.releaseStandby(HaPeerService.peer(request));
		} catch (RuntimeException | Error e) {
			logger.warn("cannot release the standby ({})", e.getClass().getSimpleName());
		}
		try {
			withdrawFromPeer(request);
		} catch (RuntimeException | Error e) {
			logger.warn("cannot withdraw the request from the standby ({})", e.getClass().getSimpleName());
		}
		try {
			finishEnabling(request, result);
		} catch (RuntimeException | Error e) {
			// 資料庫寫不進去；下次啟動時再收尾
			logger.error("cannot save the result of enabling failover ({})", e.getClass().getSimpleName());
		}
	}

	/** 記下結果、清掉要求，授權跟著作廢；已經不是這個要求時不動 */
	private void finishEnabling(HaRequest request, LastResult result) {
		synchronized (stateLock) {
			HaRequest current = ownRequest();
			if (current != null && current.id().equals(request.id())) {
				finishRequest(result);
			}
		}
	}

	/**
	 * 啟動之後由排程呼叫，只有第一次會檢查：上次執行到一半的啟用沒有人接手，照失敗處理。
	 * 分不出停在哪一步，所以結果寫成備機可能已經寫入。
	 */
	public void endInterrupted() {
		if (!interruptedChecked.compareAndSet(false, true)) {
			return;
		}
		try {
			HaRequest request;
			synchronized (stateLock) {
				request = enablingRequest();
				if (request == null || request.id().equals(startedId)) {
					return;
				}
			}
			logger.warn("failover was being enabled when the last run ended");
			background.execute(() -> undoEnabling(request, failed("restart", MSG + "haFailed", null, true)));
		} catch (RuntimeException | Error e) {
			// 下一輪再試
			interruptedChecked.set(false);
			throw e;
		}
	}

	/**
	 * 主機取消主備後要記下的結果，交給 {@link HaService#clear(Map)} 和解除一起寫入。
	 * cause 是備機沒有確認的原因（{@link #UNREACHABLE} 或 {@link #UNCONFIRMED}），兩台都解除時是 null。
	 */
	public Map<String, String> disabledResult(String cause) {
		LastResult result;
		if (cause == null) {
			result = new LastResult("disabled", null, null, false);
		} else {
			Reason reason = UNREACHABLE.equals(cause) ? new Reason(MSG + "haPrimaryOnly", settingService.get("ha.peerIp"))
					: new Reason(MSG + "haPartial", null);
			// 備機可能還留著主備設定
			result = new LastResult("disabledLocal", cause, reason, true);
		}
		return Map.of(LAST_RESULT_KEY, toJson(result));
	}

	private static LastResult failed(String cause, String key, String arg, boolean standbyWritten) {
		return new LastResult("failed", cause, new Reason(key, arg), standbyWritten);
	}

	/** 第二台已經確認、還沒寫入設定的要求；沒有、已過期或已經啟用時是 null */
	public HaRequest confirmedRequest() {
		synchronized (stateLock) {
			HaRequest incoming = isEnabled() ? null : activeIncoming();
			return incoming != null && CONFIRMED.equals(incoming.state()) ? incoming : null;
		}
	}

	/** 第一台正在啟用的要求，沒有時是 null */
	HaRequest enablingRequest() {
		synchronized (stateLock) {
			HaRequest own = ownRequest();
			return own != null && ENABLING.equals(own.state()) ? own : null;
		}
	}

	/** 已經在主備中、正在啟用或已經確認別台的要求時不能再送出 */
	private Result checkState() {
		synchronized (stateLock) {
			if (isEnabled() || haService.recheckRelease()) {
				return fail("haExists", null);
			}
			HaRequest own = ownRequest();
			HaRequest incoming = activeIncoming();
			boolean busy = own != null && !PENDING.equals(own.state()) || incoming != null && CONFIRMED.equals(incoming.state());
			return busy ? fail("haChecking", null) : null;
		}
	}

	private Result checkLocal(String primaryIp, String standbyIp, String vip) {
		Map<String, String> keys = new LinkedHashMap<>();
		putIfBad(keys, "primaryIp", primaryIp);
		putIfBad(keys, "standbyIp", standbyIp);
		putIfBad(keys, "vip", vip);
		if (keys.isEmpty()) {
			if (standbyIp.equals(primaryIp)) {
				keys.put("standbyIp", "haStandbyIpLocal");
			}
			if (vip.equals(primaryIp)) {
				keys.put("vip", "haSamePrimary");
			} else if (vip.equals(standbyIp)) {
				keys.put("vip", "haSameStandby");
			}
		}
		if (!keys.isEmpty()) {
			return failFields(keys);
		}

		String local = m.get(MSG + "local");
		HaHost host = haService.readHost();
		if (host == null) {
			return fail("haMissing", local);
		}
		if (!haService.isFresh(host, System.currentTimeMillis())) {
			return fail("haStale", local);
		}
		if (!HaEnableService.hasAddress(host, primaryIp)) {
			return failFields(Map.of("primaryIp", "haPrimaryIpInvalid"));
		}
		if (HaEnableService.hasAddress(host, standbyIp)) {
			return failFields(Map.of("standbyIp", "haStandbyIpLocal"));
		}
		if (haEnableService.isStillOnThisNode(vip)) {
			return failFields(Map.of("vip", "haSamePrimary"));
		}
		HaNic nic = haService.nicFor(host, vip, primaryIp);
		if (nic == null) {
			return fail("haInterface", local);
		}
		String used = checkUnused(vip, nic);
		return used == null ? null : fail(used, null);
	}

	private static void putIfBad(Map<String, String> keys, String field, String ip) {
		if (!HaEnableService.isIpv4(ip)) {
			keys.put(field, "haFormat");
		}
	}

	/** 這一台能不能當備機，可以時回 null */
	private String checkAsStandby(String standbyIp, String vip) {
		if (isTaken()) {
			return "haPeerActive";
		}
		HaHost host = haService.readHost();
		if (host == null) {
			return "haMissing";
		}
		if (!haService.isFresh(host, System.currentTimeMillis())) {
			return "haStale";
		}
		if (haEnableService.isStillOnThisNode(vip)) {
			return "haSameStandby";
		}
		if (haService.nicFor(host, vip, null) == null) {
			return "haInterface";
		}
		// 有同網段的網卡，但管理者填的備 IP 不在上面
		HaNic nic = haService.nicFor(host, vip, standbyIp);
		return nic == null ? "haSubnet" : checkUnused(vip, nic);
	}

	/** 沒有明確的答案不可以當成沒有人用 */
	private String checkUnused(String vip, HaNic nic) {
		Boolean inUse = haService.probe(vip, nic.name());
		if (inUse == null) {
			logger.warn("no clear answer to the VIP probe on this node");
			return "haFailed";
		}
		return inUse ? "haUsed" : null;
	}

	/** 第二台已經在主備中、還有沒確認的釋放、自己也送出了要求，或已經確認了別的要求 */
	private boolean isTaken() {
		synchronized (stateLock) {
			if (isEnabled() || haService.recheckRelease() || ownRequest() != null) {
				return true;
			}
			HaRequest incoming = activeIncoming();
			return incoming != null && CONFIRMED.equals(incoming.state());
		}
	}

	/** 請第二台收下要求，收下了回 null。原因只認得 {@link #REFUSALS} 裡的，對方給的其他文字都不顯示 */
	private Result invitePeer(HaRequest request) {
		Map<String, Object> form = new HashMap<>();
		form.put("id", request.id());
		form.put("version", versionConfig.currentVersion);
		form.put("protocol", request.protocol());
		form.put("port", String.valueOf(request.port()));
		form.put("primaryIp", request.primaryIp());
		form.put("standbyIp", request.standbyIp());
		form.put("vip", request.vip());
		String peer = request.standbyIp() + ":" + request.port();
		JsonNode reply = haEnableService.post(baseUrl(request), INVITE_PATH, form, inviteReadTimeoutMs);
		if (reply == null) {
			// 可能只是回應沒有送到，第二台已經存下來了
			withdrawFromPeer(request);
			return failField("standbyIp", "haUnreachable", peer);
		}
		JsonNode success = reply.path("success");
		if (!success.isBoolean()) {
			// 舊版沒有這個端點，會轉址到登入頁
			withdrawFromPeer(request);
			return fail("haVersion", null);
		}
		if (success.booleanValue()) {
			return null;
		}

		String reason = StrUtil.nullToEmpty(reply.path("obj").path("reason").textValue());
		if ((MSG + "haChecking").equals(reason)) {
			// JDK 在連線中斷時會自動重送一次：第一次的可能還在檢查，之後才存下來
			withdrawFromPeer(request);
		}
		if ((MSG + "haSameStandby").equals(reason)) {
			return failField("vip", "haSameStandby", null);
		}
		String seenIp = reply.path("obj").path("seenIp").textValue();
		if ((MSG + "haPrimaryIpSeen").equals(reason) && HaEnableService.isIpv4(seenIp)) {
			return failField("primaryIp", "haPrimaryIpSeen", seenIp);
		}
		Boolean namesPeer = REFUSALS.get(reason);
		if (namesPeer == null) {
			logger.warn("the standby refused the failover request for an unknown reason");
			return fail("haFailed", null);
		}
		return new Result(reason, namesPeer ? peer : null, Map.of());
	}

	/** 盡力而為：第二台沒收到時它的要求會自己過期，這段時間內確認也會被這一台拒絕 */
	private void withdrawFromPeer(HaRequest request) {
		haEnableService.post(baseUrl(request), WITHDRAW_PATH, Map.of("id", request.id()), withdrawReadTimeoutMs);
	}

	private static String baseUrl(HaRequest request) {
		return request.protocol() + "://" + request.standbyIp() + ":" + request.port();
	}

	/** 這一台送出的要求；沒有確認就過期的在這裡清掉並記下結果。只在持有 stateLock 時呼叫 */
	private HaRequest ownRequest() {
		HaRequest request = readRequest(REQUEST_KEY);
		if (request != null && isExpired(request)) {
			finishRequest(new LastResult("expired", null, null, false));
			return null;
		}
		return request;
	}

	/** 這一台收到而且還有效的要求；已取消與已過期的留著說明原因，帶有授權的過期就清掉。只在持有 stateLock 時呼叫 */
	private HaRequest activeIncoming() {
		HaRequest incoming = readRequest(INCOMING_KEY);
		if (incoming == null || CANCELLED.equals(incoming.state())) {
			return null;
		}
		if (isExpired(incoming)) {
			if (CONFIRMED.equals(incoming.state())) {
				settingService.remove(INCOMING_KEY);
			}
			return null;
		}
		return incoming;
	}

	private void finishRequest(LastResult result) {
		settingService.applyChanges(Map.of(LAST_RESULT_KEY, toJson(result)), Set.of(REQUEST_KEY));
	}

	/** 啟用中的沒有期限。時鐘被往回調很多時也當成過期，否則要求會一直留著 */
	private boolean isExpired(HaRequest request) {
		long limit = switch (request.state()) {
			case PENDING, INCOMING -> UNCONFIRMED_LIMIT_MS;
			case CONFIRMED -> CONFIRMED_LIMIT_MS;
			default -> Long.MAX_VALUE;
		};
		return Math.abs(clock.getAsLong() - request.since()) >= limit;
	}

	private boolean isEnabled() {
		return "true".equals(settingService.get("ha.enabled"));
	}

	private HaRequest readRequest(String key) {
		HaRequest request = read(key, HaRequest.class);
		return request == null || request.id() == null || request.state() == null || request.primaryIp() == null ? null : request;
	}

	/** 沒有或讀不懂都回 null */
	private <T> T read(String key, Class<T> type) {
		String json = settingService.get(key);
		if (StrUtil.isBlank(json)) {
			return null;
		}
		try {
			return JSON.readValue(json, type);
		} catch (JsonProcessingException e) {
			// 例外的訊息帶有內容的片段，不寫進 log
			logger.warn("cannot read the setting {}", key);
			return null;
		}
	}

	private void write(String key, HaRequest value) {
		try {
			settingService.set(key, toJson(value));
		} catch (RuntimeException e) {
			// 資料庫的例外訊息可能帶到授權，不帶原因：它會被 AppFilter 整個記進 log
			logger.error("cannot write the setting {} ({})", key, e.getClass().getSimpleName());
			throw new IllegalStateException("cannot write the setting " + key);
		}
	}

	private static String toJson(Object value) {
		try {
			return JSON.writeValueAsString(value);
		} catch (JsonProcessingException e) {
			throw new IllegalStateException("cannot write " + value.getClass().getSimpleName());
		}
	}

	private static Result ok() {
		return new Result(null, null, Map.of());
	}

	private static Result fail(String key, String arg) {
		return new Result(MSG + key, arg, Map.of());
	}

	private Result failField(String field, String key, String arg) {
		return new Result(MSG + key, arg, Map.of(field, text(MSG + key, arg)));
	}

	/** keys 是欄位與訊息鍵；整體的訊息用第一欄的 */
	private Result failFields(Map<String, String> keys) {
		Map<String, String> fields = new LinkedHashMap<>();
		keys.forEach((field, key) -> fields.put(field, text(MSG + key, null)));
		return new Result(MSG + keys.values().iterator().next(), null, fields);
	}

	/** 只指出哪幾欄不同，不說第一台填的是什麼 */
	private Result failMismatch(List<String> names) {
		Map<String, String> fields = new LinkedHashMap<>();
		names.forEach(name -> fields.put(name, text(MSG + "haMismatchField", null)));
		return new Result(MSG + "haMismatchSummary", null, fields);
	}

	private String text(String key, String arg) {
		return key == null ? null : fillArgs(m.get(key), arg);
	}

	private static String randomHex(int length) {
		byte[] bytes = new byte[length];
		RANDOM.nextBytes(bytes);
		return HexFormat.of().formatHex(bytes);
	}

	/** 兩台互相呼叫的授權 */
	static String newPairKey() {
		return randomHex(32);
	}

	static boolean isPairKey(String key) {
		return key != null && key.matches("[0-9a-f]{64}");
	}

	private static boolean isId(String id) {
		return id != null && id.matches("[0-9a-f]{32}");
	}

	static boolean isProtocol(String protocol) {
		return "http".equals(protocol) || "https".equals(protocol);
	}

	static boolean isPort(int port) {
		return port >= 1 && port <= 65535;
	}

	/** 看不懂的回 0 */
	static int parsePort(String port) {
		return port != null && port.matches("[0-9]{1,5}") ? Integer.parseInt(port) : 0;
	}

	/** 同時聽 IPv4 與 IPv6 時，來源可能寫成 ::ffff:192.0.2.1 */
	public static String ipv4Of(String ip) {
		return StrUtil.startWithIgnoreCase(ip, "::ffff:") && ip.indexOf('.') > 0 ? ip.substring("::ffff:".length()) : ip;
	}
}
