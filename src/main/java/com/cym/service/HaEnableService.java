package com.cym.service;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.VersionConfig;
import com.cym.ext.HaCheckFail;
import com.cym.ext.HaHost;
import com.cym.ext.HaNic;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.HaSyncService.PairState;
import com.cym.utils.IpMatch;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.MissingNode;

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

	@Inject
	HaService haService;
	@Inject
	HaSyncService haSyncService;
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

	/**
	 * 啟用前的檢查，停在第一個不過的項目，全過回 null。順序照 Spec「錯誤處理」，第 1 到 4 項不必問對方，
	 * 只有第 3 項的「等於對方其他網卡的位址」要等第 5 項拿到對方的網卡才能查。
	 * 不寫主備設定與 keepalived.conf。會動到的只有：第 2 項收掉已確認的舊釋放請求、第 8 項探測用的暫時檔案，
	 * 以及第 10 項請對方套用 nginx 設定，成功時清掉兩端這一組的待套用。
	 */
	public HaCheckFail precheck(Admin admin, Remote b, String vip) {
		if (!RemoteService.isSuperAdmin(admin) || b == null) {
			return new HaCheckFail(1, "remoteStr.noPermission", null);
		}
		// 不用只讀的 releaseConfirmed：已確認的舊請求留到啟用之後，下次停用會沿用它，等不到新 VIP 的回執
		if (haService.load() != null || haService.recheckRelease()) {
			return new HaCheckFail(2, "remoteStr.haExists", null);
		}
		if (!isIpv4(vip)) {
			return new HaCheckFail(3, "remoteStr.haFormat", null);
		}
		// 沒有 host.json 就先略過，第 6 項會擋
		HaHost known = haService.readHost();
		if (known != null && known.interfaces().stream().anyMatch(nic -> vip.equals(nic.address()))) {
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
		JsonNode reply = postPeer(b, "/adminPage/remote/ha/host", Map.of(), queryReadTimeoutMs);
		if (reply == null) {
			return new HaCheckFail(5, "remoteStr.haUnreachable", peer);
		}
		JsonNode success = reply.path("success");
		if (success.isBoolean() && !success.booleanValue()) {
			// 節點的 creditKey 屬於對方的受限帳號
			return new HaCheckFail(5, "remoteStr.noPermission", peer);
		}
		JsonNode peerStatus = reply.path("obj");
		JsonNode peerEnabled = peerStatus.path("enabled");
		JsonNode peerReleasePending = peerStatus.path("releasePending");
		// 不是布林時 booleanValue 回 false，會把看不懂的回應當成沒有主備
		if (!success.booleanValue() || !peerEnabled.isBoolean() || !peerReleasePending.isBoolean()) {
			return new HaCheckFail(5, "remoteStr.haVersion", peer);
		}
		if (peerEnabled.booleanValue() || peerReleasePending.booleanValue()) {
			return new HaCheckFail(5, "remoteStr.haPeerActive", peer);
		}

		HaHost peerHost = peerHost(peerStatus.path("interfaces"));
		if (peerHost.interfaces().stream().anyMatch(nic -> vip.equals(nic.address()))) {
			return new HaCheckFail(3, "remoteStr.haSameStandby", null);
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
		if (!peerStatus.path("hostExists").booleanValue()) {
			return new HaCheckFail(6, "remoteStr.haMissing", peer);
		}
		// 是否過期由對方自己算，兩台的時鐘可能不同
		if (!peerStatus.path("hostFresh").booleanValue()) {
			return new HaCheckFail(6, "remoteStr.haStale", peer);
		}

		HaNic nic = haService.nicFor(host, vip, null);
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
		return used != null ? used : checkConfigApplied(b);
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

	/**
	 * 呼叫對方的端點，回整份 JSON。沒有得到回應（連不到、逾時、斷線）回 null，這時對方可能已經做了；
	 * 有回應但不是 200 或不是 JSON 回 MissingNode，這也不代表對方沒做（做到一半出錯的 500、內容被截斷）。
	 * 只有 JSON 裡明確的 success:false 才是對方拒絕。不用 HaSyncService.postPeer：它分不出這兩種，逾時也是固定的。
	 */
	private JsonNode postPeer(Remote remote, String path, Map<String, Object> params, int readTimeoutMs) {
		Map<String, Object> form = RemoteService.creditForm(remote);
		form.putAll(params);
		int status;
		String body;
		try (HttpResponse response = HttpRequest.post(RemoteService.nodeUrl(remote, path)).form(form)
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
	private static boolean isIpv4(String s) {
		return s != null && s.equals(s.trim()) && s.indexOf(':') < 0 && IpMatch.isSingleIp(s);
	}
}
