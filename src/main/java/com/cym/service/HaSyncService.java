package com.cym.service;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.HomeConfig;
import com.cym.controller.adminPage.ConfController;
import com.cym.controller.adminPage.RemoteController;
import com.cym.ext.AsycPack;
import com.cym.ext.AsycPushResult;
import com.cym.ext.HaApplyResult;
import com.cym.ext.HaConfig;
import com.cym.model.Basic;
import com.cym.model.Cert;
import com.cym.model.CertCode;
import com.cym.model.DenyAllow;
import com.cym.model.Http;
import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Password;
import com.cym.model.Remote;
import com.cym.model.Server;
import com.cym.model.Setting;
import com.cym.model.Stream;
import com.cym.model.Template;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.sqlhelper.bean.BaseModel;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageArgs;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.CharsetUtil;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.crypto.digest.DigestUtil;
import cn.hutool.http.HtmlUtil;
import cn.hutool.http.HttpRequest;
import cn.hutool.http.HttpResponse;
import cn.hutool.json.JSONUtil;

/** 主備同步：每一類同步項目的資料指紋、上次同步的基準、還沒確認套用的類別，以及備機的自動套用（E-959） */
@Component
public class HaSyncService {
	/** 一張表，以及它在封包裡對應的清單 */
	private record Source(Class<? extends BaseModel> type, Function<AsycPack, List<? extends BaseModel>> rows) {
	}

	/** 一類現在的狀態：同步編號（沒有基準是 null），以及資料是不是和基準不同（沒有基準也算） */
	public record CategoryState(String category, String syncId, boolean changed) {
	}

	/**
	 * 主機與一個節點的配對狀態。baseline 是 same 或 different，只看基準，不看待套用；
	 * 連不到時 baseline 與 peerPending 是 null，localPending 照樣有值。
	 */
	public record PairState(boolean reachable, String baseline, Map<String, String> localPending, Map<String, String> peerPending) {
		/** 任一端有類別套用失敗 */
		public boolean anyFailed() {
			return localPending.containsValue(FAILED) || peerPending != null && peerPending.containsValue(FAILED);
		}
	}

	/** 設定是否一致的判斷：result 是 same、different 或 unknown；applyPending 是還沒確認套用的類別，照 {@link #CATEGORIES} 的順序 */
	public record Judgement(String result, List<String> applyPending) {
	}

	/** 看壓縮檔裡的一個檔案：file 是它解開後在這一台的位置，content 是壓縮檔裡的內容，不看就不必讀 */
	@FunctionalInterface
	private interface ZipFileCheck {
		boolean test(Path file, InputStream content) throws IOException, NoSuchAlgorithmException;
	}

	/** 每一類涵蓋的表，要和 ConfService.getAsycPack 一致 */
	private static final Map<String, List<Source>> SOURCES = sources();

	/** 9 類同步項目，名稱與 asycData 相同 */
	public static final List<String> CATEGORIES = List.copyOf(SOURCES.keySet());

	/**
	 * 不算進指紋的欄位：每次匯入都會重寫的時間、各台自己更新的狀態，以及暫存檔案內容的欄位。
	 * 沒列在這裡的都算，新增欄位時不必改這裡；不看 @JsonIgnore，seq、path 等欄位雖有標記仍是設定的一部分。
	 */
	private static final Set<String> EXCLUDED = Set.of("createTime", "updateTime", "UpstreamServer.monitorStatus",
			"DenyAllow.lastFetchAt", "Server.pemStr", "Server.keyStr", "Password.pathStr");

	private static final Comparator<BaseModel> BY_ID = Comparator.comparing(BaseModel::getId,
			Comparator.nullsFirst(Comparator.naturalOrder()));

	/** 這一台的識別，隨同步封包帶給對方；停用主備時不清 */
	private static final String NODE_ID = "ha.nodeId";
	/** 同步基準：ha.sync.<對象>.<類別>，值是 <同步編號>:<指紋> */
	private static final String BASELINE = "ha.sync.";
	/** 別人同步進本機時記的對象；其他對象都是節點 id */
	private static final String SELF = "self";
	/** 待套用：ha.applyPending.<對方的識別>，值是逗號分隔的 <類別>=failed|resynced；停用主備時不清 */
	private static final String PENDING = "ha.applyPending.";
	private static final String FAILED = "failed";
	private static final String RESYNCED = "resynced";
	/** 值是 true 時，主機有續期過的憑證還沒推給備機 */
	private static final String CERT_PUSH_PENDING = "ha.certPushPending";
	/** 還沒推成功的憑證 id，逗號分隔；只屬於現在這組配對，和 CERT_PUSH_PENDING 一定在同一個交易寫入或刪除 */
	private static final String CERT_PUSH_IDS = "ha.certPushIds";
	private static final String CERT = "cert";
	/** 封包裡 acmeZip、certZip 各自對應的目錄，在 home 之下 */
	private static final String ACME_DIR = ".acme.sh/";
	private static final String CERT_DIR = "cert/";
	/** 值是 true 時，主機有首次申請的憑證還沒同步給備機 */
	private static final String FIRST_CERT_PENDING = "ha.firstCertPending";
	/** 同步編號與來源識別會寫進設定的鍵與值，只收這些字元 */
	private static final String ID_REGEX = "[A-Za-z0-9-]{1,64}";
	/** 基準的值；對不上的當成沒有基準 */
	private static final Pattern BASELINE_VALUE = Pattern.compile("(" + ID_REGEX + "):([0-9a-f]{64})");
	private static final String SAME = "same";
	private static final String DIFFERENT = "different";
	private static final String UNKNOWN = "unknown";
	private static final int PEER_TIMEOUT_MILLIS = 3000;
	/** 不用 hutool：它對不合格的 JSON 很寬鬆 */
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
	/** 給人看的原因最多幾個字（code point） */
	private static final int REASON_LIMIT = 200;
	/** 重新載入成功時可能出現的輸出；其他輸出（例如 [alert] kill 失敗、找不到指令）看不出 nginx 有沒有收到訊號 */
	private static final List<String> RELOAD_HARMLESS = List.of("signal process started", "[notice]", "[info]", "[warn]",
			"could not open error log file");

