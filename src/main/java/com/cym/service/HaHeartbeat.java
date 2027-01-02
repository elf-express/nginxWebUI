package com.cym.service;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;
import java.util.function.LongSupplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.ext.HaConfig;
import com.cym.model.Remote;
import com.cym.utils.NginxUtils;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.http.HttpRequest;
import cn.hutool.http.HttpResponse;

/**
 * 主機量到備機的來回時間，以及兩台各自的狀態（E-1018）。只供畫面顯示，不參與切換判斷；
 * 和寫給 keepalived 的 heartbeat.json（{@link HaService#writeHeartbeat}）無關。
 */
@Component
public class HaHeartbeat {
	private static final ObjectMapper JSON = new ObjectMapper();
	/** 連線與讀取各自的上限 */
	private static final int TIMEOUT_MS = 2_000;
	/** 連續幾次失敗才算中斷 */
	private static final int FAILURES_TO_DISCONNECT = 2;

	/** 一台的狀態；nginx、keepalived、vipHere 是 null 代表未知，不可以當成停止或沒有持有 */
	private record Node(Boolean nginx, Boolean keepalived, Boolean vipHere, long updatedAt) {
	}

	/**
	 * 一組配對到目前為止的結果。peer 是最後一次量到的備機，從來沒量到過是 null；sinceNanos 是最後一次成功的時間，
	 * 從來沒成功過時是第一次失敗的時間。
	 */
	private record Result(String pair, Node local, Node peer, double ms, int failures, long sinceNanos) {
		boolean disconnected() {
			return failures >= FAILURES_TO_DISCONNECT;
		}
	}

	@Inject
	HaService haService;
	@Inject
	HaPeerService haPeerService;

	BooleanSupplier nginxRunning = NginxUtils::isRun;
	/** 顯示用的時間 */
	LongSupplier clock = System::currentTimeMillis;
	/** 算經過多久用的，系統校時不影響 */
	LongSupplier nanos = System::nanoTime;

	private final AtomicBoolean running = new AtomicBoolean();
	private volatile Result result;

	/** 量一次，每 5 秒呼叫一次；上一輪還沒做完就略過。會讀資料庫，不可以放進 ScheduleTask.haHeartbeat */
	public void run() {
		if (!running.compareAndSet(false, true)) {
			return;
		}
		try {
			HaConfig config = haService.load();
			result = isPrimary(config) ? measure(config, result) : null;
		} finally {
			running.set(false);
		}
	}

	private Result measure(HaConfig config, Result last) {
		String pair = pairOf(config);
		if (last != null && !last.pair().equals(pair)) {
			last = null;
		}
		Node local = localNode();
		Remote remote = haPeerService.peer();
		long started = nanos.getAsLong();
		JsonNode version = call(remote, "/adminPage/remote/version");
		long ended = nanos.getAsLong();
		if (version != null && version.path("version").isTextual()) {
			double ms = Math.round((ended - started) / 100_000.0) / 10.0;
			long updatedAt = clock.getAsLong();
			// host 問不到不算中斷：心跳只看 version。還沒換授權的舊配對不問，備機這時只放行 version
			JsonNode host = HaPeerService.hasPairKey(remote) ? call(remote, "/adminPage/remote/ha/host") : null;
			Node peer = peerNode(version, host, updatedAt);
			return new Result(pair, local, peer, ms, 0, ended);
		}
		if (last == null) {
			return new Result(pair, local, null, 0, 1, ended);
		}
		// 第一次失敗時兩台都保留上一次的：只更新自己的話，VIP 剛搬動時會誤報兩台都持有
		boolean keep = last.failures() == 0;
		return new Result(pair, keep ? last.local() : local, last.peer(), last.ms(), last.failures() + 1, last.sinceNanos());
	}

	/** status 的三個欄位：vipAt、heartbeat、nodes；每次都有，沒有啟用或不是主機時是 unknown、null、空的 */
	public Map<String, Object> status() {
		HaConfig config = haService.load();
		Map<String, Object> status = new LinkedHashMap<>();
		if (!isPrimary(config)) {
			status.put("vipAt", "unknown");
			status.put("heartbeat", null);
			status.put("nodes", List.of());
			return status;
		}
		Result current = result;
		if (current == null || !current.pair().equals(pairOf(config))) {
			// 剛啟用或剛啟動，第一輪還沒量完
			current = new Result(pairOf(config), localNode(), null, 0, 0, 0);
		}
		boolean disconnected = current.disconnected();
		Node peer = disconnected ? null : current.peer();
		status.put("vipAt", vipAt(current.local().vipHere(), peer == null ? null : peer.vipHere()));
		status.put("heartbeat", heartbeat(current));
		Map<String, Object> local = describe(config.selfIp(), true, current.local());
		if (disconnected) {
			status.put("nodes", List.of(local, unreachable(config.peerIp(), current.peer())));
		} else {
			status.put("nodes", peer == null ? List.of(local) : List.of(local, describe(config.peerIp(), false, peer)));
		}
		return status;
	}

