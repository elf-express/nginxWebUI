package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.sqlhelper.utils.ConditionAndWrapper;

import cn.hutool.json.JSONException;

/** E-659：反向代理存檔與設定檔匯入中途失敗時全部復原；用真的資料庫驗證 */
class ServerServiceTxTest {
	private static final String NOT_ARRAY = "{\"a\":1}";
	private static final List<String> TABLES = List.of("server", "location", "param");

	private WafDatabaseFixture db;
	private ServerService service;

	@BeforeEach
	void setUp() throws Exception {
		db = WafDatabaseFixture.open();
		db.tableUtils.initTable(Server.class);
		db.tableUtils.initTable(Location.class);
		db.tableUtils.initTable(Param.class);
		service = new ServerService();
		service.sqlHelper = db.sqlHelper;
	}

	@AfterEach
	void tearDown() {
		db.close();
	}

	@Test
	void failedHttpUpdateKeepsOldData() throws Exception {
		String id = seedHttp();
		reject("param", "name", "BAD");
		List<List<Map<String, Object>>> before = snapshot();

		assertThrows(RuntimeException.class,
				() -> service.addOver(server(id, 0, "after"), params("X-New"), locations(location("/new", params("BAD")))));

		assertEquals(before, snapshot());
	}

	@Test
	void failedHttpInsertLeavesNothing() throws Exception {
		reject("param", "name", "BAD");

		assertThrows(RuntimeException.class,
				() -> service.addOver(server(null, 0, "first"), params("X-Bad"), locations(location("/bad", params("BAD")))));

		assertEmpty();

		// 限制還在，換合格的內容新增，只會有新的這一份
		service.addOver(server(null, 0, "second"), params("X-New"), locations(location("/new", params("L-New"))));

		assertEquals(List.of("second"), column("server", "descr"));
		assertEquals(List.of("/new"), column("location", "path"));
		assertEquals(List.of("L-New", "X-New"), column("param", "name").stream().sorted().toList());
	}

	@Test
	void saveWorksAfterFailure() throws Exception {
		String id = seedHttp();
		reject("param", "name", "BAD");
		assertThrows(RuntimeException.class,
				() -> service.addOver(server(id, 0, "after"), params("X-New"), locations(location("/new", params("BAD")))));

		service.addOver(server(id, 0, "again"), params("X-Again"), locations(location("/ok", params("L-Ok"))));

		assertEquals(List.of("again"), column("server", "descr"));
		assertEquals(List.of("/ok"), column("location", "path"));
		assertEquals(List.of("X-Again"), serverParams(id));
		assertEquals(List.of("L-Ok"), locationParams(service.getLocationByServerId(id).get(0).getId()));
	}

	@Test
	void malformedLocationParamKeepsOldData() throws Exception {
		String id = seedHttp();
		List<List<Map<String, Object>>> before = snapshot();

		assertThrowsExactly(JSONException.class,
				() -> service.addOver(server(id, 0, "after"), params("X-New"), locations(location("/new", NOT_ARRAY))));

		assertEquals(before, snapshot());
	}

	@Test
	void failedTcpSaveKeepsOldData() throws Exception {
		Server tcp = server(null, 1, "before");
		service.addOverTcp(tcp, params("X-Old"));
		List<List<Map<String, Object>>> before = snapshot();
		assertEquals(1, before.get(0).size());
		assertEquals(1, before.get(2).size());

		assertThrowsExactly(JSONException.class, () -> service.addOverTcp(server(tcp.getId(), 1, "after"), NOT_ARRAY));

		assertEquals(before, snapshot());
	}

	@Test
	void failedSwitchToTcpKeepsLocations() throws Exception {
		String id = seedHttp();
		List<List<Map<String, Object>>> before = snapshot();

		assertThrowsExactly(JSONException.class, () -> service.addOverTcp(server(id, 1, "after"), NOT_ARRAY));

		assertEquals(before, snapshot());
		assertEquals(List.of("/old"), column("location", "path"));
		assertEquals(List.of("L-Old"), locationParams(service.getLocationByServerId(id).get(0).getId()));
	}

	@Test
	void failedImportLeavesNothing(@TempDir Path dir) throws Exception {
		reject("server", "server_name", "a.test");
		String file = conf(dir, block("a.test", "80"), block("b.test", "80"));

		assertThrows(RuntimeException.class, () -> service.importServer(file));

		assertEmpty();
	}

	@Test
	void importCanBeRetriedAfterFailure(@TempDir Path dir) throws Exception {
		reject("server", "server_name", "a.test");
		String file = conf(dir, block("a.test", "80"), block("b.test", "80"));
		assertThrows(RuntimeException.class, () -> service.importServer(file));
		allow("server");

		ServerService.ImportResult result = service.importServer(file);

		assertEquals("imported 2, duplicate 0, invalid 0", summary(result));
		assertEquals(List.of("a.test", "b.test"), importedNames());
		assertEquals(2, rows("location").size());
	}