	private final Logger logger = LoggerFactory.getLogger(HaSyncService.class);
	/** 見 {@link #exclusively}；不可以和 this 共用，否則套用的幾分鐘內連讀寫待套用都會卡住 */
	private final Object applyLock = new Object();
	/**
	 * 憑證推送與 {@link HaAutoSyncService} 的同步，同時只做一個。先拿它再拿 ConfWriteLock 或 this，反過來不行；
	 * 要等備機幾分鐘，所以憑證推送拿不到就不等，只有自動同步的背景執行緒可以等
	 */
	final ReentrantLock certPushLock = new ReentrantLock();
	/** 憑證 id → 最近一次續期的序號，由 this 保護；推送途中又續期時序號會變，那一張就不能算推過了 */
	private final Map<String, Long> certRenewals = new HashMap<>();
	private long certRenewalCount;
	/** 上一次推送失敗的原因，成功後是 null；定期重試只在它改變時才記 log */
	private volatile String certPushFailure;
	/** 等備機回覆的上限；不是常數，測試才能縮短 */
	long certPushWaitMs = TimeUnit.MINUTES.toMillis(10);

	@Inject
	SqlHelper sqlHelper;
	@Inject
	SettingService settingService;
	@Inject
	HaService haService;
	@Inject
	HomeConfig homeConfig;
	@Inject
	ConfController confController;
	@Inject
	MessageUtils m;
	@Inject
	ConfService confService;
	/** RemoteController 也注入這個類別；兩邊都沒有 @Init，Solon 的欄位注入允許互相依賴 */
	@Inject
	RemoteController remoteController;
	@Inject
	HaPeerService haPeerService;

	/** 把畫面送來的項目展開成類別，照 {@link #CATEGORIES} 的順序、不重複；all 是全部，不認得的略過 */
	public static List<String> expand(String[] asycData) {
		List<String> wanted = asycData == null ? List.of() : Arrays.asList(asycData);
		if (wanted.contains("all")) {
			return CATEGORIES;
		}
		return CATEGORIES.stream().filter(wanted::contains).toList();
	}

	/** 本機資料庫現在這一類的指紋 */
	public String fingerprint(String category) {
		return digest(category, source -> sqlHelper.findAll(source.type()));
	}

	/** 本機資料庫現在這幾類的指紋 */
	public Map<String, String> fingerprints(List<String> categories) {
		Map<String, String> values = new LinkedHashMap<>();
		for (String category : categories) {
			values.put(category, fingerprint(category));
		}
		return values;
	}

	/** 封包裡各類的指紋；和打包當下的資料庫相同。封包沒有帶的類別不會和任何資料庫的指紋相同 */
	public Map<String, String> fingerprints(AsycPack pack, List<String> categories) {
		Map<String, String> values = new LinkedHashMap<>();
		for (String category : categories) {
			values.put(category, digest(category, source -> source.rows().apply(pack)));
		}
		return values;
	}

	/** 封包真的帶了的類別；清單是 null 的表 ConfService.setAsycPack 不會寫入，一類有多張表時全部都要有 */
	public static List<String> present(AsycPack pack, List<String> categories) {
		return categories.stream().filter(category -> SOURCES.get(category).stream().allMatch(source -> source.rows().apply(pack) != null))
				.toList();
	}

	/** 這一台的識別，還沒產生過回 null；只讀，不會建立 */
	public String nodeId() {
		return settingService.get(NODE_ID);
	}

	/** 這一台的識別，沒有才產生並存下。只用隨機值，不帶位址等連線資訊 */
	public synchronized String ensureNodeId() {
		String id = nodeId();
		if (StrUtil.isBlank(id)) {
			id = UUID.randomUUID().toString();
			settingService.set(NODE_ID, id);
		}
		return id;
	}

	/** 本機同步給一個節點、對方確認後，記下這次各類的基準；snapshot 是打包當下的指紋。憑證給了配對的備機就清掉首次申請的旗標 */
	public void commitSource(String remoteId, String syncId, Map<String, String> snapshot) {
		boolean certToPeer = snapshot.containsKey("cert") && remoteId.equals(settingService.get("ha.peerId"));
		commit(remoteId, syncId, snapshot, certToPeer ? Set.of(FIRST_CERT_PENDING) : Set.of());
	}

	/** 別人同步進本機、寫入完成後，記下這次各類的基準；指紋取自現在的資料庫，因為匯入會改寫部分欄位 */
	public void commitSelf(String syncId, List<String> categories) {
		commitSelf(syncId, fingerprints(categories));
	}

	/** 同上，但用先前取好的指紋：寫入後還要套用時，中間改過的資料不可以算進基準 */
	public void commitSelf(String syncId, Map<String, String> snapshot) {
		commit(SELF, syncId, snapshot, Set.of());
	}

	/** 這一類寫進來了卻不能記成同步過：舊的基準也不能留，資料列沒變時會和它相符 */
	public void forgetSelf(String category) {
		String key = BASELINE + SELF + "." + category;
		if (settingService.get(key) != null) {
			settingService.applyChanges(Map.of(), Set.of(key));
		}
	}

	/** 在同一個交易寫入基準並刪除 remove 的設定，不會只做一半 */
	private void commit(String owner, String syncId, Map<String, String> fingerprints, Set<String> remove) {
		Map<String, String> settings = new LinkedHashMap<>();
		fingerprints.forEach((category, value) -> settings.put(BASELINE + owner + "." + category, syncId + ":" + value));
		settingService.applyChanges(settings, remove);
	}