	private Map<String, Object> heartbeat(Result current) {
		boolean disconnected = current.disconnected();
		if (!disconnected && current.peer() == null) {
			return null;
		}
		Map<String, Object> heartbeat = new LinkedHashMap<>();
		heartbeat.put("connected", !disconnected);
		heartbeat.put("ms", disconnected ? null : current.ms());
		heartbeat.put("downSeconds", disconnected ? TimeUnit.NANOSECONDS.toSeconds(nanos.getAsLong() - current.sinceNanos()) : 0L);
		return heartbeat;
	}

	/** 剛好一台說自己持有才寫得出在哪裡，另一台可以是未知或連不到；兩台都說持有、或都沒有時是 unknown */
	private static String vipAt(Boolean local, Boolean peer) {
		boolean primary = Boolean.TRUE.equals(local);
		if (primary == Boolean.TRUE.equals(peer)) {
			return "unknown";
		}
		return primary ? "primary" : "standby";
	}

	private static Map<String, Object> describe(String ip, boolean local, Node node) {
		Map<String, Object> map = new LinkedHashMap<>();
		map.put("ip", ip);
		map.put("local", local);
		map.put("reachable", true);
		map.put("nginx", node.nginx());
		map.put("keepalived", node.keepalived());
		map.put("vipHere", node.vipHere());
		map.put("updatedAt", utc(node.updatedAt()));
		return map;
	}

	/** 連不到時不可以帶舊的服務狀態 */
	private static Map<String, Object> unreachable(String ip, Node last) {
		Map<String, Object> map = new LinkedHashMap<>();
		map.put("ip", ip);
		map.put("reachable", false);
		map.put("updatedAt", last == null ? null : utc(last.updatedAt()));
		return map;
	}

	private static String utc(long time) {
		return Instant.ofEpochMilli(time).truncatedTo(ChronoUnit.SECONDS).toString();
	}

	private Node localNode() {
		long now = clock.getAsLong();
		boolean fresh = haService.isFresh(haService.readHost(), now);
		return new Node(nginxRunning.getAsBoolean(), fresh, vipHere(fresh, true, haService.readState()), now);
	}

	/** updatedAt 是 version 成功的時間；host 問不到時它的兩項是未知，不沿用上一輪的 */
	private static Node peerNode(JsonNode version, JsonNode reply, long updatedAt) {
		JsonNode nginx = version.path("nginx");
		Boolean nginxRunning = nginx.isInt() ? Boolean.valueOf(nginx.intValue() == 1) : null;
		JsonNode host = reply == null ? JSON.missingNode() : reply.path("obj");
		if (reply == null || !reply.path("success").booleanValue() || !host.path("hostFresh").isBoolean()) {
			return new Node(nginxRunning, null, null, updatedAt);
		}
		boolean fresh = host.path("hostFresh").booleanValue();
		return new Node(nginxRunning, fresh, vipHere(fresh, host.path("enabled").booleanValue(), host.path("state").textValue()),
				updatedAt);
	}

	/**
	 * host.json 過期或讀不到時 state.json 停在最後一次的狀態，不能當真，所以是未知。
	 * 外層 status 與 host 的 vipHere 在這時是 false，不可以拿來用。
	 */
	private static Boolean vipHere(boolean hostFresh, boolean enabled, String state) {
		if (!hostFresh || !enabled || state == null) {
			return null;
		}
		return switch (state) {
		case "MASTER" -> Boolean.TRUE;
		case "BACKUP", "FAULT" -> Boolean.FALSE;
		default -> null;
		};
	}

	private static boolean isPrimary(HaConfig config) {
		return config != null && "master".equals(config.role());
	}

	/** 取消後重新配對，位址可能一樣；編號與 routerId 每次都重新產生 */
	private static String pairOf(HaConfig config) {
		return config.peerId() + "|" + config.selfIp() + "|" + config.peerIp() + "|" + config.vip() + "|" + config.routerId();
	}

	/** 問備機；任何失敗都回 null，不寫 log，否則備機關機時每一輪都會重複 */
	JsonNode call(Remote peer, String path) {
		if (peer == null) {
			return null;
		}
		try (HttpResponse response = HttpRequest.post(RemoteService.nodeUrl(peer, path)).form(HaPeerService.form(peer, Map.of()))
				.timeout(TIMEOUT_MS).setMaxRedirectCount(0).execute()) {
			return response.getStatus() == 200 ? JSON.readTree(response.body()) : null;
		} catch (Exception e) {
			return null;
		}
	}
}
