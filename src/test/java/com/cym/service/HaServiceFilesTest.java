package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.HaHost;
import com.cym.ext.HaNic;

/** E-957：和 keepalived 容器交換資料的 home/ha/ 檔案讀寫 */
class HaServiceFilesTest {
	private static final long TIME = 1_790_000_000_000L;
	private static final String VIP = "192.0.2.100";
	private static final HaNic ETH0 = new HaNic("eth0", "192.0.2.11", 24);

	@TempDir
	Path home;

	private HaService service;

	@BeforeEach
	void setUp() {
		service = new HaService();
		service.homeConfig = new HomeConfig();
		service.homeConfig.home = home + "/";
	}

	@Test
	void readHost_parsesInterfaces() throws Exception {
		assertEquals(home.resolve("ha"), service.haDir());

		put("host.json", "{\"time\":" + TIME + ",\"interfaces\":[{\"name\":\"eth0\",\"address\":\"192.0.2.11\",\"prefix\":24},"
				+ "{\"name\":\"wg0\",\"address\":\"198.51.100.7\",\"prefix\":32}]}\n");
		assertEquals(new HaHost(TIME, List.of(ETH0, new HaNic("wg0", "198.51.100.7", 32))), service.readHost());

		put("host.json", "{\"time\":" + TIME + ",\"interfaces\":[]}\n");
		assertEquals(new HaHost(TIME, List.of()), service.readHost());
	}

	@Test
	void readHost_brokenJson_returnsNull() throws Exception {
		assertNull(service.readHost(), "檔案不存在");

		String valid = hostJson("{\"name\":\"eth0\",\"address\":\"192.0.2.11\",\"prefix\":24}");
		put("host.json", valid);
		assertEquals(new HaHost(TIME, List.of(ETH0)), service.readHost(), "完整的內容要讀得到，後面的 null 才有意義");
		for (int length = 0; length < valid.length(); length++) {
			assertHostRejected(valid.substring(0, length));
		}

		assertHostRejected(valid + "x");
		assertHostRejected(valid + valid);
		assertHostRejected("[" + valid + "]");
		assertHostRejected("null");
		assertHostRejected("{time:" + TIME + ",interfaces:[]}");

		assertHostRejected("{\"interfaces\":[]}");
		assertHostRejected("{\"time\":null,\"interfaces\":[]}");
		assertHostRejected("{\"time\":\"" + TIME + "\",\"interfaces\":[]}");
		assertHostRejected("{\"time\":1.5,\"interfaces\":[]}");
		assertHostRejected("{\"time\":" + TIME + "}");
		assertHostRejected("{\"time\":" + TIME + ",\"interfaces\":{}}");

		assertHostRejected(hostJson("\"eth0\""));
		assertHostRejected(hostJson("null"));
		assertHostRejected(hostJson("{\"address\":\"192.0.2.11\",\"prefix\":24}"));
		assertHostRejected(hostJson("{\"name\":\"eth0\",\"prefix\":24}"));
		assertHostRejected(hostJson("{\"name\":\"eth0\",\"address\":\"192.0.2.11\"}"));
		assertHostRejected(hostJson("{\"name\":1,\"address\":\"192.0.2.11\",\"prefix\":24}"));
		assertHostRejected(hostJson("{\"name\":\"eth0\",\"address\":\"192.0.2.11\",\"prefix\":\"24\"}"));
		assertHostRejected(hostJson("{\"name\":\"eth0\",\"address\":\"192.0.2.11\",\"prefix\":4294967320}"));
	}

	@Test
	void isFresh_olderThan30s_false() {
		HaHost host = new HaHost(TIME, List.of());
		assertTrue(service.isFresh(host, TIME));
		assertTrue(service.isFresh(host, TIME + 30_000));
		assertFalse(service.isFresh(host, TIME + 30_001));
		// 時間在未來代表有一邊時鐘不準，容許同樣的差距
		assertTrue(service.isFresh(host, TIME - 30_000));
		assertFalse(service.isFresh(host, TIME - 30_001));
		assertFalse(service.isFresh(null, TIME));
	}

