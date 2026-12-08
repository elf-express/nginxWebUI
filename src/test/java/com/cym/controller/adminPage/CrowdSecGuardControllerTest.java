package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.model.Server;
import com.cym.service.BlockedRequestLogReader;

import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONUtil;

/**
 * 「最近被擋下的 IP」依站台篩選：每一行的 $host 依 nginx 選 server 的規則落到某個站台，只回落到被選站台的行。
 * 站台沒有可比對的名稱、也不是預設站台時不能退化成顯示全部站台。
 */
class CrowdSecGuardControllerTest {
	private static final Instant SINCE = Instant.parse("2026-10-23T00:00:00Z");

	@TempDir
	Path tmp;

	private Path log;
	private final List<Server> servers = new ArrayList<>();

	private static String line(String ip, int status, String host) {
		return ip + " - - [23/Oct/2026:10:00:00 +0000] \"GET /a HTTP/1.1\" " + status + " 0 \"-\" \"curl/8.0\""
				+ " \"TW\" \"Taipei\" \"3462\" \"Chunghwa Telecom\" \"" + host + "\"";
	}

	private Server server(String id, String serverName, String descr) {
		Server s = new Server();
		s.setId(id);
		s.setServerName(serverName);
		s.setDescr(descr);
		s.setProxyType(0);
		s.setEnable(true);
		s.setDef(0);
		servers.add(s);
		return s;
	}

	private BlockedRequestLogReader.Result read(String serverId) {
		Predicate<String> filter = CrowdSecGuardController.hostFilter(servers, serverId);
		return CrowdSecGuardController.readBlocked(log, filter, SINCE);
	}

	private List<String> ips(String serverId) {
		return read(serverId).rows().stream().map(BlockedRequestLogReader.Row::ip).sorted().toList();
	}

	@BeforeEach
	void setUp() throws Exception {
		log = tmp.resolve("access.log");
		Files.write(log, List.of(line("203.0.113.5", 444, "a.example.com"), line("203.0.113.6", 403, "b.example.com")),
				StandardCharsets.UTF_8);
	}

	@Test
	void serverNamesAreSplitAndCaseInsensitive() throws Exception {
		Files.write(log, List.of(line("203.0.113.5", 444, "WWW.A.example.com"), line("203.0.113.6", 403, "b.example.com")),
				StandardCharsets.UTF_8);
		server("b", "b.example.com", null);
		server("a", "A.Example.com  www.a.example.com", null);
		assertEquals(List.of("203.0.113.5"), ips("a"));
	}

	@Test
	void selectedServerWithoutNamesAndNotDefaultReturnsNoRowsButKeepsCoverage() {
		server("a", "a.example.com", null);
		server("b", "b.example.com", null);
		server("c", "", "described only");
		server("d", null, "described only");

		for (String id : List.of("c", "d")) {
			BlockedRequestLogReader.Result r = read(id);
			assertTrue(r.rows().isEmpty());
			assertTrue(r.hostSupported());
			assertNotNull(r.coverFrom());
			assertNotNull(r.coverTo());
		}
	}

	@Test
	void unknownServerReturnsNoRows() {
		server("a", "a.example.com", null);
		assertTrue(read("nope").rows().isEmpty());
	}

	@Test
	void disabledServerReturnsNoRows() {
		server("b", "b.example.com", null);
		server("a", "a.example.com", null).setEnable(false);
		assertTrue(read("a").rows().isEmpty());
	}

	@Test
	void selectedServerWithHostsOnlyReturnsItsRows() {
		server("b", "b.example.com", null);
		server("a", "a.example.com", null);
		assertEquals(List.of("203.0.113.5"), ips("a"));
	}

	@Test
	void wildcardServerGetsItsSubdomains() {
		server("b", "b.example.com", null);
		server("w", "*.example.com", null);
		// b.example.com 完全相同的名稱優先，只剩 a.example.com 落到萬用字元站台
		assertEquals(List.of("203.0.113.5"), ips("w"));
		assertEquals(List.of("203.0.113.6"), ips("b"));
	}

	@Test
	void regexServerGetsMatchingHosts() {
		server("b", "b.example.com", null);
		server("r", "~^a\\.example\\.com$", null);
		assertEquals(List.of("203.0.113.5"), ips("r"));
	}

