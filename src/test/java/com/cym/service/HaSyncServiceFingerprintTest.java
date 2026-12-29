package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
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
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PemFixtures;
import com.cym.testsupport.SqliteSqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** E-959：9 類同步項目的資料指紋；用真的資料庫與真的 ConfService.getAsycPack 驗證 */
class HaSyncServiceFingerprintTest {
	private static final List<String> NINE = List.of("basic", "http", "server", "password", "upstream", "stream", "param",
			"cert", "denyAllow");
	private static final Map<String, List<Class<? extends BaseModel>>> TABLES = tables();
	/** 不算進指紋的欄位；其他欄位（含之後新增的）改了都要讓指紋改變 */
	private static final Set<String> EXCLUDED = Set.of("createTime", "updateTime", "UpstreamServer.monitorStatus",
			"DenyAllow.lastFetchAt", "Server.pemStr", "Server.keyStr", "Password.pathStr");

	@TempDir
	Path home;

	private SqliteSqlHelper sql;
	private HaSyncService service;
	private ConfService confService;

	@BeforeEach
	void setUp() throws Exception {
		for (String dir : List.of("temp", "cert", ".acme.sh", "password")) {
			Files.createDirectories(home.resolve(dir));
		}
		sql = new SqliteSqlHelper(TABLES.values().stream().flatMap(List::stream).toArray(Class<?>[]::new));
		service = service(sql);

		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home + "/";
		CertService certService = new CertService();
		certService.homeConfig = homeConfig;
		confService = new ConfService();
		confService.sqlHelper = sql;
		confService.homeConfig = homeConfig;
		confService.certService = certService;
	}

	@AfterEach
	void tearDown() {
		sql.close();
	}

	@Test
	void fingerprint_rowOrder_equal() {
		InMemorySqlHelper forward = new InMemorySqlHelper();
		InMemorySqlHelper shuffled = new InMemorySqlHelper();
		for (Class<? extends BaseModel> type : allTables()) {
			List.of("1", "2", "10").forEach(id -> forward.insertOrUpdate(row(type, id)));
			List.of("10", "1", "2").forEach(id -> shuffled.insertOrUpdate(row(type, id)));
			assertEquals(List.of("1", "2", "10"), ids(forward, type));
			assertEquals(List.of("10", "1", "2"), ids(shuffled, type), "資料庫回傳的順序要真的不同");
		}

		assertEquals(database(service(forward)), database(service(shuffled)));
	}

	@Test
	void fingerprint_changedValue_differs() {
		seed();
		Map<String, String> before = database(service);
		for (String category : NINE) {
			for (Class<? extends BaseModel> type : TABLES.get(category)) {
				for (Field field : fields(type)) {
					String name = type.getSimpleName() + "." + field.getName();
					if ("id".equals(field.getName()) || excluded(type, field)) {
						continue;
					}
					Object old = change(type, "1", field.getName(), other(field, ReflectUtil.getFieldValue(sql.findById("1", type), field)));
					assertEquals(Set.of(category), changedSince(before), name);
					change(type, "1", field.getName(), old);
				}

				BaseModel row = sql.findById("2", type);
				sql.deleteById("2", type);
				assertEquals(Set.of(category), changedSince(before), type.getSimpleName() + " 少一列");
				row.setId("3");
				sql.insertAll(List.of(row));
				assertEquals(Set.of(category), changedSince(before), type.getSimpleName() + ".id");
				sql.deleteById("3", type);
				row.setId("2");
				sql.insertAll(List.of(row));
			}
		}
		assertEquals(before, database(service), "全部改回來要和原本相同");

		// 欄位、列、表的邊界與 null 都不可混淆
		assertNotEquals(basics(basic("1", "ab", "c")), basics(basic("1", "a", "bc")));
		assertNotEquals(basics(basic("1", "a", null)), basics(basic("1", null, "a")));
		assertNotEquals(basics(basic("1", "a", null)), basics(basic("1", "a", "")));
		assertNotEquals(basics(basic("1", "a", null)), basics(basic("1", "a", "null")));
		assertNotEquals(basics(basic("1", "a", "x"), basic("2", "a", "y")), basics(basic("1", "a", "y"), basic("2", "a", "x")));
		Template template = new Template();
		template.setId("1");
		template.setName("a");
		Param param = new Param();
		param.setId("1");
		param.setName("a");
		assertNotEquals(params(List.of(template), List.of()), params(List.of(), List.of(param)));
	}