	@Test
	void nicFor_sameSubnet() {
		HaHost host = host(ETH0);
		assertEquals(ETH0, service.nicFor(host, VIP, null));
		assertNull(service.nicFor(host, "198.51.100.1", null));
		assertNull(service.nicFor(host(new HaNic("eth0", "192.0.2.11", 25)), "192.0.2.200", null), "遮罩要算進去");

		assertNull(service.nicFor(null, VIP, null));
		for (String vip : new String[] { null, "", "localhost", "192.0.2", "192.0.2.256", "192.0.2.100/24", " 192.0.2.100", "::1" }) {
			assertNull(service.nicFor(host, vip, null), "VIP " + vip);
		}

		HaHost partlyBad = host(null, new HaNic("bad0", null, 24), new HaNic("bad1", "localhost", 24),
				new HaNic("bad2", "192.0.2.12", 33), new HaNic("bad3", "192.0.2.13", -1), new HaNic("bad4", "198.51.100.7", 0),
				new HaNic(null, "192.0.2.14", 24), ETH0);
		assertEquals(ETH0, service.nicFor(partlyBad, VIP, null), "不合格的那幾筆略過");
	}

	@Test
	void nicFor_vipListedFirst_skipped() {
		HaNic held = new HaNic("eth0", VIP, 24);
		assertEquals(ETH0, service.nicFor(host(held, ETH0), VIP, null));
		assertNull(service.nicFor(host(held), VIP, null));
		assertNull(service.nicFor(host(held, ETH0), VIP, VIP));
	}

	@Test
	void nicFor_twoAddresses_expectIp() {
		HaNic second = new HaNic("eth0", "192.0.2.12", 24);
		HaHost host = host(ETH0, second);
		assertEquals(second, service.nicFor(host, VIP, "192.0.2.12"));
		assertEquals(ETH0, service.nicFor(host, VIP, "192.0.2.11"));
		assertNull(service.nicFor(host, VIP, "192.0.2.13"));
	}

	@Test
	void writeAtomic_leavesNoTempFile() throws Exception {
		Path target = service.haDir().resolve("probe").resolve("a.req");
		service.writeAtomic(target, "舊的內容，比較長");
		service.writeAtomic(target, "新內容");
		assertEquals("新內容", Files.readString(target));
		assertEquals(List.of("a.req"), names(target.getParent()));

		// 另一個容器的使用者可能不同，權限要和一般建檔相同，不能是暫存檔專用的 0600
		Path plain = Files.createFile(home.resolve("plain"));
		assertEquals(Files.getPosixFilePermissions(plain), Files.getPosixFilePermissions(target));

		// 目標是有內容的資料夾，改名一定失敗
		Path blocked = service.haDir().resolve("blocked");
		Files.createDirectories(blocked.resolve("child"));
		assertThrows(IOException.class, () -> service.writeAtomic(blocked, "x"));
		assertEquals(List.of("blocked", "probe"), names(service.haDir()));
	}

	@Test
	void readState_missing_returnsNull() throws Exception {
		assertNull(service.readState());

		for (String state : List.of("MASTER", "BACKUP", "FAULT")) {
			put("state.json", "{\"time\":" + TIME + ",\"state\":\"" + state + "\"}\n");
			assertEquals(state, service.readState());
		}
		for (String broken : List.of("", "{\"time\":" + TIME + ",\"state\":\"MASTER\"", "{\"time\":" + TIME + "}",
				"{\"time\":" + TIME + ",\"state\":\"STOP\"}", "{\"time\":" + TIME + ",\"state\":\"master\"}",
				"{\"time\":" + TIME + ",\"state\":null}", "{\"time\":" + TIME + ",\"state\":1}")) {
			put("state.json", broken);
			assertNull(service.readState(), broken);
		}
	}

	private void assertHostRejected(String json) throws IOException {
		put("host.json", json);
		assertNull(service.readHost(), json);
	}

	private void put(String name, String content) throws IOException {
		Files.createDirectories(home.resolve("ha"));
		Files.writeString(home.resolve("ha").resolve(name), content);
	}

	private static String hostJson(String nic) {
		return "{\"time\":" + TIME + ",\"interfaces\":[" + nic + "]}";
	}

	private static HaHost host(HaNic... nics) {
		return new HaHost(TIME, Arrays.asList(nics));
	}

	private static List<String> names(Path dir) throws IOException {
		try (Stream<Path> files = Files.list(dir)) {
			return files.map(p -> p.getFileName().toString()).sorted().toList();
		}
	}
}