	/** 一類現在的資料和 owner 這組基準比對的結果 */
	private CategoryState state(String owner, String category) {
		Matcher baseline = BASELINE_VALUE.matcher(StrUtil.nullToEmpty(settingService.get(BASELINE + owner + "." + category)));
		return baseline.matches() ? new CategoryState(category, baseline.group(1), !baseline.group(2).equals(fingerprint(category)))
				: new CategoryState(category, null, true);
	}

	/** 別人同步進本機的 9 類現在的狀態，照 {@link #CATEGORIES} 的順序 */
	public List<CategoryState> selfStates() {
		return CATEGORIES.stream().map(category -> state(SELF, category)).toList();
	}

	/** 上次同步進來之後，本機有沒有任何一類改過；沒有同步過也算 */
	public boolean localChanged() {
		return CATEGORIES.stream().anyMatch(category -> state(SELF, category).changed());
	}

	/** 上次同步進來之後，本機改過的類別，照 {@link #CATEGORIES} 的順序；沒有同步過也算 */
	public List<String> selfChanged() {
		return changedSince(SELF);
	}

	/** 上次同步給這個節點之後，本機改過的類別，照 {@link #CATEGORIES} 的順序；沒有同步過也算 */
	public List<String> changedSince(String remoteId) {
		return CATEGORIES.stream().filter(category -> state(remoteId, category).changed()).toList();
	}

	/** 主機和這個節點的配對狀態；向對方問一次，只讀不寫。不可以放進 {@link #exclusively}，套用可能要幾分鐘 */
	public PairState pairState(Remote peer) {
		if (peer == null) {
			return new PairState(false, null, Map.of(), null);
		}
		String nodeId = nodeId();
		if (StrUtil.isBlank(nodeId)) {
			// 沒有識別就是從來沒有同步過；不必問對方，也不可以看起來像連不到
			return new PairState(true, DIFFERENT, pending(peer.getId()), Map.of());
		}
		JsonNode reply = postPeer(peer, "/adminPage/remote/ha/syncState", Map.of("sourceId", nodeId));
		Map<String, String> peerPending = reply == null ? null : peerPending(reply.path("pending"));
		if (peerPending == null || !reply.path("categories").isArray()) {
			return new PairState(false, null, pending(peer.getId()), null);
		}
		String baseline = sameBaseline(peer.getId(), reply.path("categories")) ? SAME : DIFFERENT;
		// 本機的待套用最後讀：等對方回應時才標記的失敗也要看得到
		return new PairState(true, baseline, pending(peer.getId()), peerPending);
	}

	/** 判斷主機和這個節點的設定是否一致；最多問對方一次，只判斷不寫設定。結果與待套用類別出自同一次查詢 */
	public Judgement snapshot(Remote peer) {
		if ("true".equals(settingService.get(CERT_PUSH_PENDING))) {
			// 憑證還沒推過去就一定不一致，不必問對方
			return new Judgement(DIFFERENT, peer == null ? List.of() : List.copyOf(pending(peer.getId()).keySet()));
		}
		PairState state = pairState(peer);
		if (!state.reachable()) {
			return new Judgement(UNKNOWN, List.copyOf(state.localPending().keySet()));
		}
		List<String> applyPending = CATEGORIES.stream()
				.filter(category -> state.localPending().containsKey(category) || state.peerPending().containsKey(category)).toList();
		return new Judgement(applyPending.isEmpty() ? state.baseline() : DIFFERENT, applyPending);
	}

	/** 只要結果時用；同時要待套用類別就用 {@link #snapshot}，不要兩個都呼叫 */
	public String judge(Remote peer) {
		return snapshot(peer).result();
	}

	/** 9 類都有基準、兩端編號相同、兩端都沒改過；對方少回、重複或格式不對都不算相符 */
	private boolean sameBaseline(String owner, JsonNode peerCategories) {
		Map<String, String> peerIds = new HashMap<>();
		for (JsonNode item : peerCategories) {
			String syncId = item.path("syncId").textValue();
			JsonNode changed = item.path("changed");
			if (syncId == null || !changed.isBoolean() || changed.booleanValue()
					|| peerIds.put(item.path("category").textValue(), syncId) != null) {
				return false;
			}
		}
		return CATEGORIES.stream().map(category -> state(owner, category))
				.allMatch(local -> !local.changed() && local.syncId().equals(peerIds.get(local.category())));
	}

	/** 對方回的待套用，照 {@link #CATEGORIES} 的順序；有看不懂的類別或狀態就回 null，略過會把對方的失敗當成沒有 */
	private static Map<String, String> peerPending(JsonNode reply) {
		if (!reply.isObject()) {
			return null;
		}
		Map<String, String> pending = new LinkedHashMap<>();
		for (String category : CATEGORIES) {
			String value = reply.path(category).textValue();
			if (FAILED.equals(value) || RESYNCED.equals(value)) {
				pending.put(category, value);
			}
		}
		return pending.size() == reply.size() ? pending : null;
	}

	/**
	 * 向節點的端點查詢，回它的 obj；連不到、舊版沒有這個端點（404）、creditKey 失效（轉址到登入頁）等都回 null。
	 * 會定時查詢，失敗不寫 log，否則對方關機時會一直重複。
	 */
	public static JsonNode postPeer(Remote remote, String path, Map<String, Object> params) {
		return postPeer(remote, path, params, PEER_TIMEOUT_MILLIS);
	}

	/** 同上，對方要寫入資料、回得比較慢時用 */
	static JsonNode postPeer(Remote remote, String path, Map<String, Object> params, int readTimeoutMillis) {
		if (remote == null) {
			return null;
		}
		Map<String, Object> form = HaPeerService.form(remote, params);
		try (HttpResponse response = HttpRequest.post(RemoteService.nodeUrl(remote, path)).form(form)
				.setConnectionTimeout(PEER_TIMEOUT_MILLIS).setReadTimeout(readTimeoutMillis).setMaxRedirectCount(0).execute()) {
			if (response.getStatus() != 200) {
				return null;
			}
			JsonNode json = JSON.readTree(response.body());
			// 不是物件時 path 回空節點，兩個條件都不成立
			return json.path("success").isBoolean() && json.path("success").booleanValue() && json.path("obj").isObject()
					? json.path("obj")
					: null;
		} catch (Exception e) {
			return null;
		}
	}

