package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HaPortGuard;
import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.ext.HaConfig;
import com.cym.model.Setting;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;

import cn.hutool.core.util.ReflectUtil;

/** E-957：ha.* 設定的存取、keepalived.conf 的寫入與刪除、本機狀態 */
class HaServiceSettingTest {
	private static final String VIP = "192.0.2.100";
	private static final String SELF_IP = "192.0.2.12";
	private static final String PEER_IP = "192.0.2.13";
	private static final String AUTH_PASS = "Ha957abc";
	private static final String ETH0 = nic("eth0", "192.0.2.11", 24);
	private static final String ETH1 = nic("eth1", SELF_IP, 24);
	private static final HaConfig MASTER = new HaConfig("master", VIP, "7", PEER_IP, SELF_IP, "eth1", 24, 56, AUTH_PASS);

	@TempDir
	Path home;

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private int applied;
	private SettingService settings;
	private HaService service;

	@BeforeEach
	void setUp() {
		settings = new SettingService() {
			@Override
			public void applyChanges(Map<String, String> set, Set<String> remove) {
				applied++;
				super.applyChanges(set, remove);
			}
		};
		settings.sqlHelper = sql;
		service = new HaService();
		service.homeConfig = new HomeConfig();
		service.homeConfig.home = home + "/";
		service.settingService = settings;
		service.versionConfig = new VersionConfig();
		service.versionConfig.currentVersion = "9.9.9";
	}

	@Test
	void save_thenLoad_roundTrip() throws Exception {
		assertNull(service.load());

		putHost(System.currentTimeMillis(), ETH0, ETH1);
		service.save(MASTER);
		assertEquals(1, applied, "要在同一個交易寫完");
		assertEquals(Map.of("ha.enabled", "true", "ha.role", "master", "ha.vip", VIP, "ha.peerId", "7", "ha.peerIp", PEER_IP,
				"ha.selfIp", SELF_IP, "ha.interface", "eth1", "ha.routerId", "56", "ha.authPass", AUTH_PASS), stored());
		assertEquals(MASTER, service.load());

		putHost(System.currentTimeMillis(), ETH0, nic("eth2", SELF_IP, 25));
		assertEquals(new HaConfig("master", VIP, "7", PEER_IP, SELF_IP, "eth2", 25, 56, AUTH_PASS), service.load(),
				"網卡與遮罩以 host.json 為準");

		service.save(new HaConfig("backup", VIP, "7", PEER_IP, SELF_IP, "eth2", 25, 56, AUTH_PASS));
		assertEquals("", settings.get("ha.peerId"));
		assertEquals(new HaConfig("backup", VIP, "", PEER_IP, SELF_IP, "eth2", 25, 56, AUTH_PASS), service.load());

		settings.set("ha.enabled", "false");
		assertNull(service.load());
	}

	/** E-1018：寫入備機設定後立刻關閉對外的連接埠，解除後立刻開放，不等排程 */
	@Test
	void saveAndClear_switchThePortAtOnce() {
		HaPortGuard guard = new HaPortGuard();
		ReflectUtil.setFieldValue(guard, "settingService", settings);
		guard.refresh();
		service.haPortGuard = guard;
		HaConfig standby = new HaConfig("backup", VIP, "", PEER_IP, SELF_IP, "eth1", 24, 56, AUTH_PASS);

		service.save(standby);
		assertEquals(HaPortGuard.Verdict.DROP, guard.check("192.0.2.99", "/"));
		service.clear();
		assertEquals(HaPortGuard.Verdict.OPEN, guard.check("192.0.2.99", "/"));

		service.save(MASTER);
		assertEquals(HaPortGuard.Verdict.OPEN, guard.check("192.0.2.99", "/"));
	}

	/** 設定已經寫進資料庫：重讀失敗不可以讓啟用或解除看起來失敗，之後由排程補上 */
	@Test
	void portRefreshFailure_doesNotFailTheSave() {
		service.haPortGuard = new HaPortGuard() {
			@Override
			public void refresh() {
				throw new IllegalStateException("db-secret-in-message");
			}
		};

		try (LogCapture log = LogCapture.attach(HaService.class)) {
			service.save(MASTER);
			assertEquals("true", settings.get("ha.enabled"));
			service.clear();
			assertNull(settings.get("ha.enabled"));
			assertEquals(Collections.nCopies(2, "cannot refresh the standby port (IllegalStateException)"), log.messages());
		}
	}

	@Test
	void load_noHostJson_keepsEnabledAndRole() throws Exception {
		service.save(MASTER);
		assertEquals(new HaConfig("master", VIP, "7", PEER_IP, SELF_IP, null, null, 56, AUTH_PASS), service.load());

		putHost(1, ETH0, ETH1);
		assertEquals(MASTER, service.load(), "過期的 host.json 仍可用來推出網卡");

		settings.set("ha.routerId", "x");
		assertEquals(0, service.load().routerId());
		settings.remove("ha.routerId");
		assertEquals(0, service.load().routerId());
		assertThrows(IllegalArgumentException.class, () -> service.writeConf(service.load()));

		settings.remove("ha.selfIp");
		HaConfig noSelfIp = service.load();
		assertEquals("master", noSelfIp.role());
		assertNull(noSelfIp.iface(), "不可拿別張同網段的網卡代替");
		assertNull(noSelfIp.prefix());
	}