	@Test
	void defaultServerGetsHostsNoOtherServerClaims() {
		server("a", "a.example.com", null);
		server("def", "_", "catch-all").setDef(1);
		assertEquals(List.of("203.0.113.6"), ips("def"));
		assertEquals(List.of("203.0.113.5"), ips("a"));
	}

	@Test
	void firstServerIsDefaultWithoutDefaultServer() {
		server("first", "", "described only");
		server("a", "a.example.com", null);
		assertEquals(List.of("203.0.113.6"), ips("first"));
	}

	@Test
	void noServerSelectedReturnsAllRows() {
		assertEquals(2, CrowdSecGuardController.readBlocked(log, null, SINCE).rows().size());
	}

	private List<Map<String, Object>> rows(String serverId) {
		List<BlockedRequestLogReader.Row> raw = serverId == null ? CrowdSecGuardController.readBlocked(log, null, SINCE).rows()
				: read(serverId).rows();
		return CrowdSecGuardController.blockedRows(raw, servers);
	}

	private Map<String, Object> row(List<Map<String, Object>> rows, String ip) {
		return rows.stream().filter(r -> ip.equals(r.get("ip"))).findFirst().orElseThrow();
	}

	@Test
	void sameNameOnTwoServersListsTheRowForEitherAndMarksItAmbiguous() {
		// 兩個不同埠的站台都叫 a.example.com；8080 只有 a8080，其他名稱送到 8080 也會落到它
		server("a80", "a.example.com", null).setListen("80");
		server("a8080", "a.example.com", null).setListen("8080");
		server("b", "b.example.com", null).setListen("80");
		assertEquals(List.of("203.0.113.5"), ips("a80"));
		assertEquals(List.of("203.0.113.5", "203.0.113.6"), ips("a8080"));
		assertEquals(List.of("203.0.113.6"), ips("b"));

		for (String id : new String[] { "a8080", null }) {
			List<Map<String, Object>> list = rows(id);
			Map<String, Object> a = row(list, "203.0.113.5");
			assertEquals(true, a.get("ambiguous"));
			assertEquals(List.of("a.example.com (80)", "a.example.com (8080)"), a.get("candidates"));
		}
		Map<String, Object> b = row(rows(null), "203.0.113.6");
		assertEquals(true, b.get("ambiguous"));
		assertEquals(List.of("a.example.com (8080)", "b.example.com (80)"), b.get("candidates"));
	}

	@Test
	void sameNameOnTheSameListenIsNotAmbiguous() {
		// 同名同埠：nginx 只用第一個站台，後面那個接不到這個 host
		server("first", "a.example.com", null).setListen("80");
		server("second", "a.example.com", null).setListen("80");
		Map<String, Object> a = row(rows(null), "203.0.113.5");
		assertEquals(false, a.get("ambiguous"));
		assertFalse(a.containsKey("candidates"));
		// b.example.com 沒有站台認領，落到這個埠的預設站台（第一個）
		assertEquals(List.of("203.0.113.5", "203.0.113.6"), ips("first"));
		assertEquals(List.of(), ips("second"));
	}

	@Test
	void candidateWithoutNameOrDescriptionIsLabelledByItsId() {
		// 兩個埠各自的預設站台都沒有名稱與說明：候選名稱用站台 id，不是只剩「 (80)」
		server("id-80", null, " ").setListen("80");
		server("id-8080", "", null).setListen("8080");
		Map<String, Object> a = row(rows(null), "203.0.113.5");
		assertEquals(true, a.get("ambiguous"));
		assertEquals(List.of("id-80 (80)", "id-8080 (8080)"), a.get("candidates"));
	}

	@Test
	void activeHttpServersDropsDisabledOnes() {
		server("on", "on.example.com", null);
		server("off", "off.example.com", null).setEnable(false);
		server("unset", "unset.example.com", null).setEnable(null);
		servers.add(null);
		assertEquals(List.of("on"), CrowdSecGuardController.activeHttpServers(servers).stream().map(Server::getId).toList());
	}

	private static JSONArray bans() {
		return JSONUtil.parseArray("[{\"id\":7,\"scope\":\"Ip\",\"value\":\"203.0.113.5\"},"
				+ "{\"id\":8,\"scope\":\"Range\",\"value\":\"203.0.113.0/24\"},"
				+ "{\"id\":9,\"scope\":\"Range\",\"value\":\"198.51.100.0/24\"},"
				+ "{\"id\":10,\"scope\":\"Ip\",\"value\":\"2001:db8::1\"},"
				+ "{\"id\":11,\"scope\":\"Range\",\"value\":\"2001:db8::/32\"}]");
	}