	/**
	 * 收封包（寫入、套用、記錄）與 applyConf（套用、清除）一次只做一個：交錯的話，記下的結果會對不上實際的資料，
	 * 後來的失敗標記也會被前一個清掉。鎖的順序：這把鎖 → ConfWriteLock → 這個物件的 synchronized 方法，反過來不行。
	 */
	public <T> T exclusively(Supplier<T> action) {
		synchronized (applyLock) {
			return action.get();
		}
	}

	public static boolean isValidId(String id) {
		return id != null && id.matches(ID_REGEX);
	}

	/** 主機請備機套用時附的權杖，兩台各自用同一組密碼算出；這一台沒有密碼時回 null，不可以拿來比對 */
	public String haToken(String syncId) {
		String authPass = settingService.get("ha.authPass");
		return StrUtil.isBlank(authPass) || StrUtil.isBlank(syncId) ? null : DigestUtil.sha256Hex(syncId + ":" + authPass);
	}

	/** 這一台是啟用中的主機，而且這個節點就是配對的備機 */
	public boolean isPairedBackup(String remoteId) {
		HaConfig config = haService.load();
		return config != null && "master".equals(config.role()) && StrUtil.isNotBlank(remoteId) && remoteId.equals(config.peerId())
				&& StrUtil.isNotBlank(config.authPass());
	}

	/** 這一台是啟用中的備機，而且這次同步確實來自配對的主機 */
	public boolean isFromPairedMaster(String sourceId, String syncId, String token) {
		HaConfig config = haService.load();
		String expected = haToken(syncId);
		return config != null && "backup".equals(config.role()) && isPeerNode(sourceId) && expected != null && token != null
				&& MessageDigest.isEqual(expected.getBytes(StandardCharsets.UTF_8), token.getBytes(StandardCharsets.UTF_8));
	}

	/** 備機登記的主機就是這個來源；只比識別，不代表已經驗過 */
	public boolean isPeerNode(String sourceId) {
		return StrUtil.isNotBlank(sourceId) && sourceId.equals(settingService.get("ha.peerNodeId"));
	}

	/** 這個配對還沒確認套用的類別：類別 → failed 或 resynced，照 {@link #CATEGORIES} 的順序；認不得的略過 */
	public Map<String, String> pending(String owner) {
		return parsePending(settingService.get(PENDING + owner));
	}

	/** 套用失敗或無法確認，要重新同步並套用成功才清 */
	public void markFailed(String owner, List<String> cats) {
		updatePending(owner, pending -> cats.forEach(category -> pending.put(category, FAILED)));
	}

	/** 普通同步成功，但沒有套用過：只改已經在裡面的類別，不清除 */
	public void markResynced(String owner, List<String> cats) {
		updatePending(owner, pending -> cats.forEach(category -> pending.replace(category, RESYNCED)));
	}

	/** 確認套用成功後才可以呼叫 */
	public void clearPending(String owner, List<String> cats) {
		updatePending(owner, pending -> pending.keySet().removeAll(cats));
	}

	/** 只讀寫 owner 這一組；讀改寫要連在一起，同時進行的兩次同步才不會互相蓋掉 */
	private synchronized void updatePending(String owner, Consumer<Map<String, String>> change) {
		String key = PENDING + owner;
		String before = settingService.get(key);
		Map<String, String> pending = parsePending(before);
		change.accept(pending);
		String after = CATEGORIES.stream().filter(pending::containsKey).map(category -> category + "=" + pending.get(category))
				.collect(Collectors.joining(","));
		if (after.equals(StrUtil.nullToEmpty(before))) {
			return;
		}
		if (after.isEmpty()) {
			settingService.applyChanges(Map.of(), Set.of(key));
		} else {
			settingService.applyChanges(Map.of(key, after), Set.of());
		}
	}

	private static Map<String, String> parsePending(String value) {
		Map<String, String> read = new HashMap<>();
		for (String item : StrUtil.nullToEmpty(value).split(",")) {
			String[] parts = item.split("=", -1);
			if (parts.length == 2 && (FAILED.equals(parts[1]) || RESYNCED.equals(parts[1]))) {
				read.put(parts[0], parts[1]);
			}
		}
		Map<String, String> pending = new LinkedHashMap<>();
		CATEGORIES.stream().filter(read::containsKey).forEach(category -> pending.put(category, read.get(category)));
		return pending;
	}

	/**
	 * 在這一台依序檢查、替換、重新載入，和遠端指令 check、replace、reload 相同；前一步確認成功才做下一步。
	 * 要從回應裡找到成功的訊息才算成功：重新載入失敗時 ConfController 仍回 success。
	 */
	public HaApplyResult applyLocal() {
		return applyLocal(null);
	}

	/** 同上；operator 是請求沒有帳號時記在操作紀錄裡的名稱，可以是 null */
	public HaApplyResult applyLocal(String operator) {
		HaApplyResult result = step("check", "haCheck", "haCheckUnknown", confController::checkBase, "confStr.verifySuccess",
				"confStr.verifyFail", "confStr.verifyTimeout");
		if (result.ok()) {
			// 替換沒有逾時未知的情況：等不到鎖時確定沒有寫入
			result = step("replace", "haApplyStep", "haApplyUnknown",
					() -> confController.replace(confController.getReplaceJson(), operator), "confStr.replaceSuccess", "confStr.error3", null);
		}
		if (result.ok()) {
			result = step("reload", "haReload", "haReloadUnknown", () -> confController.reload(null, null, null),
					"confStr.reloadSuccess", "confStr.reloadFail", "confStr.reloadTimeout");
		}
		return result;
	}