	@Test
	void removeConf_missingFile_ok() throws Exception {
		service.removeConf();
		HaConfig invalid = new HaConfig("master", VIP, "7", PEER_IP, SELF_IP, null, null, 56, AUTH_PASS);
		assertThrows(IllegalArgumentException.class, () -> service.writeConf(invalid));
		assertEquals(List.of(), names(home));

		// 既有的檔案是一般權限，換成新的之後也要收緊
		put("keepalived.conf", "old");
		Path conf = home.resolve("ha").resolve("keepalived.conf");
		assertThrows(IllegalArgumentException.class, () -> service.writeConf(invalid));
		assertEquals("old", Files.readString(conf));
		service.writeConf(MASTER);
		assertEquals(service.buildConf(MASTER), Files.readString(conf));
		assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(conf)));
		assertEquals(List.of("keepalived.conf"), names(home.resolve("ha")));

		service.removeConf();
		assertEquals(List.of(), names(home.resolve("ha")));

		// 有內容的資料夾換不掉也刪不掉，呼叫端要知道失敗
		Files.createDirectories(conf.resolve("child"));
		assertThrows(IOException.class, () -> service.writeConf(MASTER));
		assertThrows(IOException.class, () -> service.removeConf());
		assertEquals(List.of("keepalived.conf"), names(home.resolve("ha")));
	}

	@Test
	void localStatus_notEnabled_hasMailMissing() throws Exception {
		putHost(System.currentTimeMillis(), ETH1);
		put("state.json", "{\"time\":1790000000000,\"state\":\"MASTER\"}\n");
		Map<String, Object> expected = new HashMap<>();
		for (String key : List.of("role", "vip", "peerId", "peerIp", "selfIp", "state", "hostFresh", "vipHere")) {
			expected.put(key, null);
		}
		expected.put("enabled", false);
		expected.put("mailMissing", true);
		expected.put("version", "9.9.9");
		expected.put("releasePending", false);
		assertEquals(expected, service.localStatus());

		settings.set("mail", " ");
		assertEquals(expected, service.localStatus());

		settings.set("mail", "a@example.com");
		expected.put("mailMissing", false);
		assertEquals(expected, service.localStatus());
	}

	@Test
	void clear_removesEveryKey() {
		service.save(MASTER);
		Map<String, String> others = Map.of("ha.sync.7.http", "a", "ha.sync.self.cert", "b", "ha.nodeId", "c", "mail", "a@example.com");
		others.forEach(settings::set);
		settings.set("ha.peerNodeId", "d");
		settings.set("ha.rekey", "SENT:e");
		settings.set("ha.firstSync", "true");
		applied = 0;

		service.clear();
		assertEquals(1, applied);
		assertEquals(others, stored());
		assertNull(service.load());
	}

	@Test
	void localStatus_staleHost_vipHereFalse() throws Exception {
		service.save(MASTER);
		put("state.json", "{\"time\":1790000000000,\"state\":\"MASTER\"}\n");
		putHost(System.currentTimeMillis(), ETH0, ETH1);
		// 逐鍵相符：多出 authPass 或 routerId 也會失敗
		Map<String, Object> expected = new HashMap<>(Map.of("enabled", true, "role", "master", "vip", VIP, "peerId", "7",
				"peerIp", PEER_IP, "selfIp", SELF_IP, "mailMissing", true, "state", "MASTER", "hostFresh", true, "vipHere", true));
		expected.put("version", "9.9.9");
		expected.put("releasePending", false);
		assertEquals(expected, service.localStatus());

		putHost(System.currentTimeMillis() - 60_000, ETH0, ETH1);
		expected.put("hostFresh", false);
		expected.put("vipHere", false);
		assertEquals(expected, service.localStatus());

		putHost(System.currentTimeMillis(), ETH0, ETH1);
		put("state.json", "{\"time\":1790000000000,\"state\":\"BACKUP\"}\n");
		expected.put("hostFresh", true);
		expected.put("state", "BACKUP");
		assertEquals(expected, service.localStatus());

		Files.delete(home.resolve("ha").resolve("host.json"));
		Files.delete(home.resolve("ha").resolve("state.json"));
		expected.put("hostFresh", false);
		expected.put("state", null);
		assertEquals(expected, service.localStatus());
	}

	private Map<String, String> stored() {
		Map<String, String> values = new TreeMap<>();
		sql.findAll(Setting.class).forEach(row -> values.put(row.getKey(), row.getValue()));
		return values;
	}

	private void putHost(long time, String... nics) throws IOException {
		put("host.json", "{\"time\":" + time + ",\"interfaces\":[" + String.join(",", nics) + "]}\n");
	}

	private void put(String name, String content) throws IOException {
		Files.createDirectories(home.resolve("ha"));
		Files.writeString(home.resolve("ha").resolve(name), content);
	}

	private static String nic(String name, String address, int prefix) {
		return "{\"name\":\"" + name + "\",\"address\":\"" + address + "\",\"prefix\":" + prefix + "}";
	}

	private static List<String> names(Path dir) throws IOException {
		try (Stream<Path> files = Files.list(dir)) {
			return files.map(p -> p.getFileName().toString()).sorted().toList();
		}
	}
}
