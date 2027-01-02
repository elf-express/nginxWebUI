package com.cym.service;

import static java.nio.charset.StandardCharsets.UTF_8;

import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.noear.solon.core.handle.Context;

import com.cym.config.AppFilter;
import com.cym.model.Remote;
import com.cym.service.HaRequestService.HaRequest;
import com.cym.sqlhelper.utils.SqlHelper;

import cn.hutool.core.util.StrUtil;
import cn.hutool.crypto.digest.DigestUtil;

/**
 * 主備的另一台在哪裡、怎麼向它證明身分（E-1004）。兩台各自輸入 IP 的配對存 ha.pairKey 與位址，不建立節點；
 * 之前用節點啟用的配對沒有 ha.pairKey，照舊用節點的位址與 creditKey。授權不可以寫進 log 或給畫面。
 */
@Component
public class HaPeerService {
	/** 主備呼叫沒有帳號，操作紀錄用這個名稱 */
	public static final String OPERATOR = "ha";

	static final String PAIR_KEY = "ha.pairKey";
	private static final String PEER_ID = "ha.peerId";
	private static final String PEER_IP = "ha.peerIp";
	private static final String PEER_PROTOCOL = "ha.peerProtocol";
	private static final String PEER_PORT = "ha.peerPort";
	static final Set<String> PAIR_KEYS = Set.of(PAIR_KEY, PEER_ID, PEER_IP, PEER_PROTOCOL, PEER_PORT);
	/** 換授權還沒完成：新的授權與做到哪一步，見 {@link Rekey}。確認兩台同版才刪，在那之前不可以送資料 */
	static final String REKEY = "ha.rekey";
	private static final String REKEY_PATH = "/adminpage/remote/ha/rekey";

	private static final String KEY_PARAM = "haKey";
	/** 授權只在這些路徑有用（{@link AppFilter#normalizedPath} 之後的小寫路徑） */
	private static final Set<String> PEER_PATHS = Set.of("/adminpage/remote/version", "/adminpage/remote/setasycpack",
			"/adminpage/remote/ha/host", "/adminpage/remote/ha/probe", "/adminpage/remote/ha/apply", "/adminpage/remote/ha/release",
			"/adminpage/remote/ha/applyconf", "/adminpage/remote/ha/syncstate", "/adminpage/remote/ha/syncaccounts",
			"/adminpage/remote/ha/syncmail");

	/** 用專用授權的對方；不是資料庫裡的節點 */
	static final class PairedPeer extends Remote {
		private final String haKey;
		/** 這一台在這組配對用的位址 */
		final String selfIp;

		private PairedPeer(String id, String protocol, String ip, int port, String haKey, String selfIp) {
			setId(id);
			setProtocol(protocol);
			setIp(ip);
			setPort(port);
			this.haKey = haKey;
			this.selfIp = selfIp;
		}
	}

	/** 新的授權已經送出過的節點：備機可能存下了，只是回應沒有送到，所以兩種授權都帶 */
	private static final class RekeyingPeer extends Remote {
		private final String haKey;

		private RekeyingPeer(Remote node, String haKey) {
			setId(node.getId());
			setProtocol(node.getProtocol());
			setIp(node.getIp());
			setPort(node.getPort());
			setCreditKey(node.getCreditKey());
			this.haKey = haKey;
		}
	}

	/** 升級前用節點啟用的配對換成專用授權的進度（E-1018）；交給備機之前就先存，沒收到回應或重新啟動後才能用同一把接著做 */
	record Rekey(Step step, String key) {
		/** NEW 還沒送出；SENT 送出了，還不知道備機收下沒有；CHECK 備機收下了，還沒用它確認兩台同版 */
		enum Step {
			NEW, SENT, CHECK
		}

		private static Rekey parse(String value) {
			for (Step step : Step.values()) {
				if (StrUtil.startWith(value, step + ":")) {
					return new Rekey(step, value.substring(step.name().length() + 1));
				}
			}
			return null;
		}

		/** 存進設定的內容 */
		String stored() {
			return step + ":" + key;
		}

		Rekey at(Step next) {
			return new Rekey(next, key);
		}

		/** 不印授權 */
		@Override
		public String toString() {
			return "Rekey[step=" + step + "]";
		}
	}

	@Inject
	SqlHelper sqlHelper;
	@Inject
	SettingService settingService;
	@Inject
	HaRequestService haRequestService;

	/** 配對的另一台；正在啟用時是要求裡的那一台，沒有配對或節點已刪除時是 null */
	public Remote peer() {
		String key = settingService.get(PAIR_KEY);
		if (StrUtil.isNotEmpty(key)) {
			return new PairedPeer(settingService.get(PEER_ID), settingService.get(PEER_PROTOCOL), settingService.get(PEER_IP),
					HaRequestService.parsePort(settingService.get(PEER_PORT)), key, settingService.get("ha.selfIp"));
		}
		String nodeId = settingService.get(PEER_ID);
		if (StrUtil.isNotEmpty(nodeId)) {
			Remote node = sqlHelper.findById(nodeId, Remote.class);
			Rekey rekey = node == null ? null : rekey();
			return rekey == null || rekey.step() == Rekey.Step.NEW ? node : new RekeyingPeer(node, rekey.key());
		}
		HaRequest request = haRequestService.enablingRequest();
		return request == null ? null : peer(request);
	}

	/** 換授權的進度，沒有在換回 null */
	Rekey rekey() {
		return Rekey.parse(settingService.get(REKEY));
	}