	@Test
	void fingerprint_ignoresExcludedFields() {
		seed();
		Map<String, String> before = database(service);
		for (Class<? extends BaseModel> type : allTables()) {
			change(type, "1", "createTime", 11L);
			assertEquals(before, database(service), type.getSimpleName() + ".createTime");
			change(type, "1", "updateTime", 12L);
			assertEquals(before, database(service), type.getSimpleName() + ".updateTime");
		}
		change(UpstreamServer.class, "1", "monitorStatus", 0);
		assertEquals(before, database(service), "UpstreamServer.monitorStatus");
		for (String id : List.of("1", "2")) {
			change(DenyAllow.class, id, "lastFetchAt", 13L);
			assertEquals(before, database(service), "DenyAllow.lastFetchAt");
		}
	}

	@Test
	void fingerprint_sourceUrl_ignoresIp() {
		seed();
		String before = service.fingerprint("denyAllow");

		change(DenyAllow.class, "2", "ip", "192.0.2.2");
		assertEquals(before, service.fingerprint("denyAllow"), "有來源網址的 ip 由排程自己抓");
		change(DenyAllow.class, "2", "ip", null);
		assertEquals(before, service.fingerprint("denyAllow"));

		change(DenyAllow.class, "2", "sourceUrl", "https://example.com/other.txt");
		String otherUrl = service.fingerprint("denyAllow");
		assertNotEquals(before, otherUrl, "來源網址本身要算");

		change(DenyAllow.class, "1", "ip", "192.0.2.1");
		String manual = service.fingerprint("denyAllow");
		assertNotEquals(otherUrl, manual, "沒有來源網址的 ip 是手動填的");

		// 空白的來源網址不會去抓，ip 一樣是手動填的
		change(DenyAllow.class, "1", "sourceUrl", " ");
		String blankUrl = service.fingerprint("denyAllow");
		change(DenyAllow.class, "1", "ip", "192.0.2.3");
		assertNotEquals(blankUrl, service.fingerprint("denyAllow"));
	}

	@Test
	void fingerprint_ignoresFileContent() throws Exception {
		seed();
		usePaths();
		putFiles(PemFixtures.certificatePem(), PemFixtures.privateKeyPem(), "one");
		AsycPack one = confService.getAsycPack(new String[] { "all" });
		putFiles(PemFixtures.cert(), PemFixtures.privateKeyPem().replace("AAAA", "BBBB"), "two");
		AsycPack two = confService.getAsycPack(new String[] { "all" });

		// 先確定兩個封包帶的檔案內容真的不同
		assertDifferent(first(one.getServerList()).getPemStr(), first(two.getServerList()).getPemStr());
		assertDifferent(first(one.getServerList()).getKeyStr(), first(two.getServerList()).getKeyStr());
		assertDifferent(first(one.getPasswordList()).getPathStr(), first(two.getPasswordList()).getPathStr());
		assertDifferent(one.getAcmeZip(), two.getAcmeZip());
		assertDifferent(one.getCertZip(), two.getCertZip());
		assertEquals(service.fingerprints(one, NINE), service.fingerprints(two, NINE));

		// 接收端匯入時會把這三個暫存欄位一起寫進資料表
		Map<String, String> before = database(service);
		change(Server.class, "1", "pemStr", "changed");
		change(Server.class, "1", "keyStr", "changed");
		change(Password.class, "1", "pathStr", "changed");
		assertEquals(before, database(service));
	}

	@Test
	void fingerprint_certRenew_differs() {
		seed();
		Map<String, String> before = database(service);

		change(Cert.class, "1", "makeTime", 1_790_000_000_000L);

		assertEquals(Set.of("cert"), changedSince(before));
	}

