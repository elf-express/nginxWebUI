package com.cym.service;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.FileAttribute;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.HaPortGuard;
import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.ext.HaConfig;
import com.cym.ext.HaHost;
import com.cym.ext.HaNic;
import com.cym.utils.IpMatch;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.core.util.StrUtil;
import cn.hutool.crypto.digest.DigestUtil;

/** 主備：經 home/ha/ 的檔案和 keepalived 容器交換資料，檔案格式見 docker/keepalived/nwu-keepalived.sh（E-957） */
@Component
public class HaService {
	private static final Logger logger = LoggerFactory.getLogger(HaService.class);

	/** keepalived 容器每 10 秒寫一次 host.json，超過這個差距當成服務沒在執行 */
	static final long HOST_MAX_AGE_MS = 30_000;

	/** crowdsec 容器依它延後更新規則的分鐘數；放在與 crowdsec 共用的資料夾 */
	static final String HUB_SLOT_FILE = "hub-slot";

	private static final Set<String> STATES = Set.of("MASTER", "BACKUP", "FAULT");
	/** 不用 hutool：它對不合格的 JSON 很寬鬆 */
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);

	private static final String KEEPALIVED_SCRIPT = "/usr/local/bin/nwu-keepalived.sh";
	/** 值沒有引號直接寫進設定檔，只收不會改變語法的字元；15 是 Linux 網卡名的上限 */
	private static final String IFACE_REGEX = "[A-Za-z0-9_.-]{1,15}";
	/** keepalived 只用 auth_pass 的前 8 個字元 */
	private static final String AUTH_PASS_REGEX = "[A-Za-z0-9]{8}";

	private static final String ENABLED = "ha.enabled";
	private static final String ROLE = "ha.role";
	private static final String VIP = "ha.vip";
	private static final String PEER_ID = "ha.peerId";
	private static final String PEER_IP = "ha.peerIp";
	/** 備機記主機的識別；不由 save 寫，但屬於這一組配對，停用時一起清掉 */
	private static final String PEER_NODE_ID = "ha.peerNodeId";
	private static final String SELF_IP = "ha.selfIp";
	private static final String INTERFACE = "ha.interface";
	private static final String ROUTER_ID = "ha.routerId";
	private static final String AUTH_PASS = "ha.authPass";
	/** 這幾個不由 save 寫，說的是和這一組備機的一致狀態與待推的憑證；換一組配對時不可沿用 */
	private static final String CONFIG_SAME = "ha.configSame";
	private static final String CONFIG_CHECK_TIME = "ha.configCheckTime";
	private static final String FIRST_CERT_PENDING = "ha.firstCertPending";
	private static final String CERT_PUSH_PENDING = "ha.certPushPending";
	private static final String CERT_PUSH_IDS = "ha.certPushIds";
	/** 主機正在取消主備：從按下去到解除完成都是 true，這段時間不可以再同步或換授權 */
	public static final String DISABLING = "ha.disabling";
	/** 取消途中備機已經確認放掉。它這時已經不認得主機，主機自己沒放掉而再按一次時不可以再問它 */
	public static final String PEER_RELEASED = "ha.peerReleased";
	/** 還沒確認的釋放請求的 id；解除之後仍要能確認，所以 clear 不清它 */
	private static final String RELEASE_PENDING = "ha.releasePending";

	private static final long RELEASE_POLL_MS = 200;
	private static final long PROBE_POLL_MS = 200;
	/** 比等答案的上限長得多，不會刪到還有人在等的 */
	private static final long LATE_ANSWER_MS = 60_000;

	@Inject
	HomeConfig homeConfig;
	@Inject
	SettingService settingService;
	@Inject
	VersionConfig versionConfig;
	@Inject
	HaPortGuard haPortGuard;

	/** 等釋放回執的上限；不是常數，測試才能縮短 */
	long releaseWaitMs = 10_000;
	/** 等位址探測的上限；keepalived 服務查一次最多 4 秒，被拒絕或沒有明確答案時不會回 */
	long probeWaitMs = 10_000;
	/** 請求檔與 ha.releasePending 要一起變動，交錯時兩邊的 id 對不上，就永遠確認不了 */
	private final Object releaseLock = new Object();

	public Path haDir() {
		return Path.of(homeConfig.home + "ha/");
	}

	/** 先寫同目錄的暫存檔再改名，keepalived 容器不會讀到寫一半的內容；失敗時目標維持原狀 */
	public void writeAtomic(Path target, String content) throws IOException {
		replaceFile(target, content, false);
	}

	private static void replaceFile(Path target, String content, boolean ownerOnly) throws IOException {
		Files.createDirectories(target.toAbsolutePath().getParent());
		// 權限在建立時就給：先寫好再收緊，中間會有一段時間別人讀得到
		FileAttribute<?>[] attributes = ownerOnly && target.getFileSystem().supportedFileAttributeViews().contains("posix")
				? new FileAttribute<?>[] { PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")) }
				: new FileAttribute<?>[0];
		// 不用 createTempFile：它固定是 0600，另一個容器的使用者可能不同，會讀不到
		Path temp = Files.createFile(target.resolveSibling("." + target.getFileName() + "." + UUID.randomUUID() + ".tmp"),
				attributes);
		try {
			Files.writeString(temp, content, StandardCharsets.UTF_8);
			Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
		} catch (IOException | RuntimeException e) {
			try {
				Files.deleteIfExists(temp);
			} catch (IOException deleteFailure) {
				e.addSuppressed(deleteFailure);
			}
			throw e;
		}
	}

	/** 讀 host.json；不存在、不是完整的 JSON、欄位缺漏或型別不對都回 null。不檢查是否過期，見 {@link #isFresh} */
	public HaHost readHost() {
		JsonNode json = readJson("host.json");
		if (json == null || !isLong(json.path("time")) || !json.path("interfaces").isArray()) {
			return null;
		}
		List<HaNic> interfaces = new ArrayList<>();
		for (JsonNode item : json.path("interfaces")) {
			HaNic nic = toNic(item);
			if (nic == null) {
				return null;
			}
			interfaces.add(nic);
		}
		return new HaHost(json.path("time").longValue(), interfaces);
	}

	/** 時間在未來代表有一邊的時鐘不準，差距同樣不能超過 30 秒 */
	public boolean isFresh(HaHost host, long now) {
		if (host == null) {
			return false;
		}
		long age = now - host.time();
		return age <= HOST_MAX_AGE_MS && age >= -HOST_MAX_AGE_MS;
	}

	/** keepalived 最近一次回報的狀態：MASTER、BACKUP 或 FAULT；沒有或讀不懂回 null */
	public String readState() {
		JsonNode json = readJson("state.json");
		// 不是字串時 textValue 回 null，而 Set.of 的 contains 不收 null
		String state = json == null ? null : json.path("state").textValue();
		return state != null && STATES.contains(state) ? state : null;
	}

	/** 和 vip 同網段的網卡，沒有回 null；expectIp 不是 null 時位址還要等於它。本機持有 VIP 時清單裡也有 VIP，要略過 */
	public HaNic nicFor(HaHost host, String vip, String expectIp) {
		if (host == null || host.interfaces() == null || !isIpv4(vip)) {
			return null;
		}
		for (HaNic nic : host.interfaces()) {
			if (isUsable(nic) && !nic.address().equals(vip) && (expectIp == null || nic.address().equals(expectIp))
					&& IpMatch.contains(nic.address() + "/" + nic.prefix(), vip)) {
				return nic;
			}
		}
		return null;
	}

	/** 產生 keepalived.conf；任何一個值不合格就丟 IllegalArgumentException，訊息只寫欄位名，不帶值（authPass 是密碼） */
	public String buildConf(HaConfig c) {
		boolean master = "master".equals(c.role());
		require(master || "backup".equals(c.role()), "role");
		require(isIpv4(c.vip()), "vip");
		require(isIpv4(c.peerIp()), "peerIp");
		require(isIpv4(c.selfIp()), "selfIp");
		// VIP 不能是主機自己的位址：停用時 keepalived 會把 VIP 從網卡移除，主機就斷線了
		require(!c.vip().equals(c.selfIp()) && !c.vip().equals(c.peerIp()), "vip");
		require(c.iface() != null && c.iface().matches(IFACE_REGEX), "iface");
		require(c.prefix() != null && c.prefix() >= 1 && c.prefix() <= 32, "prefix");
		require(c.routerId() >= 1 && c.routerId() <= 255, "routerId");
		require(c.authPass() != null && c.authPass().matches(AUTH_PASS_REGEX), "authPass");
		// 兩邊都是 state BACKUP、都不設 nopreempt：由 priority 決定誰持有，主機恢復後 VIP 才會搬回
		return """
				global_defs {
				  router_id nwu_%s
				  script_user root
				  enable_script_security
				}
				vrrp_script chk_nwu {
				  script "%s check"
				  interval 2
				  fall 2
				  rise 2
				}
				vrrp_instance VI_1 {
				  state BACKUP
				  interface %s
				  virtual_router_id %s
				  priority %s
				  advert_int 1
				  unicast_src_ip %s
				  unicast_peer {
				    %s
				  }
				  authentication {
				    auth_type PASS
				    auth_pass %s
				  }
				  virtual_ipaddress {
				    %s/%s dev %s
				  }
				  track_script {
				    chk_nwu
				  }
				  notify "%s notify %s"
				}
				""".formatted(c.role(), KEEPALIVED_SCRIPT, c.iface(), c.routerId(), master ? 150 : 100, c.selfIp(), c.peerIp(),
				c.authPass(), c.vip(), c.prefix(), c.iface(), KEEPALIVED_SCRIPT, confVersion(c.vip(), c.selfIp()));
	}

	/** 寫在 notify 命令裡的版本，keepalived 容器用它查出回呼屬於哪一組 VIP 與本機位址（address 是 selfIp） */
	public static String confVersion(String vip, String address) {
		// 要有分隔：1.1.1.1 接 21.1.1.1 和 1.1.1.12 接 1.1.1.1 直接相連是同一串
		return DigestUtil.sha256Hex(vip + "|" + address).substring(0, 12);
	}

	/**
	 * 這一台的主備設定，沒有啟用回 null。host.json 不見或過期、routerId 壞掉都不當成未啟用，否則無法停用；
	 * 推不出的值是 null 或 0，buildConf 會拒絕。
	 */
	public HaConfig load() {
		return load(readHost());
	}

	private HaConfig load(HaHost host) {
		if (!"true".equals(settingService.get(ENABLED))) {
			return null;
		}
		String vip = settingService.get(VIP);
		String selfIp = settingService.get(SELF_IP);
		// nicFor 的 expectIp 是 null 時不比對位址，會拿到別張網卡
		HaNic nic = selfIp == null ? null : nicFor(host, vip, selfIp);
		return new HaConfig(settingService.get(ROLE), vip, settingService.get(PEER_ID), settingService.get(PEER_IP), selfIp,
				nic == null ? null : nic.name(), nic == null ? null : nic.prefix(), parseRouterId(settingService.get(ROUTER_ID)),
				settingService.get(AUTH_PASS));
	}

	/** 在同一個交易寫入，不會只啟用一半 */
	public void save(HaConfig c) {
		save(c, Map.of(), Set.of());
	}

	/** 同上，extra 與 remove 是跟著一起寫入、刪除的其他設定 */
	void save(HaConfig c, Map<String, String> extra, Set<String> remove) {
		Map<String, String> settings = new LinkedHashMap<>(extra);
		settings.put(ENABLED, "true");
		settings.put(ROLE, c.role());
		settings.put(VIP, c.vip());
		// 節點 id 只在主機的資料庫裡有意義
		settings.put(PEER_ID, "backup".equals(c.role()) ? "" : c.peerId());
		settings.put(PEER_IP, c.peerIp());
		settings.put(SELF_IP, c.selfIp());
		settings.put(INTERFACE, c.iface());
		settings.put(ROUTER_ID, String.valueOf(c.routerId()));
		settings.put(AUTH_PASS, c.authPass());
		settingService.applyChanges(settings, remove);
		refreshPort();
		writeHubSlot();
	}

	/** 備機的連接埠立刻關閉或開放（E-1018）。設定已經寫好，這裡失敗不算啟用或解除失敗，由排程補上 */
	void refreshPort() {
		// 只有單元測試會沒有注入
		if (haPortGuard == null) {
			return;
		}
		try {
			haPortGuard.refresh();
		} catch (RuntimeException e) {
			// 資料庫的例外訊息可能帶到設定的值，只記類別
			logger.warn("cannot refresh the standby port ({})", e.getClass().getSimpleName());
		}
	}

	/** 移除這一組配對的設定，包含專用授權與還沒完成的要求；停用後還要用的同步基準（ha.sync.*）、待套用（ha.applyPending.*）、ha.nodeId 與未確認的釋放留著 */
	public void clear() {
		clear(Map.of());
	}

	/** 同上，extra 是跟著在同一個交易寫入的設定，例如這次解除的結果：中斷時不會已經解除卻沒有結果 */
	public void clear(Map<String, String> extra) {
		Set<String> keys = new HashSet<>(HaPeerService.PAIR_KEYS);
		keys.addAll(List.of(ENABLED, ROLE, VIP, PEER_NODE_ID, SELF_IP, INTERFACE, ROUTER_ID, AUTH_PASS, CONFIG_SAME,
				CONFIG_CHECK_TIME, FIRST_CERT_PENDING, CERT_PUSH_PENDING, CERT_PUSH_IDS, HaRequestService.REQUEST_KEY,
				HaRequestService.INCOMING_KEY, DISABLING, PEER_RELEASED, HaPeerService.REKEY, HaRekeyService.FIRST_SYNC));
		settingService.applyChanges(extra, keys);
		refreshPort();
		writeHubSlot();
	}

	/** 備機晚一小時，兩台的 crowdsec 才不會同時重新載入；沒有啟用主備時和主機一樣 */
	static String hubSlotOf(String enabled, String role) {
		return "true".equals(enabled) && "backup".equals(role) ? "60" : "0";
	}

	/** 內容已相同就不重寫。寫不進去只記 warn 並回 false：錯開更新是輔助，不可以擋下主備的啟用與停用 */
	public boolean writeHubSlot() {
		try {
			Path target = Path.of(homeConfig.home, WafTuningService.DIR, HUB_SLOT_FILE);
			String content = hubSlotOf(settingService.get(ENABLED), settingService.get(ROLE)) + "\n";
			if (!content.equals(WafTuningService.readRegular(target))) {
				replaceFile(target, content, false);
			}
			return true;
		} catch (IOException | RuntimeException e) {
			logger.warn("cannot write {}", HUB_SLOT_FILE, e);
			return false;
		}
	}

	/** 不合格的設定丟 IllegalArgumentException，寫不進去丟 IOException，兩種都不動到既有的檔案 */
	public void writeConf(HaConfig c) throws IOException {
		// 內容有 auth_pass。keepalived 容器以 root 執行，讀得到
		replaceFile(confFile(), buildConf(c), true);
	}

	/** 只刪檔案，檔案不存在也算成功；VIP 要等 keepalived 容器停掉服務才會放掉 */
	public void removeConf() throws IOException {
		Files.deleteIfExists(confFile());
	}

	/**
	 * 停掉本機的 keepalived，回傳是否已確認 VIP 不在網卡上。上次的請求還沒確認時沿用它，不重發也不等待，晚到的回執才有效。
	 * 檔案寫不進去或刪不掉就丟 IOException，再呼叫一次會接著做。
	 */
	public boolean releaseVip() throws IOException {
		synchronized (releaseLock) {
			if (StrUtil.isNotEmpty(settingService.get(RELEASE_PENDING))) {
				// 設定檔還在（上次沒刪成，或之後又寫回）就可能正持有 VIP，手上的回執不算數，等 keepalived 容器重新核對。
				// 不在時不可刪：那是晚到的回執
				if (Files.exists(confFile())) {
					Files.deleteIfExists(releasedFile());
				}
				removeConf();
				return releaseConfirmed();
			}
			// 只看設定：設定檔意外不見時 VIP 可能還在網卡上
			if (!"true".equals(settingService.get(ENABLED))) {
				return true;
			}
			String id = UUID.randomUUID().toString();
			Files.deleteIfExists(releasedFile());
			writeAtomic(releaseRequestFile(), JSON.createObjectNode().put("id", id).put("vip", settingService.get(VIP))
					.put("time", System.currentTimeMillis()) + "\n");
			// 要在刪設定檔之前記下：刪完才中斷的話，下次仍知道有一個請求等著確認
			settingService.set(RELEASE_PENDING, id);
			removeConf();
		}
		// 等待時不持鎖，否則其他呼叫會跟著卡住
		return awaitRelease();
	}

	private boolean awaitRelease() {
		long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(releaseWaitMs);
		while (!releaseConfirmed()) {
			long left = deadline - System.nanoTime();
			if (left <= 0) {
				return false;
			}
			try {
				TimeUnit.NANOSECONDS.sleep(Math.min(left, TimeUnit.MILLISECONDS.toNanos(RELEASE_POLL_MS)));
			} catch (InterruptedException e) {
				try {
					return releaseConfirmed();
				} finally {
					Thread.currentThread().interrupt();
				}
			}
		}
		return true;
	}

	/** 沒有等待確認的請求，或回執證明那個請求的 VIP 已不在網卡上。只讀，不清任何東西，見 {@link #completeRelease} */
	public boolean releaseConfirmed() {
		String pending = settingService.get(RELEASE_PENDING);
		if (StrUtil.isEmpty(pending)) {
			return true;
		}
		JsonNode request = readJson("release.req");
		JsonNode receipt = readJson("released.json");
		if (request == null || receipt == null) {
			return false;
		}
		// textValue 對不是字串的值回 null，數字的 id、vip 不會被當成相符
		String vip = request.path("vip").textValue();
		return pending.equals(request.path("id").textValue()) && pending.equals(receipt.path("id").textValue())
				&& vip != null && vip.equals(receipt.path("vip").textValue())
				&& isLong(request.path("time")) && isLong(receipt.path("time"))
				// 可以相等：keepalived 容器的時鐘只有整秒，它會把較早的時間補成請求的時間
				&& receipt.path("time").longValue() >= request.path("time").longValue()
				// 不是布林時 booleanValue 也回 false，要先看型別
				&& receipt.path("held").isBoolean() && !receipt.path("held").booleanValue();
	}

	/** 結束已確認的釋放，只在本機已經 clear 之後呼叫：仍是啟用中時，下一次 releaseVip 會重新發請求 */
	public void completeRelease() {
		synchronized (releaseLock) {
			// 先清設定：先刪檔的話，中斷後 id 還在、證據卻沒了，就永遠確認不了
			settingService.remove(RELEASE_PENDING);
			// 請求先刪：只剩請求時 keepalived 容器會再寫一次回執
			for (Path file : List.of(releaseRequestFile(), releasedFile())) {
				try {
					Files.deleteIfExists(file);
				} catch (IOException e) {
					// 留下的檔案不影響判斷，下一次請求會先清掉
					logger.warn("cannot delete {}", file, e);
				}
			}
		}
	}

	/** 重新核對後回傳是否還有未確認的釋放。本機已經 clear 又確認了就順手收尾；啟用中只回報，停用還要靠那份證據完成 */
	public boolean recheckRelease() {
		synchronized (releaseLock) {
			boolean confirmed = releaseConfirmed();
			// 沒有請求時也算確認，但狀態會定時查，不可每次都寫資料庫
			if (confirmed && StrUtil.isNotEmpty(settingService.get(RELEASE_PENDING))
					&& !"true".equals(settingService.get(ENABLED))) {
				completeRelease();
			}
			return !confirmed;
		}
	}

	/**
	 * 請 keepalived 服務從 iface 問網路上有沒有人在用 ip。沒有明確的答案（服務沒在執行、逾時、請求寫不進去、被中斷）回 null，
	 * 不可以當成沒有人用。
	 */
	public Boolean probe(String ip, String iface) {
		deleteLateAnswers();
		String id = UUID.randomUUID().toString();
		String answer = "probe/" + id + ".res";
		Path request = probeDir().resolve(id + ".req");
		try {
			writeAtomic(request, JSON.createObjectNode().put("ip", ip).put("interface", iface) + "\n");
			return awaitAnswer(answer);
		} catch (IOException e) {
			logger.warn("cannot request the address probe", e);
			return null;
		} finally {
			deleteOrWarn(request);
			deleteOrWarn(haDir().resolve(answer));
		}
	}

	private Boolean awaitAnswer(String name) {
		long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(probeWaitMs);
		while (true) {
			JsonNode answer = readJson(name);
			// 不是布林時 booleanValue 回 false，會變成沒有人用
			if (answer != null && answer.path("inUse").isBoolean()) {
				return answer.path("inUse").booleanValue();
			}
			long left = deadline - System.nanoTime();
			if (left <= 0) {
				return null;
			}
			try {
				TimeUnit.NANOSECONDS.sleep(Math.min(left, TimeUnit.MILLISECONDS.toNanos(PROBE_POLL_MS)));
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
				return null;
			}
		}
	}

	/** 不再等之後才到的答案沒有人會刪，在下一次探測時清掉 */
	private void deleteLateAnswers() {
		if (!Files.isDirectory(probeDir())) {
			return;
		}
		long oldest = System.currentTimeMillis() - LATE_ANSWER_MS;
		try (DirectoryStream<Path> answers = Files.newDirectoryStream(probeDir(), "*.res")) {
			for (Path answer : answers) {
				if (Files.getLastModifiedTime(answer).toMillis() < oldest) {
					deleteOrWarn(answer);
				}
			}
		} catch (IOException | DirectoryIteratorException e) {
			logger.warn("cannot clean up {}", probeDir(), e);
		}
	}

	private static void deleteOrWarn(Path file) {
		try {
			Files.deleteIfExists(file);
		} catch (IOException e) {
			logger.warn("cannot delete {}", file, e);
		}
	}

	/** 這一台的主備狀態，會回給前端與對方節點，不可放進 authPass、routerId；沒有啟用時主備欄位都是 null */
	public Map<String, Object> localStatus() {
		// 只讀一次，網卡與是否過期才會來自同一份內容
		HaHost host = readHost();
		HaConfig config = load(host);
		boolean enabled = config != null;
		String state = enabled ? readState() : null;
		// 服務沒在執行時 state.json 停在最後一次的狀態，不能當真
		Boolean hostFresh = enabled ? isFresh(host, System.currentTimeMillis()) : null;
		Map<String, Object> status = new LinkedHashMap<>();
		status.put("enabled", enabled);
		status.put("role", enabled ? config.role() : null);
		status.put("vip", enabled ? config.vip() : null);
		status.put("peerId", enabled ? config.peerId() : null);
		status.put("peerIp", enabled ? config.peerIp() : null);
		status.put("selfIp", enabled ? config.selfIp() : null);
		status.put("mailMissing", StrUtil.isBlank(settingService.get("mail")));
		status.put("state", state);
		status.put("hostFresh", hostFresh);
		status.put("vipHere", enabled ? hostFresh && "MASTER".equals(state) : null);
		status.put("version", versionConfig.currentVersion);
		status.put("releasePending", recheckRelease());
		return status;
	}

	/** 寫 heartbeat.json；沒有 host.json 代表沒有用 keepalived 服務，不寫也不查 nginx */
	public void writeHeartbeat(long time, BooleanSupplier nginxRunning) throws IOException {
		if (!Files.exists(haDir().resolve("host.json"))) {
			return;
		}
		writeAtomic(haDir().resolve("heartbeat.json"),
				"{\"time\":" + time + ",\"nginx\":" + nginxRunning.getAsBoolean() + "}\n");
	}

	/**
	 * 還沒處理的切換事件，依檔名排序（毫秒時間接補零的序號，字串順序就是先後）；沒有用 keepalived 服務時資料夾不存在，回空清單。
	 * 讀不到資料夾丟 UncheckedIOException，不可以當成沒有事件。
	 */
	public List<Path> pollEvents() {
		List<Path> events = new ArrayList<>();
		try (DirectoryStream<Path> files = Files.newDirectoryStream(eventsDir(), "*.json")) {
			for (Path file : files) {
				if (Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
					events.add(file);
				}
			}
		} catch (NoSuchFileException e) {
			return List.of();
		} catch (IOException e) {
			throw new UncheckedIOException(e);
		} catch (DirectoryIteratorException e) {
			throw new UncheckedIOException(e.getCause());
		}
		events.sort(Comparator.comparing(file -> file.getFileName().toString()));
		return events;
	}

	private Path eventsDir() {
		return haDir().resolve("events");
	}

	private Path confFile() {
		return haDir().resolve("keepalived.conf");
	}

	private Path releaseRequestFile() {
		return haDir().resolve("release.req");
	}

	private Path probeDir() {
		return haDir().resolve("probe");
	}

	private Path releasedFile() {
		return haDir().resolve("released.json");
	}

	private static boolean isLong(JsonNode node) {
		return node.isIntegralNumber() && node.canConvertToLong();
	}

	private static int parseRouterId(String value) {
		try {
			return Integer.parseInt(value);
		} catch (NumberFormatException e) {
			return 0;
		}
	}

	private static void require(boolean valid, String field) {
		if (!valid) {
			throw new IllegalArgumentException("invalid ha config: " + field);
		}
	}

	/** 遮罩 0 會把任何 VIP 都當成同網段，不採用 */
	private static boolean isUsable(HaNic nic) {
		return nic != null && StrUtil.isNotBlank(nic.name()) && isIpv4(nic.address()) && nic.prefix() >= 1 && nic.prefix() <= 32;
	}

	/** 只認 IPv4 字面值，不做 DNS 查詢；IpMatch 會先去掉前後空白，這裡不接受，否則和 VIP 的字串比對會失準 */
	private static boolean isIpv4(String s) {
		return s != null && s.equals(s.trim()) && s.indexOf(':') < 0 && IpMatch.isSingleIp(s);
	}

	private static HaNic toNic(JsonNode item) {
		JsonNode name = item.path("name");
		JsonNode address = item.path("address");
		JsonNode prefix = item.path("prefix");
		if (!name.isTextual() || !address.isTextual() || !prefix.isIntegralNumber() || !prefix.canConvertToInt()) {
			return null;
		}
		return new HaNic(name.textValue(), address.textValue(), prefix.intValue());
	}

	/** 讀 home/ha/ 裡的 JSON；不存在、讀不到或不是完整的 JSON 回 null */
	private JsonNode readJson(String name) {
		try {
			return JSON.readTree(Files.readString(haDir().resolve(name), StandardCharsets.UTF_8));
		} catch (IOException e) {
			return null;
		}
	}
}