	@Test
	void invalidServerIsSkippedNotFailed(@TempDir Path dir) throws Exception {
		String file = conf(dir, block("a.test", "80"), block("bad.test", "[zz]:80"), block("b.test", "80"));

		ServerService.ImportResult result = service.importServer(file);

		assertEquals("imported 2, duplicate 0, invalid 1", summary(result));
		assertEquals(1, result.skipped());
		assertEquals(List.of("a.test", "b.test"), importedNames());
	}

	@Test
	void successKeepsContentAndOrder(@TempDir Path dir) throws Exception {
		Server server = server(null, 0, "ordered");
		service.addOver(server, params("P1", "P2"), locations(location("/1", params("L1", "L2")), location("/2", null)));

		assertEquals(List.of("P1", "P2"), serverParams(server.getId()));
		List<Location> saved = service.getLocationByServerId(server.getId());
		assertEquals(List.of("/1", "/2"), saved.stream().map(Location::getPath).toList());
		assertEquals(List.of("L1", "L2"), locationParams(saved.get(0).getId()));
		assertEquals(List.of(), locationParams(saved.get(1).getId()));

		service.importServer(conf(dir, block("a.test", "80"), block("b.test", "80")));

		assertEquals(List.of("a.test", "b.test"), importedNames());
	}

	/** 原始資料：descr 為 before，參數 X-Old，location /old 帶參數 L-Old */
	private String seedHttp() throws SQLException {
		Server server = server(null, 0, "before");
		service.addOver(server, params("X-Old"), locations(location("/old", params("L-Old"))));
		assertEquals(1, rows("server").size());
		assertEquals(1, rows("location").size());
		assertEquals(2, rows("param").size());
		return server.getId();
	}

	private static Server server(String id, int proxyType, String descr) {
		Server server = new Server();
		server.setId(id);
		server.setProxyType(proxyType);
		server.setServerName("old.test");
		server.setListen("80");
		server.setDescr(descr);
		return server;
	}

	private static Location location(String path, String paramJson) {
		Location location = new Location();
		location.setPath(path);
		location.setType(0);
		location.setValue("http://127.0.0.1:1");
		location.setLocationParamJson(paramJson);
		return location;
	}

	/** addOver 會反轉清單，要給可修改的 */
	private static List<Location> locations(Location... locations) {
		return new ArrayList<>(Arrays.asList(locations));
	}

	private static String params(String... names) {
		return "[" + String.join(",", Arrays.stream(names).map(name -> "{\"name\":\"" + name + "\",\"value\":\"v\"}").toList()) + "]";
	}

	private static String block(String name, String listen) {
		return "server { server_name " + name + "; listen " + listen + "; location / { proxy_pass http://127.0.0.1:1; } }\n";
	}

	private static String conf(Path dir, String... blocks) throws Exception {
		return Files.writeString(dir.resolve("import.conf"), String.join("", blocks)).toString();
	}

	private static String summary(ServerService.ImportResult result) {
		return "imported " + result.imported + ", duplicate " + result.duplicate + ", invalid " + result.invalid;
	}

	/** 匯入的 server 依列表順序（seq 降冪） */
	private List<String> importedNames() {
		return service.getListByProxyType(new String[] { "0" }).stream().map(Server::getServerName)
				.filter(name -> !"old.test".equals(name)).toList();
	}

	private List<String> serverParams(String serverId) {
		return names(new ConditionAndWrapper().eq("serverId", serverId));
	}

	private List<String> locationParams(String locationId) {
		return names(new ConditionAndWrapper().eq("locationId", locationId));
	}

	private List<String> names(ConditionAndWrapper condition) {
		return db.sqlHelper.findListByQuery(condition, Param.class).stream().map(Param::getName).toList();
	}

	private List<Map<String, Object>> rows(String table) throws SQLException {
		return db.rows("SELECT * FROM " + table + " ORDER BY id");
	}

	private List<Object> column(String table, String column) throws SQLException {
		return rows(table).stream().map(row -> row.get(column)).toList();
	}

	private List<List<Map<String, Object>>> snapshot() throws SQLException {
		List<List<Map<String, Object>>> all = new ArrayList<>();
		for (String table : TABLES) {
			all.add(rows(table));
		}
		return all;
	}

	private void assertEmpty() throws SQLException {
		assertEquals(List.of(List.of(), List.of(), List.of()), snapshot());
	}

	/** 讓資料庫拒絕寫入某個值，用 allow 解除 */
	private void reject(String table, String column, String value) throws SQLException {
		db.execute(switch (db.type) {
		case "postgresql" -> "ALTER TABLE " + table + " ADD CONSTRAINT e659_reject CHECK (" + column + " IS DISTINCT FROM '" + value + "')";
		case "mysql" -> "CREATE TRIGGER e659_reject BEFORE INSERT ON " + table + " FOR EACH ROW IF NEW." + column + " = '" + value
				+ "' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'rejected'; END IF";
		default -> "CREATE TRIGGER e659_reject BEFORE INSERT ON " + table + " WHEN NEW." + column + " = '" + value
				+ "' BEGIN SELECT RAISE(ABORT, 'rejected'); END";
		});
	}

	private void allow(String table) throws SQLException {
		db.execute("postgresql".equals(db.type) ? "ALTER TABLE " + table + " DROP CONSTRAINT e659_reject" : "DROP TRIGGER e659_reject");
	}
}