	/** success、fail、timeout 是那一步各種結果的訊息鍵；都對不上就是無法確認 */
	private HaApplyResult step(String step, String failedKey, String unknownKey, Supplier<JsonResult<?>> action, String success,
			String fail, String timeout) {
		JsonResult<?> result;
		try {
			result = action.get();
		} catch (Exception e) {
			logger.warn("Local apply stopped at {} ({})", step, e.getClass().getSimpleName());
			return new HaApplyResult(false, step, true, reason(unknownKey, e.getClass().getSimpleName()));
		}
		boolean accepted = result != null && result.isSuccess();
		Object body = result == null ? null : accepted ? result.getObj() : result.getMsg();
		String html = body == null ? "" : body.toString();
		boolean failed = accepted ? says(html, fail) : result != null && !says(html, timeout);
		if (accepted && !failed && says(html, success)) {
			String message = m.get(success);
			String output = html.substring(html.indexOf(message) + message.length());
			if (!"reload".equals(step) || isReloadOutputHarmless(output)) {
				return new HaApplyResult(true, null, false, null);
			}
			html = output;
		}
		return new HaApplyResult(false, step, !failed, reason(failed ? failedKey : unknownKey, plainText(html)));
	}

	private boolean says(String html, String key) {
		String message = key == null ? null : m.get(key);
		return StrUtil.isNotBlank(message) && html.contains(message);
	}

	/**
	 * ConfController.reload 的回應能不能確認 nginx 已重新載入：要有成功的訊息，後面的輸出也要看得出 nginx 收到了訊號。
	 * 收不到訊號時 ConfController 仍回成功的訊息。successMessage 是 confStr.reloadSuccess 現在語系的文字。
	 */
	public static boolean isReloadConfirmed(JsonResult<?> result, String successMessage) {
		if (result == null || !result.isSuccess() || result.getObj() == null || StrUtil.isBlank(successMessage)) {
			return false;
		}
		String html = result.getObj().toString();
		int at = html.indexOf(successMessage);
		return at >= 0 && isReloadOutputHarmless(html.substring(at + successMessage.length()));
	}

	private static boolean isReloadOutputHarmless(String html) {
		return Arrays.stream(html.split("<br>")).allMatch(line -> line.isBlank() || RELOAD_HARMLESS.stream().anyMatch(line::contains));
	}

	/** 去掉指令那一段與標籤，換行改成空白 */
	private static String plainText(String html) {
		String text = html.replaceAll("(?s)<span class='blue'>.*?</span>", " ").replaceAll("<[^>]*>", " ");
		return HtmlUtil.unescape(text).replaceAll("\\s+", " ").trim();
	}

	/** 整句不超過 {@link #REASON_LIMIT} 個字；太長時截短 detail，句子本身保持完整 */
	private String reason(String key, String detail) {
		String pattern = m.get("remoteStr." + key);
		String text = StrUtil.blankToDefault(detail, "-");
		String frame = MessageArgs.fillArgs(pattern, "");
		int room = Math.max(0, REASON_LIMIT - frame.codePointCount(0, frame.length()));
		if (text.codePointCount(0, text.length()) > room) {
			text = text.substring(0, text.offsetByCodePoints(0, room));
		}
		return MessageArgs.fillArgs(pattern, text);
	}

	/** 兩份設定是同一組配對；網卡等推算出來的欄位會隨 keepalived 服務的回報變動，不比 */
	public static boolean samePair(HaConfig a, HaConfig b) {
		return a != null && b != null && Objects.equals(a.role(), b.role()) && Objects.equals(a.peerId(), b.peerId())
				&& Objects.equals(a.vip(), b.vip()) && Objects.equals(a.authPass(), b.authPass());
	}

	/**
	 * 把憑證一類推給配對的備機並請它套用，全部確認成功才回 true；不會丟例外。certId 是剛續期的憑證，先記進待推清單，
	 * 所以沒推成功也會由定期判斷重試；null 是只重試清單裡的，清單是空的就什麼都不做。這一台不是啟用中的主機時不推也不記。
	 */
	public boolean pushCertToPeer(String certId) {
		try {
			if (certId == null && certPushIds().isEmpty()) {
				// 停用時清單是別處清掉的；之後新的清單就算因為同樣的原因失敗也要記 log
				certPushFailure = null;
				return false;
			}
			if (certId != null && !recordRenewed(certId)) {
				return false;
			}
			// 還不能送：清單留著，也不算失敗，可以送之後由定期重試推
			if (!haPeerService.syncReady()) {
				return false;
			}
			// 不排隊：排程每 30 秒一次，等鎖會占滿執行緒。已經記在清單裡，下一輪會推
			if (!certPushLock.tryLock()) {
				if (certId != null) {
					logger.info("Certificate push queued, another one is still running");
				}
				return false;
			}
			try {
				return pushRecorded(certId);
			} finally {
				certPushLock.unlock();
			}
		} catch (Exception e) {
			// 例外訊息可能帶到設定內容，只記類別名
			certPushFailed(certId, e.getClass().getSimpleName());
			return false;
		}
	}

