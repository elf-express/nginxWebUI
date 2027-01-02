package com.cym;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

import java.io.File;
import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.model.Setting;
import com.cym.service.HaSyncService;
import com.cym.sqlhelper.config.Table;
import com.cym.sqlhelper.utils.TableUtils;
import com.cym.testsupport.SqliteSqlHelper;
import com.cym.testsupport.TestMessages;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import cn.hutool.core.util.ClassUtil;
import cn.hutool.core.util.ReflectUtil;

/**
 * E-1018：{@code --project.haRelease=true} 解除這一台的主備後就結束。用真的程式另開一個行程跑，資料庫是檔案；
 * keepalived 服務由 {@link #answerRelease} 代替。
 */
class HaReleaseArgumentTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String PAIR_KEY = "0123456789abcdef".repeat(4);
	private static final String AUTH_PASS = "Ha1018ab";
	private static final String PENDING = "ha.releasePending";
	/** 和主備無關，或解除後還要用的設定 */
	private static final Map<String, String> KEPT = Map.of("lang", "zh_TW", "mail", "ops@example.com", "ha.nodeId",
			"0123456789abcdef0123456789abcdef", "ha.sessionEpoch", "e1");
	private static final Map<String, String> STANDBY = Map.ofEntries(Map.entry("ha.enabled", "true"), Map.entry("ha.role", "backup"),
			Map.entry("ha.vip", "192.0.2.100"), Map.entry("ha.peerId", ""), Map.entry("ha.peerIp", "192.0.2.12"),
			Map.entry("ha.selfIp", "192.0.2.13"), Map.entry("ha.interface", "eth1"), Map.entry("ha.routerId", "56"),
			Map.entry("ha.authPass", AUTH_PASS), Map.entry("ha.pairKey", PAIR_KEY), Map.entry("ha.peerProtocol", "http"),
			Map.entry("ha.peerPort", "8080"), Map.entry("ha.peerNodeId", "fedcba9876543210fedcba9876543210"));
	/** 啟動加上等回執的 10 秒，慢的機器也夠 */
	private static final long LIMIT_SECONDS = 90;

	private record Run(int exit, String output) {
	}

	@TempDir
	Path home;

	/** 停掉執行中的程式、刪舊 jar 只在這個判斷是 true 時做；真的跑的話會動到測試自己的行程與 target，所以只驗判斷 */
	@Test
	void releaseDoesNotReplaceTheRunningProgram() {
		assertFalse(NginxWebUI.replacesOldVersion(new String[] { "--server.port=8080", "--project.haRelease=true" }));
		assertFalse(NginxWebUI.replacesOldVersion(new String[] { "--project.findPass=true" }));
		assertFalse(NginxWebUI.replacesOldVersion(new String[] { "--project.skipKillSelf=true" }));
		assertTrue(NginxWebUI.replacesOldVersion(new String[] { "--project.haRelease=false" }));
		assertTrue(NginxWebUI.replacesOldVersion(new String[0]));
		assertTrue(NginxWebUI.replacesOldVersion(null));
	}

	@Test
	void notInAPair_exitsWithZero() throws Exception {
		createDatabase(KEPT);
		Map<String, List<String>> before = tables();
		Run run = release();
		assertEquals(0, run.exit(), run.output());
		assertEquals(KEPT, settings());
		assertEquals(before, tables());
		assertFalse(Files.exists(ha("release.req")));
	}

	@Test
	void standby_releasedAndCleared_exitsWithZero() throws Exception {
		createStandby();
		Map<String, List<String>> before = tables();
		Thread keepalived = new Thread(this::answerRelease);
		keepalived.setDaemon(true);
		keepalived.start();
		Run run;
		try {
			run = release();
		} finally {
			keepalived.interrupt();
			keepalived.join(5_000);
		}
		assertEquals(0, run.exit(), run.output());
		assertEquals(KEPT, settings(), "主備設定與授權都清掉，其他的留著");
		assertEquals(before, tables(), "帳號與 9 類資料不變");
		assertEquals(List.of(), haFiles());
		assertTrue(run.output().contains(text("haReleaseDone")), run.output());
		assertNoSecrets(run);
	}

	@Test
	void standby_noReceipt_keepsSettings_exitsWithOne_thenFinishesLater() throws Exception {
		createStandby();
		Map<String, List<String>> before = tables();
		Run run = release();
		assertEquals(1, run.exit(), run.output());
		Map<String, String> expected = new TreeMap<>(masked(STANDBY));
		expected.putAll(KEPT);
		expected.put(PENDING, JSON.readTree(Files.readString(ha("release.req"))).path("id").textValue());
		assertEquals(expected, settings(), "設定與授權都留著");
		assertEquals(before, tables());
		assertEquals(List.of("release.req"), haFiles(), "設定檔已刪，keepalived 之後會放掉");
		assertTrue(run.output().contains(text("haReleaseFailed")), run.output());
		assertNoSecrets(run);

		// keepalived 服務恢復後再執行一次
		writeReceipt();
		run = release();
		assertEquals(0, run.exit(), run.output());
		assertEquals(KEPT, settings());
		assertEquals(before, tables());
		assertEquals(List.of(), haFiles());
	}

	/** 執行到結束；網頁一開就算失敗。log 與畫面輸出都在 output */
	private Run release() throws Exception {
		int port;
		try (ServerSocket free = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
			port = free.getLocalPort();
		}
		// 測試類別不放進去：程式會掃描 com.cym 底下的類別
		String classPath = Arrays.stream(System.getProperty("java.class.path").split(File.pathSeparator))
				.filter(entry -> !entry.replace('\\', '/').replaceAll("/+$", "").endsWith("/test-classes"))
				.collect(Collectors.joining(File.pathSeparator));
		Path output = home.resolve("output.txt");
		// skipKillSelf：參數失效時不可以停掉測試自己的行程、刪掉 target 裡的 jar
		ProcessBuilder builder = new ProcessBuilder(Path.of(System.getProperty("java.home"), "bin", "java").toString(), "-Xmx256m",
				"-cp", classPath, "com.cym.NginxWebUI", "--project.skipKillSelf=true", "--spring.database.type=sqlite",
				"--project.home=" + home + "/", "--server.port=" + port, "--project.haRelease=true")
				.redirectErrorStream(true).redirectOutput(output.toFile());
		// 容器裡沒有設定語系，訊息仍要看得懂
		builder.environment().put("LC_ALL", "C");
		Process process = builder.start();
		try {
			long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(LIMIT_SECONDS);
			while (!process.waitFor(50, TimeUnit.MILLISECONDS)) {
				if (isListening(port)) {
					fail("不可以啟動網頁");
				}
				assertTrue(System.nanoTime() < end, "沒有結束");
			}
			return new Run(process.exitValue(), Files.readString(output, UTF_8));
		} finally {
			process.destroyForcibly().waitFor(10, TimeUnit.SECONDS);
		}
	}

	private static boolean isListening(int port) {
		try (Socket socket = new Socket()) {
			socket.connect(new InetSocketAddress(InetAddress.getLoopbackAddress(), port), 200);
			return true;
		} catch (IOException e) {
			return false;
		}
	}

	private void createStandby() throws Exception {
		Map<String, String> settings = new LinkedHashMap<>(KEPT);
		settings.putAll(STANDBY);
		createDatabase(settings);
		Files.createDirectories(home.resolve("ha"));
		Files.writeString(ha("keepalived.conf"), "conf");
	}

	/** 每張表各一筆資料，字串欄位都有值 */
	private void createDatabase(Map<String, String> settings) throws Exception {
		Class<?>[] types = ClassUtil.scanPackage("com.cym.model").stream().filter(type -> type.isAnnotationPresent(Table.class))
				.toArray(Class<?>[]::new);
		try (SqliteSqlHelper sql = new SqliteSqlHelper(types)) {
			TableUtils tableUtils = (TableUtils) ReflectUtil.getFieldValue(sql, "tableUtils");
			for (Class<?> type : types) {
				if (type == Setting.class) {
					continue;
				}
				Object row = ReflectUtil.newInstance(type);
				for (Field field : ReflectUtil.getFields(type)) {
					// 常數（例如 AsBlockIntent.STATUS_*）不能改
					if (field.getType() == String.class && !Modifier.isStatic(field.getModifiers()) && !"id".equals(field.getName())) {
						ReflectUtil.setFieldValue(row, field, "kept");
					}
				}
				sql.insertOrUpdate(row);
				// initTable 會用另一個編號產生器插入一筆探測列，同一毫秒會和上面那一列的編號相同，所以隔開
				Thread.sleep(2);
				// 啟動時會替沒有值的欄位補預設值，先補好才能比對
				tableUtils.initTable(type);
			}
			for (Map.Entry<String, String> entry : settings.entrySet()) {
				Setting setting = new Setting();
				setting.setKey(entry.getKey());
				setting.setValue(entry.getValue());
				sql.insertOrUpdate(setting);
			}
			try (Connection connection = ((javax.sql.DataSource) ReflectUtil.getFieldValue(sql, "dataSource")).getConnection();
					Statement statement = connection.createStatement()) {
				statement.execute("VACUUM INTO '" + home.resolve("sqlite.db") + "'");
			}
		}
	}

	/** setting 以外每一張表的內容 */
	private Map<String, List<String>> tables() throws SQLException {
		Map<String, List<String>> tables = new TreeMap<>();
		try (Connection connection = open(); Statement statement = connection.createStatement()) {
			List<String> names = new ArrayList<>();
			try (ResultSet rows = statement.executeQuery("SELECT name FROM sqlite_master WHERE type = 'table'")) {
				while (rows.next()) {
					names.add(rows.getString(1));
				}
			}
			for (String name : names) {
				if (!"setting".equals(name)) {
					tables.put(name, rows(statement, name));
				}
			}
		}
		assertTrue(tables.containsKey("admin"));
		assertTrue(tables.size() > HaSyncService.CATEGORIES.size());
		tables.forEach((name, rows) -> assertFalse(rows.isEmpty(), name));
		return tables;
	}

	private static List<String> rows(Statement statement, String table) throws SQLException {
		List<String> list = new ArrayList<>();
		try (ResultSet rows = statement.executeQuery("SELECT * FROM `" + table + "` ORDER BY id")) {
			while (rows.next()) {
				Map<String, String> row = new TreeMap<>();
				for (int i = 1; i <= rows.getMetaData().getColumnCount(); i++) {
					row.put(rows.getMetaData().getColumnName(i), rows.getString(i));
				}
				list.add(row.toString());
			}
		}
		return list;
	}

	private Map<String, String> settings() throws SQLException {
		Map<String, String> settings = new TreeMap<>();
		try (Connection connection = open(); Statement statement = connection.createStatement();
				ResultSet rows = statement.executeQuery("SELECT `key`, `value` FROM `setting`")) {
			while (rows.next()) {
				settings.put(rows.getString(1), rows.getString(2));
			}
		}
		return masked(settings);
	}

	/** 測試失敗時會印出來，所以授權只留下是不是原本那一把 */
	private static Map<String, String> masked(Map<String, String> settings) {
		Map<String, String> masked = new TreeMap<>(settings);
		masked.computeIfPresent("ha.pairKey", (key, value) -> "same " + PAIR_KEY.equals(value));
		masked.computeIfPresent("ha.authPass", (key, value) -> "same " + AUTH_PASS.equals(value));
		return masked;
	}

	private Connection open() throws SQLException {
		return DriverManager.getConnection("jdbc:sqlite:" + home.resolve("sqlite.db"));
	}

	/** 代替 keepalived 服務：等設定檔刪掉才回執 VIP 已放掉 */
	private void answerRelease() {
		try {
			while (!Files.exists(ha("release.req")) || Files.exists(ha("keepalived.conf"))) {
				Thread.sleep(20);
			}
			writeReceipt();
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		} catch (IOException e) {
			throw new IllegalStateException(e);
		}
	}

	private void writeReceipt() throws IOException {
		ObjectNode receipt = (ObjectNode) JSON.readTree(Files.readString(ha("release.req")));
		receipt.put("held", false);
		Path temp = home.resolve("receipt.tmp");
		Files.writeString(temp, receipt.toString());
		Files.move(temp, ha("released.json"), StandardCopyOption.ATOMIC_MOVE);
	}

	private List<String> haFiles() throws IOException {
		try (var files = Files.list(home.resolve("ha"))) {
			return files.map(file -> file.getFileName().toString()).sorted().toList();
		}
	}

	private Path ha(String name) {
		return home.resolve("ha").resolve(name);
	}

	private static String text(String key) {
		String text = TestMessages.load().getPropertiesTW().getProperty("remoteStr." + key);
		assertNotNull(text, key);
		return text;
	}

	private static void assertNoSecrets(Run run) {
		assertFalse(run.output().contains(PAIR_KEY) || run.output().contains(AUTH_PASS), "輸出不可以有授權");
	}
}
