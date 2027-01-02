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
	/** 換授權還沒完成，要等新的授權確認兩台同版才刪 */
	private static final String REKEY = "ha.rekey";
	static final Set<String> PAIR_KEYS = Set.of(PAIR_KEY, PEER_ID, PEER_IP, PEER_PROTOCOL, PEER_PORT);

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
			return sqlHelper.findById(nodeId, Remote.class);
		}
		HaRequest request = haRequestService.enablingRequest();
		return request == null ? null : peer(request);
	}

	/**
	 * 可不可以送設定給備機：這一台是啟用中的主機、有專用授權，而且授權沒有在更換。套用後的自動同步、續期的憑證推送與它們的重試，
	 * 每次送出前都要看；不成立時不送，待推的留著。
	 */
	public boolean syncReady() {
		return "true".equals(settingService.get("ha.enabled")) && "master".equals(settingService.get("ha.role"))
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

	/** 送給 remote 的表單：配對的另一台帶 haKey，節點帶 creditKey */
	public static Map<String, Object> form(Remote remote, Map<String, ?> params) {
		Map<String, Object> form = remote instanceof PairedPeer peer ? new HashMap<>(Map.of(KEY_PARAM, peer.haKey))
				: RemoteService.creditForm(remote);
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

	/** 固定時間比較；沒有授權的一律不同 */
	static boolean isSameKey(String expected, String actual) {
		return StrUtil.isNotEmpty(expected) && actual != null && MessageDigest.isEqual(expected.getBytes(UTF_8), actual.getBytes(UTF_8));
	}

	/** 忘掉配對的另一台；停用主備用 {@link HaService#clear}，它會連同其他主備設定一起清 */
	public void clear() {
		settingService.applyChanges(Map.of(), PAIR_KEYS);
	}
}