	/** 只在拿到 certPushLock 時呼叫 */
	private boolean pushRecorded(String certId) {
		HaConfig pair = activeMaster();
		Map<String, Long> recorded = recordedRenewals();
		// 記下之後、拿到鎖之前，可能已經被另一個推送送出，或主備已經停用
		if (pair == null || recorded.isEmpty() || certId != null && !recorded.containsKey(certId)) {
			return false;
		}
		List<Cert> certs = new ArrayList<>();
		Map<String, Long> deleted = new HashMap<>();
		for (Map.Entry<String, Long> entry : recorded.entrySet()) {
			Cert cert = sqlHelper.findById(entry.getKey(), Cert.class);
			if (cert != null) {
				certs.add(cert);
			} else if (isCertDeleted(entry.getKey())) {
				deleted.put(entry.getKey(), entry.getValue());
			} else {
				certPushFailed(certId, "certificate lookup is not reliable");
				return false;
			}
		}
		if (!deleted.isEmpty() && !ifStillPaired(pair, () -> dropRecorded(deleted)) || certs.isEmpty()) {
			return false;
		}
		Remote peer = haPeerService.peer();
		if (peer != null && !StrUtil.equals(peer.getId(), pair.peerId())) {
			// 讀完 pair 之後換了配對，這些憑證不是要給新的對方的
			return false;
		}
		String syncId = UUID.randomUUID().toString();
		String token = haToken(syncId);
		if (peer == null || token == null) {
			certPushFailed(certId, peer == null ? "the peer node is missing" : "no shared password");
			return false;
		}
		String sourceId = ensureNodeId();
		// 重試前先問一聲：備機關機時不必每 30 秒打包一次，RemoteController 也不會每次都記一筆連不到
		if (certId == null && postPeer(peer, "/adminPage/remote/ha/syncState", Map.of("sourceId", sourceId)) == null) {
			return notConfirmed(pair, null, "the peer is unreachable");
		}
		AsycPack pack = confService.getAsycPack(new String[] { CERT });
		if (!certFilesPacked(pack) || !hasCurrentFiles(pack, certs)) {
			certPushFailed(certId, "certificate files are not completely packed");
			return false;
		}
		// 指紋取自送出的那個封包，之後再改的資料才會被判斷為有差異
		Map<String, String> snapshot = fingerprints(pack, List.of(CERT));
		if (!haPeerService.syncReady()) {
			return false;
		}
		AsycPushResult result = sendInTime(peer, JSONUtil.toJsonPrettyStr(pack), Map.of("syncId", syncId, "syncCategories", CERT,
				"sourceId", sourceId, "haApply", "true", "haToken", token));
		String problem = certPushProblem(result, syncId);
		if (problem != null) {
			return notConfirmed(pair, certId, problem);
		}
		boolean failedBefore = certPushFailure != null;
		// 待推清單最後才清：前面任何一步寫不進去都還會重試
		boolean saved = ifStillPaired(pair, () -> {
			commitSource(peer.getId(), syncId, snapshot);
			clearPending(peer.getId(), List.of(CERT));
			dropRecorded(recorded);
		});
		if (saved) {
			certPushFailure = null;
			if (failedBefore) {
				logger.info("Certificate push recovered");
			}
		}
		return saved;
	}

	/** 送出了卻沒有確認成功：備機可能已經寫入一部分，要重新同步並套用成功才算數 */
	private boolean notConfirmed(HaConfig pair, String certId, String reason) {
		if (ifStillPaired(pair, () -> markFailed(pair.peerId(), List.of(CERT)))) {
			certPushFailed(certId, reason);
		}
		return false;
	}

	/** 剛續期的那一次（certId 不是 null）一定記；重試每 30 秒一次，原因和上次不同才記 */
	private void certPushFailed(String certId, String reason) {
		if (certId != null || !reason.equals(certPushFailure)) {
			logger.warn("Certificate push to the standby not confirmed ({})", reason);
		}
		certPushFailure = reason;
	}

	/** 這一台是啟用中的主機時回它的設定，否則回 null */
	HaConfig activeMaster() {
		HaConfig config = haService.load();
		return config != null && "master".equals(config.role()) && StrUtil.isNotBlank(config.peerId()) ? config : null;
	}

	/**
	 * 推送可能要幾分鐘，途中停用或換了配對時，結果不屬於現在這一組：什麼都不寫，回 false。
	 * 停用（HaService.clear）不拿這個物件的鎖，可能剛好落在檢查與寫入之間，所以寫完再核一次，見 {@link #keptByPair}。
	 */
	synchronized boolean ifStillPaired(HaConfig pair, Runnable write) {
		if (!samePair(pair, activeMaster())) {
			// 這時的清單可能是新配對記的，不可以動
			return false;
		}
		write.run();
		return keptByPair(pair);
	}

	/**
	 * 寫完待推兩鍵之後再核一次；已經不是同一組就刪掉，否則下一組配對會沿用，回 false。
	 * 只能在通過寫入前的檢查之後、同一段 synchronized 裡呼叫：新配對要記清單也得拿這把鎖，所以這時的內容一定是剛寫的，不會誤刪。
	 * 核對之後才停用的，由停用自己清掉。
	 */
	private synchronized boolean keptByPair(HaConfig pair) {
		if (samePair(pair, activeMaster())) {
			return true;
		}
		saveCertPushIds(Set.of());
		certRenewals.clear();
		return false;
	}

	/** 記進待推清單；不是啟用中的主機時不記，回 false */
	private synchronized boolean recordRenewed(String certId) {
		HaConfig pair = activeMaster();
		if (pair == null) {
			return false;
		}
		Set<String> ids = certPushIds();
		ids.add(certId);
		saveCertPushIds(ids);
		certRenewals.put(certId, ++certRenewalCount);
		return keptByPair(pair);
	}

	/** 待推清單與各自的續期序號；重新啟動前記下的沒有序號，值是 null */
	private synchronized Map<String, Long> recordedRenewals() {
		Map<String, Long> recorded = new LinkedHashMap<>();
		certPushIds().forEach(id -> recorded.put(id, certRenewals.get(id)));
		return recorded;
	}

	/** 從清單拿掉 done；途中新加的，或又續期過（序號不同）的留著 */
	private synchronized void dropRecorded(Map<String, Long> done) {
		Set<String> ids = certPushIds();
		ids.removeIf(id -> done.containsKey(id) && Objects.equals(done.get(id), certRenewals.get(id)));
		saveCertPushIds(ids);
		certRenewals.keySet().retainAll(ids);
	}