	@Test
	void fingerprints_packEqualsDatabase() throws Exception {
		assertEquals(NINE, HaSyncService.CATEGORIES);
		assertEquals(NINE, HaSyncService.expand(new String[] { "all" }));
		assertEquals(NINE, HaSyncService.expand(new String[] { "cert", "all" }));
		assertEquals(List.of("basic", "cert"), HaSyncService.expand(new String[] { "cert", "basic", "cert", "nope" }));
		assertEquals(List.of(), HaSyncService.expand(new String[0]));
		assertEquals(List.of(), HaSyncService.expand(null));
		assertThrows(IllegalArgumentException.class, () -> service.fingerprint("nope"));

		// 空的表和封包裡沒有這一類要分得開
		assertEquals(database(service), service.fingerprints(confService.getAsycPack(new String[] { "all" }), NINE));
		assertNotEquals(service.fingerprint("basic"), service.fingerprints(new AsycPack(), List.of("basic")).get("basic"));

		seed();
		usePaths();
		putFiles(PemFixtures.certificatePem(), PemFixtures.privateKeyPem(), "one");
		AsycPack pack = confService.getAsycPack(new String[] { "all" });
		assertNotNull(first(pack.getServerList()).getPemStr(), "封包要帶檔案內容，才驗得到它沒有算進指紋");
		assertNotNull(first(pack.getPasswordList()).getPathStr());

		Map<String, String> packed = service.fingerprints(pack, NINE);
		assertEquals(NINE, new ArrayList<>(packed.keySet()));
		assertEquals(database(service), packed);
		assertEquals(9, new HashSet<>(packed.values()).size(), "每一類各有自己的值");
		packed.values().forEach(value -> assertTrue(value.matches("[0-9a-f]{64}"), value));

		// AsycPack 之後多一個清單而指紋沒跟上時，兩台會誤報一致：逐一清空，剛好要有一類改變
		List<String> lists = new ArrayList<>();
		for (Field field : fields(AsycPack.class)) {
			if (!List.class.isAssignableFrom(field.getType())) {
				continue;
			}
			lists.add(field.getName());
			Object rows = ReflectUtil.getFieldValue(pack, field);
			ReflectUtil.setFieldValue(pack, field, List.of());
			Set<String> changed = differing(packed, service.fingerprints(pack, NINE));
			assertEquals(1, changed.size(), "AsycPack." + field.getName() + " 要剛好算進一類，實際：" + changed);
			ReflectUtil.setFieldValue(pack, field, rows);
		}
		assertEquals(allTables().size(), lists.size(), "TABLES 要和 AsycPack 的清單一致：" + lists);
		assertEquals(packed, service.fingerprints(pack, NINE), "清單都放回來了");

		AsycPack partial = confService.getAsycPack(new String[] { "param", "upstream" });
		assertEquals(Map.of("param", packed.get("param"), "upstream", packed.get("upstream")),
				service.fingerprints(partial, List.of("param", "upstream")));

		// 打包後才改的資料不影響快照的指紋
		change(CertCode.class, "1", "value", "changed");
		assertEquals(packed, service.fingerprints(pack, NINE));
		assertEquals(Set.of("cert"), changedSince(packed));
	}

	private static Map<String, List<Class<? extends BaseModel>>> tables() {
		Map<String, List<Class<? extends BaseModel>>> tables = new LinkedHashMap<>();
		tables.put("basic", List.of(Basic.class));
		tables.put("http", List.of(Http.class));
		tables.put("server", List.of(Server.class, Location.class));
		tables.put("password", List.of(Password.class));
		tables.put("upstream", List.of(Upstream.class, UpstreamServer.class));
		tables.put("stream", List.of(Stream.class));
		tables.put("param", List.of(Template.class, Param.class));
		tables.put("cert", List.of(Cert.class, CertCode.class));
		tables.put("denyAllow", List.of(DenyAllow.class));
		return tables;
	}

	private static List<Class<? extends BaseModel>> allTables() {
		List<Class<? extends BaseModel>> all = new ArrayList<>();
		TABLES.values().forEach(all::addAll);
		return all;
	}

	private static HaSyncService service(SqlHelper sqlHelper) {
		HaSyncService service = new HaSyncService();
		service.sqlHelper = sqlHelper;
		return service;
	}

	/** 每張表各兩列、所有欄位都有值；只有 DenyAllow 的第 1 列沒有來源網址 */
	private void seed() {
		for (Class<? extends BaseModel> type : allTables()) {
			sql.insertAll(List.of(row(type, "1"), row(type, "2")));
		}
		change(DenyAllow.class, "1", "sourceUrl", null);
	}

