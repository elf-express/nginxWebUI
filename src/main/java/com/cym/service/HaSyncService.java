package com.cym.service;

import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.ext.AsycPack;
import com.cym.model.Basic;
import com.cym.model.Cert;
import com.cym.model.CertCode;
import com.cym.model.DenyAllow;
import com.cym.model.Http;
import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Password;
import com.cym.model.Server;
import com.cym.model.Stream;
import com.cym.model.Template;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.sqlhelper.bean.BaseModel;
import com.cym.sqlhelper.utils.SqlHelper;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.crypto.digest.DigestUtil;

/** 主備同步：每一類同步項目的資料指紋，以及上次同步的基準，用來判斷同步之後有沒有再改過（E-959） */
@Component
public class HaSyncService {
	/** 一張表，以及它在封包裡對應的清單 */
	private record Source(Class<? extends BaseModel> type, Function<AsycPack, List<? extends BaseModel>> rows) {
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

	@Inject
	SqlHelper sqlHelper;
	@Inject
	SettingService settingService;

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

	/** 封包裡各類的指紋；和打包當下的資料庫相同。封包沒有帶的類別不會和任何資料庫的指紋相同 */
	public Map<String, String> fingerprints(AsycPack pack, List<String> categories) {
		Map<String, String> values = new LinkedHashMap<>();
		for (String category : categories) {
			values.put(category, digest(category, source -> source.rows().apply(pack)));
		}
		return values;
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

	/** 本機同步給一個節點、對方確認後，記下這次各類的基準；snapshot 是打包當下的指紋 */
	public void commitSource(String remoteId, String syncId, Map<String, String> snapshot) {
		commit(remoteId, syncId, snapshot);
	}

	/** 別人同步進本機、寫入完成後，記下這次各類的基準；指紋取自現在的資料庫，因為匯入會改寫部分欄位 */
	public void commitSelf(String syncId, List<String> categories) {
		Map<String, String> values = new LinkedHashMap<>();
		for (String category : categories) {
			values.put(category, fingerprint(category));
		}
		commit(SELF, syncId, values);
	}

	/** 在同一個交易寫入，不會只記一半 */
	private void commit(String owner, String syncId, Map<String, String> fingerprints) {
		Map<String, String> settings = new LinkedHashMap<>();
		fingerprints.forEach((category, value) -> settings.put(BASELINE + owner + "." + category, syncId + ":" + value));
		settingService.applyChanges(settings, Set.of());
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