	@SuppressWarnings("unchecked")
	private static List<Object> values(Map<String, Object> page) {
		return ((List<Map<String, Object>>) page.get("records")).stream().map(r -> r.get("value")).toList();
	}

	@Test
	void bansPageMergesCreatedAtFromAlerts() {
		JSONArray alerts = JSONUtil.parseArray("[{\"created_at\":\"2026-10-23T10:00:00Z\",\"decisions\":[{\"id\":7},{\"id\":8}]},"
				+ "{\"created_at\":\"2026-10-23T11:00:00Z\",\"decisions\":[{\"id\":9}]},"
				+ "{\"created_at\":\"2026-10-23T12:00:00Z\"},"
				+ "{\"created_at\":\"not a time\",\"decisions\":[{\"id\":10}]}]");
		Map<String, Long> created = CrowdSecGuardController.createdTimesOf(alerts);
		assertEquals(Map.of("7", Instant.parse("2026-10-23T10:00:00Z").toEpochMilli(), "8",
				Instant.parse("2026-10-23T10:00:00Z").toEpochMilli(), "9", Instant.parse("2026-10-23T11:00:00Z").toEpochMilli()), created);

		Map<String, Object> page = CrowdSecGuardController.bansPage(bans(), created, null, 1, 20, false);
		@SuppressWarnings("unchecked")
		List<Map<String, Object>> records = (List<Map<String, Object>>) page.get("records");
		assertEquals(5, page.get("count"));
		assertEquals(true, page.get("createdAvailable"));
		assertEquals(Instant.parse("2026-10-23T10:00:00Z").toEpochMilli(), records.get(0).get("createdAt"));
		assertEquals(Instant.parse("2026-10-23T11:00:00Z").toEpochMilli(), records.get(2).get("createdAt"));
		// alert 查不到的 decision：createdAt 是 null，畫面顯示「—」
		assertTrue(records.get(3).containsKey("createdAt"));
		assertEquals(null, records.get(3).get("createdAt"));

		assertEquals(false, CrowdSecGuardController.bansPage(bans(), Map.of(), null, 1, 20, false).get("createdAvailable"));
		assertEquals(false, CrowdSecGuardController.bansPage(bans(), created, null, 1, 20, true).get("createdAvailable"));
	}

	@Test
	void bansSearchForSingleIpAlsoFindsCoveringRanges() {
		Map<String, Long> none = Map.of();
		assertEquals(List.of("203.0.113.5", "203.0.113.0/24"), values(CrowdSecGuardController.bansPage(bans(), none, " 203.0.113.5 ", 1, 20, false)));
		// 網段內、但名單裡沒有這個 IP 的精確行
		assertEquals(List.of("203.0.113.0/24"), values(CrowdSecGuardController.bansPage(bans(), none, "203.0.113.77", 1, 20, false)));
		assertEquals(List.of("2001:db8::1", "2001:db8::/32"), values(CrowdSecGuardController.bansPage(bans(), none, "2001:DB8:0::1", 1, 20, false)));
		// 不是完整 IP 時照舊是子字串比對
		assertEquals(List.of("203.0.113.5", "203.0.113.0/24"), values(CrowdSecGuardController.bansPage(bans(), none, "203.0.113", 1, 20, false)));
		assertEquals(List.of(), values(CrowdSecGuardController.bansPage(bans(), none, "192.0.2.1", 1, 20, false)));
		// 單一 IP 不做子字串比對：203.0.113.5 不該帶出 203.0.113.50
		JSONArray prefixed = bans();
		prefixed.add(JSONUtil.createObj().set("id", 99).set("value", "203.0.113.50"));
		assertEquals(List.of("203.0.113.5", "203.0.113.0/24"), values(CrowdSecGuardController.bansPage(prefixed, none, "203.0.113.5", 1, 20, false)));
	}