	private static BaseModel row(Class<? extends BaseModel> type, String id) {
		BaseModel row = ReflectUtil.newInstance(type);
		for (Field field : fields(type)) {
			Object value;
			if (field.getType() == String.class) {
				value = field.getName() + id;
			} else if (field.getType() == Integer.class) {
				value = Integer.valueOf(id);
			} else if (field.getType() == Long.class) {
				value = Long.valueOf(id);
			} else if (field.getType() == Boolean.class) {
				value = true;
			} else {
				throw new IllegalStateException("沒有處理的型別：" + field);
			}
			ReflectUtil.setFieldValue(row, field, value);
		}
		row.setId(id);
		return row;
	}

	private static Object other(Field field, Object value) {
		if (field.getType() == Integer.class) {
			return (Integer) value + 1;
		}
		if (field.getType() == Long.class) {
			return (Long) value + 1;
		}
		if (field.getType() == Boolean.class) {
			return !(Boolean) value;
		}
		return value + "x";
	}

	private static List<Field> fields(Class<?> type) {
		return Arrays.stream(ReflectUtil.getFields(type)).filter(field -> !Modifier.isStatic(field.getModifiers())).toList();
	}

	private static boolean excluded(Class<?> type, Field field) {
		return EXCLUDED.contains(field.getName()) || EXCLUDED.contains(type.getSimpleName() + "." + field.getName());
	}

	/** 改資料庫裡的一欄，其他欄位（含時間）不動；回傳原本的值 */
	private Object change(Class<? extends BaseModel> type, String id, String field, Object value) {
		BaseModel row = sql.findById(id, type);
		Object old = ReflectUtil.getFieldValue(row, field);
		assertNotEquals(old, value, "要真的改到 " + type.getSimpleName() + "." + field);
		ReflectUtil.setFieldValue(row, field, value);
		sql.updateAllColumnById(row);
		assertEquals(value, ReflectUtil.getFieldValue(sql.findById(id, type), field));
		return old;
	}

	private static Map<String, String> database(HaSyncService service) {
		Map<String, String> values = new LinkedHashMap<>();
		NINE.forEach(category -> values.put(category, service.fingerprint(category)));
		return values;
	}

	private Set<String> changedSince(Map<String, String> before) {
		return differing(before, database(service));
	}

	private static Set<String> differing(Map<String, String> before, Map<String, String> after) {
		Set<String> changed = new HashSet<>();
		after.forEach((category, value) -> {
			if (!value.equals(before.get(category))) {
				changed.add(category);
			}
		});
		return changed;
	}

	private static List<String> ids(SqlHelper helper, Class<? extends BaseModel> type) {
		List<String> ids = new ArrayList<>();
		for (BaseModel row : helper.findAll(type)) {
			ids.add(row.getId());
		}
		return ids;
	}

	private static Basic basic(String id, String name, String value) {
		Basic basic = new Basic(name, value, 1L);
		basic.setId(id);
		return basic;
	}

	private String basics(Basic... rows) {
		AsycPack pack = new AsycPack();
		pack.setBasicList(List.of(rows));
		return service.fingerprints(pack, List.of("basic")).get("basic");
	}

	private String params(List<Template> templates, List<Param> params) {
		AsycPack pack = new AsycPack();
		pack.setTemplateList(templates);
		pack.setParamList(params);
		return service.fingerprints(pack, List.of("param")).get("param");
	}

	/** 讓第 1 列的路徑指到真的檔案 */
	private void usePaths() {
		change(Server.class, "1", "pem", home.resolve("cert/a.pem").toString());
		change(Server.class, "1", "key", home.resolve("cert/a.key").toString());
		change(Password.class, "1", "path", home.resolve("password/a").toString());
	}

	private void putFiles(String pem, String key, String text) throws IOException {
		Files.writeString(home.resolve("cert/a.pem"), pem);
		Files.writeString(home.resolve("cert/a.key"), key);
		Files.writeString(home.resolve("password/a"), text);
		Files.writeString(home.resolve(".acme.sh/account.conf"), text);
	}

	private static <T extends BaseModel> T first(List<T> rows) {
		return rows.stream().filter(row -> "1".equals(row.getId())).findFirst().orElseThrow();
	}

	private static void assertDifferent(String one, String two) {
		assertNotNull(one);
		assertNotNull(two);
		assertNotEquals(one, two);
	}
}
