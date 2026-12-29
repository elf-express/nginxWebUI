package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.ext.HaConfig;

/** E-957：產生 keepalived.conf */
class HaServiceConfTest {
	private static final String SCRIPT = "/usr/local/bin/nwu-keepalived.sh";
	private static final String VIP = "192.0.2.100";
	private static final String MASTER_IP = "192.0.2.11";
	private static final String BACKUP_IP = "192.0.2.12";
	private static final String AUTH_PASS = "Ha957abc";
	private static final HaConfig MASTER = new HaConfig("master", VIP, "1", BACKUP_IP, MASTER_IP, "eth0", 24, 56, AUTH_PASS);
	private static final HaConfig BACKUP = new HaConfig("backup", VIP, "", MASTER_IP, BACKUP_IP, "eth0", 24, 56, AUTH_PASS);

	private final HaService service = new HaService();

	@Test
	void buildConf_master() {
		String conf = service.buildConf(MASTER);
		assertEquals(List.of("unicast_src_ip 192.0.2.11"), lines(conf, "unicast_src_ip"));
		assertEquals(List.of("192.0.2.12"), block(conf, "unicast_peer"));
		assertEquals(List.of("192.0.2.100/24 dev eth0"), block(conf, "virtual_ipaddress"));
		assertEquals(List.of("priority 150"), lines(conf, "priority"));
		assertEquals(List.of("interface eth0"), lines(conf, "interface"));
		assertEquals(List.of("virtual_router_id 56"), lines(conf, "virtual_router_id"));
		assertEquals(List.of("auth_type PASS", "auth_pass " + AUTH_PASS), block(conf, "authentication"));
	}

	@Test
	void buildConf_backup() {
		String conf = service.buildConf(BACKUP);
		assertEquals(List.of("unicast_src_ip 192.0.2.12"), lines(conf, "unicast_src_ip"));
		assertEquals(List.of("192.0.2.11"), block(conf, "unicast_peer"));
		assertEquals(List.of("192.0.2.100/24 dev eth0"), block(conf, "virtual_ipaddress"));
		assertEquals(List.of("priority 100"), lines(conf, "priority"));
	}

	@Test
	void buildConf_bothPreempt() {
		for (HaConfig config : List.of(MASTER, BACKUP)) {
			String conf = service.buildConf(config);
			assertEquals(List.of("state BACKUP"), lines(conf, "state"), config.role());
			assertFalse(conf.contains("nopreempt"), config.role());
		}
	}

	@Test
	void buildConf_hasHealthAndNotify() {
		for (HaConfig config : List.of(MASTER, BACKUP)) {
			String conf = service.buildConf(config);
			assertEquals(List.of("router_id nwu_" + config.role(), "script_user root", "enable_script_security"),
					block(conf, "global_defs"), config.role());
			List<String> tracked = block(conf, "track_script");
			assertEquals(1, tracked.size(), config.role());
			assertEquals(List.of("script \"" + SCRIPT + " check\"", "interval 2", "fall 2", "rise 2"),
					block(conf, "vrrp_script " + tracked.get(0)), config.role());
			assertEquals(List.of("advert_int 1"), lines(conf, "advert_int"), config.role());
			assertEquals(List.of("notify \"" + SCRIPT + " notify " + HaService.confVersion(VIP, config.selfIp()) + "\""),
					lines(conf, "notify"), config.role());
		}

		// printf '%s' '192.0.2.100|192.0.2.11' | shasum -a 256
		assertEquals("0a9521be19e9", HaService.confVersion(VIP, MASTER_IP));
		assertNotEquals(HaService.confVersion(VIP, MASTER_IP), HaService.confVersion("192.0.2.101", MASTER_IP));
		assertNotEquals(HaService.confVersion(VIP, MASTER_IP), HaService.confVersion(VIP, BACKUP_IP));
		assertNotEquals(HaService.confVersion("1.1.1.1", "21.1.1.1"), HaService.confVersion("1.1.1.12", "1.1.1.1"),
				"直接相連會是同一串");
	}