	private Set<String> certPushIds() {
		return Arrays.stream(StrUtil.nullToEmpty(settingService.get(CERT_PUSH_IDS)).split(",")).filter(id -> !id.isBlank())
				.collect(Collectors.toCollection(LinkedHashSet::new));
	}

	private void saveCertPushIds(Collection<String> ids) {
		if (ids.isEmpty()) {
			settingService.applyChanges(Map.of(), Set.of(CERT_PUSH_PENDING, CERT_PUSH_IDS));
			certPushFailure = null;
		} else {
			settingService.applyChanges(Map.of(CERT_PUSH_PENDING, "true", CERT_PUSH_IDS, String.join(",", ids)), Set.of());
		}
	}

	/**
	 * findById 回 null 之後，再確認資料列真的不在。計數讀不出來時也是回 0，所以先數一筆一定存在的（清單自己那一列）；
	 * 數不到就是無法確認，不可以當成已刪除。
	 */
	private boolean isCertDeleted(String certId) {
		Long known = sqlHelper.findCountByQuery(new ConditionAndWrapper().eq("key", CERT_PUSH_IDS), Setting.class);
		if (known == null || known < 1) {
			return false;
		}
		Long rows = sqlHelper.findCountByQuery(new ConditionAndWrapper().eq("id", certId), Cert.class);
		return rows != null && rows == 0;
	}

	/** 每張憑證的 pem 與 key 都在封包裡，內容也是現在的；路徑在兩個憑證目錄以外的送不過去，不算完整 */
	private boolean hasCurrentFiles(AsycPack pack, List<Cert> certs) {
		Set<Path> acme = new HashSet<>();
		Set<Path> uploaded = new HashSet<>();
		for (Cert cert : certs) {
			for (String name : Arrays.asList(cert.getPem(), cert.getKey())) {
				if (StrUtil.isBlank(name)) {
					return false;
				}
				Path file = Path.of(name).toAbsolutePath().normalize();
				if (file.startsWith(homePath(ACME_DIR))) {
					acme.add(file);
				} else if (file.startsWith(homePath(CERT_DIR))) {
					uploaded.add(file);
				} else {
					return false;
				}
			}
		}
		return zipHasCurrent(pack.getAcmeZip(), ACME_DIR, acme) && zipHasCurrent(pack.getCertZip(), CERT_DIR, uploaded);
	}

	/**
	 * 送出封包，最多等 {@link #certPushWaitMs}；沒有等到回 null。推送本身沒有讀取逾時，備機途中斷電會永遠等下去，
	 * 連帶憑證申請一直鎖住，所以要限時。
	 */
	AsycPushResult sendInTime(Remote peer, String json, Map<String, String> extra) {
		return sendInTime(peer, json, extra, certPushWaitMs);
	}

	/** 同上，最多等 waitMs */
	AsycPushResult sendInTime(Remote peer, String json, Map<String, String> extra, long waitMs) {
		// adminName 是既有的表單欄位，接收端沒有用到；這裡不是哪個管理者按的，留空
		try {
			return callInTime("ha-cert-push", waitMs, () -> remoteController.pushAsycPackResult(peer, json, "", extra));
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			return null;
		} catch (ExecutionException | TimeoutException e) {
			return null;
		}
	}

	/**
	 * 在另一個執行緒做 work，最多等 waitMs，給自己沒有逾時的網路呼叫用；work 丟的例外包在 ExecutionException 裡。
	 * 逾時後那個執行緒會留到 work 結束，是 daemon，不會擋住程式結束。
	 */
	public static <T> T callInTime(String threadName, long waitMs, Callable<T> work)
			throws InterruptedException, ExecutionException, TimeoutException {
		FutureTask<T> task = new FutureTask<>(work);
		Thread thread = new Thread(task, threadName);
		thread.setDaemon(true);
		thread.start();
		return task.get(waitMs, TimeUnit.MILLISECONDS);
	}

	/** 備機確認了收到、換掉檔案並套用成功時回 null，否則是哪裡沒有確認；對方給的文字不印 */
	private static String certPushProblem(AsycPushResult result, String syncId) {
		if (result == null) {
			return "no reply";
		}
		if (!result.ok()) {
			return "not delivered or rejected";
		}
		if (!syncId.equals(result.syncId()) || !List.of(CERT).equals(result.categories())) {
			return "the receipt does not match";
		}
		if (!Boolean.TRUE.equals(result.filesOk())) {
			return "certificate files not replaced";
		}
		return result.apply() != null && result.apply().ok() ? null : "configuration not applied";
	}

	/** 來源端：憑證目錄都打包進去了。目錄存在卻沒有壓縮檔是打包失敗，對方沒有東西可比，回相符也不能相信 */
	public boolean certFilesPacked(AsycPack pack) {
		return (pack.getAcmeZip() != null || !Files.exists(Path.of(homeConfig.home + ".acme.sh")))
				&& (pack.getCertZip() != null || !Files.exists(Path.of(homeConfig.home + "cert")));
	}

	/** 封包裡的憑證檔是不是都已經換到這一台；封包沒有帶的那個目錄不比。只讀取，不建立目錄 */
	public boolean certFilesMatch(AsycPack pack) {
		return zipMatches(pack.getAcmeZip(), ACME_DIR) && zipMatches(pack.getCertZip(), CERT_DIR);
	}

	private boolean zipMatches(String base64, String dir) {
		return base64 == null || everyZipFile(base64, dir, HaSyncService::sameAsDisk);
	}

	private static boolean sameAsDisk(Path file, InputStream content) throws IOException, NoSuchAlgorithmException {
		return Files.isRegularFile(file) && Arrays.equals(sha256(content), sha256(file));
	}

	/** wanted 每一個都在壓縮檔裡，內容也和這一台現在的檔案相同；其他檔案不比，也不讀進記憶體 */
	private boolean zipHasCurrent(String base64, String dir, Set<Path> wanted) {
		if (wanted.isEmpty()) {
			return true;
		}
		Set<Path> found = new HashSet<>();
		return base64 != null && everyZipFile(base64, dir, (file, content) -> {
			if (!wanted.contains(file)) {
				return true;
			}
			found.add(file);
			return sameAsDisk(file, content);
		}) && found.equals(wanted);
	}