	/**
	 * 這一台是不是用專用授權。升級前用節點啟用、還沒換授權的不是：備機的埠這時只放行 version 與換授權用的路徑，
	 * 不可以向它問 host、syncState，也不可以送資料（E-1018）。
	 */
	public static boolean hasPairKey(Remote peer) {
		return peer instanceof PairedPeer;
	}

	/**
	 * 可不可以送設定給備機：這一台是啟用中的主機、沒有在取消，有專用授權，而且授權沒有在更換。套用後的自動同步、續期的憑證推送
	 * 與它們的重試，每次送出前都要看；不成立時不送，待推的留著。
	 */
	public boolean syncReady() {
		return "true".equals(settingService.get("ha.enabled")) && "master".equals(settingService.get("ha.role"))
				&& !"true".equals(settingService.get(HaService.DISABLING))
				&& StrUtil.isNotEmpty(settingService.get(PAIR_KEY)) && StrUtil.isEmpty(settingService.get(REKEY));
	}

	/** 第一台正在啟用的要求裡的備機 */
	static Remote peer(HaRequest request) {
		return new PairedPeer(request.peerId(), request.protocol(), request.standbyIp(), request.port(), request.key(),
				request.primaryIp());
	}

	/** 送給配對另一台的表單；沒有配對時不帶授權 */
	public Map<String, Object> form(Map<String, ?> params) {
		Remote peer = peer();
		return peer == null ? new HashMap<>(params) : form(peer, params);
	}

	/** 送給 remote 的表單：配對的另一台帶 haKey，節點帶 creditKey，正在換授權的節點兩種都帶 */
	public static Map<String, Object> form(Remote remote, Map<String, ?> params) {
		Map<String, Object> form = remote instanceof PairedPeer peer ? new HashMap<>(Map.of(KEY_PARAM, peer.haKey))
				: RemoteService.creditForm(remote);
		if (remote instanceof RekeyingPeer node) {
			form.put(KEY_PARAM, node.haKey);
		}
		form.putAll(params);
		return form;
	}

	/** 是哪一組配對：換了備機或授權就不同。只有雜湊，看不出授權 */
	static String pairMark(Remote remote) {
		return DigestUtil.sha256Hex(remote.getId() + ":" + (remote instanceof PairedPeer peer ? peer.haKey : ""));
	}

	/** 啟用時要跟著存的配對設定；節點的配對沒有，回空的 */
	static Map<String, String> pairSettings(Remote remote) {
		return remote instanceof PairedPeer peer ? pairSettings(peer.haKey, peer.getProtocol(), peer.getPort()) : Map.of();
	}

	static Map<String, String> pairSettings(String key, String protocol, int port) {
		return Map.of(PAIR_KEY, key, PEER_PROTOCOL, protocol, PEER_PORT, String.valueOf(port));
	}

	/**
	 * 是不是配對的主機送來的：路徑、連線的來源位址與授權都要符合。主備的呼叫都是主機送給備機，所以主機自己不接受。
	 * 備機確認之後、寫入設定之前也算，這時授權在收到的要求裡。
	 */
	public boolean isPeerCall(Context ctx) {
		String key = ctx.param(KEY_PARAM);
		if (StrUtil.isEmpty(key) || !PEER_PATHS.contains(AppFilter.normalizedPath(ctx.path()))) {
			return false;
		}
		String expectedKey;
		String expectedIp;
		if ("true".equals(settingService.get("ha.enabled"))) {
			if (!"backup".equals(settingService.get("ha.role"))) {
				return false;
			}
			expectedKey = settingService.get(PAIR_KEY);
			expectedIp = settingService.get(PEER_IP);
		} else {
			HaRequest confirmed = haRequestService.confirmedRequest();
			if (confirmed == null) {
				return false;
			}
			expectedKey = confirmed.key();
			expectedIp = confirmed.primaryIp();
		}
		return isSameKey(expectedKey, key) && StrUtil.isNotEmpty(expectedIp)
				&& expectedIp.equals(HaRequestService.ipv4Of(ctx.remoteIp()));
	}

	/** 是不是主機對這一台備機換授權。只看路徑與連線的來源位址，授權由 {@link HaRekeyService#accept} 驗 */
	public boolean isRekeyCall(Context ctx) {
		return REKEY_PATH.equals(AppFilter.normalizedPath(ctx.path())) && isFromPrimary(ctx.remoteIp());
	}

	/** 這一台是啟用中的備機，而且 sourceIp（連線的來源，不可以取自標頭）是它的主機 */
	boolean isFromPrimary(String sourceIp) {
		String primaryIp = settingService.get(PEER_IP);
		return "true".equals(settingService.get("ha.enabled")) && "backup".equals(settingService.get("ha.role"))
				&& StrUtil.isNotEmpty(primaryIp) && primaryIp.equals(HaRequestService.ipv4Of(sourceIp));
	}

	/** 固定時間比較；沒有授權的一律不同 */
	static boolean isSameKey(String expected, String actual) {
		return StrUtil.isNotEmpty(expected) && actual != null && MessageDigest.isEqual(expected.getBytes(UTF_8), actual.getBytes(UTF_8));
	}

	/** 忘掉配對的另一台；停用主備用 {@link HaService#clear}，它會連同其他主備設定一起清 */
	public void clear() {
		settingService.applyChanges(Map.of(), PAIR_KEYS);
	}
}