	@Test
	void buildConf_rejectsUnsafeValue() {
		for (String role : new String[] { null, "", "MASTER", "master\n", "other" }) {
			assertRejected("role", new HaConfig(role, VIP, "1", BACKUP_IP, MASTER_IP, "eth0", 24, 56, AUTH_PASS));
		}
		for (String ip : new String[] { null, "", "1.2.3", "192.0.2.256", "192.0.2.100/24", "192.0.2.100\n", " 192.0.2.100",
				"192.0.2.100 dev lo", "192.0.2.100\n}", "localhost", "::1" }) {
			assertRejected("vip", new HaConfig("master", ip, "1", BACKUP_IP, MASTER_IP, "eth0", 24, 56, AUTH_PASS));
			assertRejected("peerIp", new HaConfig("master", VIP, "1", ip, MASTER_IP, "eth0", 24, 56, AUTH_PASS));
			assertRejected("selfIp", new HaConfig("master", VIP, "1", BACKUP_IP, ip, "eth0", 24, 56, AUTH_PASS));
		}
		assertRejected("vip", new HaConfig("master", MASTER_IP, "1", BACKUP_IP, MASTER_IP, "eth0", 24, 56, AUTH_PASS));
		assertRejected("vip", new HaConfig("master", BACKUP_IP, "1", BACKUP_IP, MASTER_IP, "eth0", 24, 56, AUTH_PASS));
		for (String iface : new String[] { null, "", "eth0\n}", "eth0\n", "eth0}", "eth 0", "eth0\"", "網卡", "abcdefghijklmnop" }) {
			assertRejected("iface", with(iface, 24, 56, AUTH_PASS));
		}
		for (Integer prefix : new Integer[] { null, -1, 0, 33 }) {
			assertRejected("prefix", with("eth0", prefix, 56, AUTH_PASS));
		}
		for (int routerId : new int[] { -1, 0, 256 }) {
			assertRejected("routerId", with("eth0", 24, routerId, AUTH_PASS));
		}
		for (String authPass : new String[] { null, "", "Ha957ab", "Ha957abcd", "Ha957 bc", "Ha957ab}", "Ha957ab\n",
				"Ha957abc\n" }) {
			assertRejected("authPass", with("eth0", 24, 56, authPass));
		}

		assertFalse(MASTER.toString().contains(AUTH_PASS));
		assertTrue(MASTER.toString().contains(VIP));
		assertEquals(MASTER.toString(), with("eth0", 24, 56, null).toString(), "沒有密碼也不透露");

		// 剛好在範圍內的值要收，上面的拒絕才有意義
		String lowest = service.buildConf(with("abcdefghijklmno", 1, 1, AUTH_PASS));
		assertEquals(List.of("interface abcdefghijklmno"), lines(lowest, "interface"));
		assertEquals(List.of("192.0.2.100/1 dev abcdefghijklmno"), block(lowest, "virtual_ipaddress"));
		assertEquals(List.of("virtual_router_id 1"), lines(lowest, "virtual_router_id"));
		String highest = service.buildConf(with("br-a_1.100", 32, 255, AUTH_PASS));
		assertEquals(List.of("192.0.2.100/32 dev br-a_1.100"), block(highest, "virtual_ipaddress"));
		assertEquals(List.of("virtual_router_id 255"), lines(highest, "virtual_router_id"));
	}

	/** 固定值來自 docker/test/keepalived-failover.sh；產生的檔案給它的 NWU_CONF_DIR 用，以真的 keepalived 演練 */
	@Test
	void buildConf_drillSamples() throws Exception {
		String vip = "198.18.56.100";
		String ipA = "198.18.56.11";
		String ipB = "198.18.56.12";
		HaConfig a = new HaConfig("master", vip, "1", ipB, ipA, "eth0", 24, 56, AUTH_PASS);
		HaConfig b = new HaConfig("backup", vip, "", ipA, ipB, "eth0", 24, 56, AUTH_PASS);
		Path dir = Path.of("target/ha-drill");
		Path fileA = dir.resolve("a/keepalived.conf");
		Path fileB = dir.resolve("b/keepalived.conf");
		service.writeAtomic(fileA, service.buildConf(a));
		service.writeAtomic(fileB, service.buildConf(b));

		String confA = Files.readString(fileA);
		String confB = Files.readString(fileB);
		assertEquals(service.buildConf(a), confA);
		assertEquals(service.buildConf(b), confB);
		assertEquals(List.of("198.18.56.100/24 dev eth0"), block(confA, "virtual_ipaddress"));
		for (String same : List.of("virtual_ipaddress", "authentication")) {
			assertEquals(block(confA, same), block(confB, same));
		}
		assertEquals(lines(confA, "virtual_router_id"), lines(confB, "virtual_router_id"));
	}

	private void assertRejected(String field, HaConfig config) {
		IllegalArgumentException e = assertThrows(IllegalArgumentException.class, () -> service.buildConf(config), field);
		assertEquals("invalid ha config: " + field, e.getMessage(), "只寫欄位名，不帶值");
	}

	private static HaConfig with(String iface, Integer prefix, int routerId, String authPass) {
		return new HaConfig("master", VIP, "1", BACKUP_IP, MASTER_IP, iface, prefix, routerId, authPass);
	}

	/** 第一個字是 word 的每一行 */
	private static List<String> lines(String conf, String word) {
		return conf.lines().map(String::strip).filter(line -> line.split(" ")[0].equals(word)).toList();
	}

	/** 「header {」到它的「}」之間的每一行；裡面還有區塊的不能用 */
	private static List<String> block(String conf, String header) {
		List<String> found = new ArrayList<>();
		boolean inside = false;
		for (String line : conf.lines().map(String::strip).toList()) {
			if (line.equals(header + " {")) {
				inside = true;
			} else if (line.equals("}")) {
				inside = false;
			} else if (inside) {
				found.add(line);
			}
		}
		return found;
	}
}