	/**
	 * 壓縮檔完整，而且裡面每個檔案都通過 check；目錄項不看，解開後會跑到目錄外的不通過。
	 * 格式與字元集同 CertService：項目名稱是目錄內的相對路徑，目錄項以 / 結尾。
	 */
	private boolean everyZipFile(String base64, String dir, ZipFileCheck check) {
		try {
			byte[] bytes = Base64.decode(base64);
			Path base = homePath(dir);
			int count = 0;
			try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(bytes), CharsetUtil.defaultCharset())) {
				for (ZipEntry entry = zip.getNextEntry(); entry != null; entry = zip.getNextEntry()) {
					count++;
					if (entry.isDirectory()) {
						continue;
					}
					Path file = base.resolve(entry.getName()).normalize();
					if (!file.startsWith(base) || !check.test(file, zip)) {
						return false;
					}
				}
			}
			return count == entryCount(bytes);
		} catch (IOException | NoSuchAlgorithmException | RuntimeException e) {
			return false;
		}
	}

	private Path homePath(String dir) {
		return Path.of(homeConfig.home + dir).toAbsolutePath().normalize();
	}

	private static byte[] sha256(Path file) throws IOException, NoSuchAlgorithmException {
		try (InputStream in = Files.newInputStream(file)) {
			return sha256(in);
		}
	}

	/** 分段讀，不把整個檔案放進記憶體；讀完不關閉 in，zip 還要接著讀下一項 */
	private static byte[] sha256(InputStream in) throws IOException, NoSuchAlgorithmException {
		MessageDigest digest = MessageDigest.getInstance("SHA-256");
		byte[] buffer = new byte[8192];
		for (int read = in.read(buffer); read != -1; read = in.read(buffer)) {
			digest.update(buffer, 0, read);
		}
		return digest.digest();
	}

	/** 檔尾記錄的項目數；ZipInputStream 遇到不是 zip 或被截斷的內容不一定丟例外，要靠它發現。讀不到回 -1 */
	private static int entryCount(byte[] zip) {
		int end = zip.length - 22;
		ByteBuffer buffer = ByteBuffer.wrap(zip).order(ByteOrder.LITTLE_ENDIAN);
		return end >= 0 && buffer.getInt(end) == 0x06054b50 ? Short.toUnsignedInt(buffer.getShort(end + 10)) : -1;
	}

	private static String digest(String category, Function<Source, List<? extends BaseModel>> reader) {
		List<Source> sources = SOURCES.get(category);
		if (sources == null) {
			throw new IllegalArgumentException("unknown sync category");
		}
		StringBuilder text = new StringBuilder();
		for (Source source : sources) {
			append(text, source.type().getSimpleName());
			List<? extends BaseModel> rows = reader.apply(source);
			if (rows == null) {
				text.append("-;");
				continue;
			}
			text.append(rows.size()).append(';');
			List<BaseModel> sorted = new ArrayList<>(rows);
			sorted.sort(BY_ID);
			List<Field> fields = fields(source.type());
			for (BaseModel row : sorted) {
				append(text, encode(row, fields));
			}
		}
		return DigestUtil.sha256Hex(text.toString());
	}

	private static List<Field> fields(Class<? extends BaseModel> type) {
		return Arrays.stream(ReflectUtil.getFields(type))
				.filter(field -> !Modifier.isStatic(field.getModifiers()) && !EXCLUDED.contains(field.getName())
						&& !EXCLUDED.contains(type.getSimpleName() + "." + field.getName()))
				.sorted(Comparator.comparing(Field::getName)).toList();
	}

	/** 欄位名與值成對寫入；null 的欄位整對不寫，所以和空字串分得開 */
	private static String encode(BaseModel row, List<Field> fields) {
		// 有來源網址的名單由兩台各自依排程抓，ip 會自己變
		boolean fetched = row instanceof DenyAllow denyAllow && StrUtil.isNotBlank(denyAllow.getSourceUrl());
		StringBuilder text = new StringBuilder();
		for (Field field : fields) {
			Object value = ReflectUtil.getFieldValue(row, field);
			if (value == null || fetched && "ip".equals(field.getName())) {
				continue;
			}
			append(text, field.getName());
			append(text, value.toString());
		}
		return text.toString();
	}

	/** 前面加長度，內容含什麼字元都不會和下一段混在一起 */
	private static void append(StringBuilder text, String value) {
		text.append(value.length()).append(':').append(value);
	}

	private static Map<String, List<Source>> sources() {
		Map<String, List<Source>> sources = new LinkedHashMap<>();
		sources.put("basic", List.of(new Source(Basic.class, AsycPack::getBasicList)));
		sources.put("http", List.of(new Source(Http.class, AsycPack::getHttpList)));
		sources.put("server", List.of(new Source(Server.class, AsycPack::getServerList),
				new Source(Location.class, AsycPack::getLocationList)));
		sources.put("password", List.of(new Source(Password.class, AsycPack::getPasswordList)));
		sources.put("upstream", List.of(new Source(Upstream.class, AsycPack::getUpstreamList),
				new Source(UpstreamServer.class, AsycPack::getUpstreamServerList)));
		sources.put("stream", List.of(new Source(Stream.class, AsycPack::getStreamList)));
		sources.put("param", List.of(new Source(Template.class, AsycPack::getTemplateList),
				new Source(Param.class, AsycPack::getParamList)));
		sources.put("cert", List.of(new Source(Cert.class, AsycPack::getCertList),
				new Source(CertCode.class, AsycPack::getCertCodeList)));
		sources.put("denyAllow", List.of(new Source(DenyAllow.class, AsycPack::getDenyAllowList)));
		return sources;
	}
}