	@Test
	void bansSearchForSingleIpRejectsAddressPrefixesInHostRanges() {
		JSONArray decisions = JSONUtil.parseArray("["
				+ "{\"value\":\"192.0.2.1\"},{\"value\":\"192.0.2.1/32\"},{\"value\":\"192.0.2.0/24\"},"
				+ "{\"value\":\"192.0.2.10\"},{\"value\":\"192.0.2.10/32\"},"
				+ "{\"value\":\"2001:db8::1\"},{\"value\":\"2001:db8::1/128\"},{\"value\":\"2001:db8::/64\"},"
				+ "{\"value\":\"2001:db8::10\"},{\"value\":\"2001:db8::10/128\"}]");
		// Local and community lists share the same IP-aware filtering, count and pagination.
		for (boolean community : new boolean[] { false, true }) {
			for (String ip : List.of("192.0.2.1", " 192.0.2.1 ")) {
				Map<String, Object> page = CrowdSecGuardController.bansPage(decisions, Map.of(), ip, 1, 20, community);
				assertEquals(List.of("192.0.2.1", "192.0.2.1/32", "192.0.2.0/24"), values(page));
				assertEquals(3, page.get("count"));
			}
			for (String ip : List.of("2001:db8::1", "2001:DB8:0:0:0:0:0:1")) {
				Map<String, Object> page = CrowdSecGuardController.bansPage(decisions, Map.of(), ip, 1, 2, community);
				assertEquals(List.of("2001:db8::1", "2001:db8::1/128"), values(page));
				assertEquals(3, page.get("count"));
				assertEquals(List.of("2001:db8::/64"), values(CrowdSecGuardController.bansPage(decisions, Map.of(), ip, 2, 2, community)));
			}
			assertEquals(List.of("192.0.2.1", "192.0.2.1/32", "192.0.2.0/24", "192.0.2.10", "192.0.2.10/32"),
					values(CrowdSecGuardController.bansPage(decisions, Map.of(), "192.0.2", 1, 20, community)));
		}
	}

	@Test
	void bansPageBeyondTheEndIsEmptyEvenForHugePageNumbers() {
		Map<String, Long> none = Map.of();
		assertEquals(List.of("198.51.100.0/24", "2001:db8::1"), values(CrowdSecGuardController.bansPage(bans(), none, null, 2, 2, false)));
		for (int page : new int[] { 4, Integer.MAX_VALUE, Integer.MAX_VALUE / 200 + 2 }) {
			Map<String, Object> out = CrowdSecGuardController.bansPage(bans(), none, null, page, 200, false);
			assertEquals(List.of(), values(out), "page " + page);
			assertEquals(5, out.get("count"));
		}
	}

	@Test
	void parseBansTreatsNullAsEmptyAndRejectsNonArrays() {
		assertEquals(0, CrowdSecGuardController.parseBans("null").size());
		assertEquals(0, CrowdSecGuardController.parseBans(" ").size());
		assertEquals(0, CrowdSecGuardController.parseBans(null).size());
		assertEquals(1, CrowdSecGuardController.parseBans("[{\"id\":1}]").size());
		assertThrows(IllegalStateException.class, () -> CrowdSecGuardController.parseBans("{\"message\":\"access forbidden\"}"));
		assertThrows(IllegalStateException.class, () -> CrowdSecGuardController.parseBans("<html>502</html>"));
	}

	@Test
	void unbanLogUsesTheValueLapiHasForThatDecision() {
		assertEquals("203.0.113.0/24", CrowdSecGuardController.valueOfDecision(bans(), " 8 "));
		assertEquals("", CrowdSecGuardController.valueOfDecision(bans(), "999"));
		assertEquals("", CrowdSecGuardController.valueOfDecision(bans(), null));
	}

	@Test
	void logTextStripsControlCharactersAndLimitsLength() {
		assertEquals("line one line two", CrowdSecGuardController.logText(" line one\r\n\tline two\u0000 ", 200));
		assertEquals("", CrowdSecGuardController.logText(null, 10));
		assertEquals("abcde…", CrowdSecGuardController.logText("abcdefgh", 5));
		assertEquals("abcde", CrowdSecGuardController.logText("abcde", 5));
	}

	@Test
	void singleCandidateRowIsNotAmbiguous() {
		server("a", "a.example.com", null);
		server("w", "*.example.com", null);
		Map<String, Object> a = row(rows(null), "203.0.113.5");
		assertEquals(false, a.get("ambiguous"));
		assertFalse(a.containsKey("candidates"));
	}

	@Test
	void recentWafEventsFailureYieldsEmptyListInsteadOfBreakingLookup() {
		assertTrue(CrowdSecGuardController.recentWafEvents(() -> {
			throw new IllegalStateException("db down");
		}).isEmpty());
		assertTrue(CrowdSecGuardController.recentWafEvents(List::of).isEmpty());
	}
}
