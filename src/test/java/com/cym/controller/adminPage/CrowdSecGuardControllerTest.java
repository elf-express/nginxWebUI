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
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.function.Function;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Predicate;
import java.util.function.Supplier;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.noear.snack4.ONode;
import org.noear.solon.core.handle.Context;

import com.cym.config.AppFilter;
import com.cym.config.HomeConfig;
import com.cym.model.Admin;
import com.cym.model.OperateLog;
import com.cym.model.Server;
import com.cym.service.AdminService;
import com.cym.service.ServerService;
import com.cym.service.BlockedRequestLogReader;
import com.cym.service.CrowdSecClient;
import com.cym.service.CrowdSecTargetService;
import com.cym.service.DenyAllowService;
import com.cym.service.GeoLookup;
import com.cym.service.IpLookupService;
import com.cym.service.OperateLogService;
import com.cym.service.SettingService;
import com.cym.service.WafEventService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.FakeLapi;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.CrowdSecCredentials;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;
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

	/** 沒有 "$host" 欄位的舊格式行（line() 固定會附上這個欄位） */
	private static String lineWithoutHostField(String ip, int status) {
		return ip + " - - [23/Oct/2026:10:00:00 +0000] \"GET /a HTTP/1.1\" " + status + " 0 \"-\" \"curl/8.0\""
				+ " \"TW\" \"Taipei\" \"3462\" \"Chunghwa Telecom\"";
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

	/** 「最近被擋下的 IP」選了站台時的讀取方式 */
	private BlockedRequestLogReader.Result readSite(String serverId) {
		return CrowdSecGuardController.readBlocked(log, CrowdSecGuardController.hostFilter(servers, serverId),
				CrowdSecGuardController.includeNoHost(servers, serverId), SINCE);
	}

	private List<String> siteIps(String serverId) {
		return readSite(serverId).rows().stream().map(BlockedRequestLogReader.Row::ip).sorted().toList();
	}

	private void writeLog(String... lines) throws Exception {
		Files.write(log, List.of(lines), StandardCharsets.UTF_8);
	}

	@Test
	void noHostRowsListedForDefaultSite() throws Exception {
		writeLog(line("203.0.113.6", 444, "-"));
		server("a", "a.example.com", null).setDef(1);
		server("b", "b.example.com", null);

		assertEquals(List.of("203.0.113.6"), siteIps("a"));
		assertEquals(List.of(), siteIps("b"));
	}

	@Test
	void noHostRowsListedForFirstSiteWhenNoneMarked() throws Exception {
		writeLog(line("203.0.113.6", 403, ""));
		server("a", "a.example.com", null);
		server("b", "b.example.com", null);

		assertEquals(List.of("203.0.113.6"), siteIps("a"));
	}

	@Test
	void noHostRowsListedForEachListenDefault() throws Exception {
		writeLog(line("203.0.113.6", 444, "-"));
		Server a = server("a", "a.example.com", null);
		a.setListen("80");
		a.setDef(1);
		Server c = server("c", "c.example.com", null);
		c.setListen("443");
		c.setDef(1);

		assertEquals(List.of("203.0.113.6"), siteIps("a"));
		assertEquals(List.of("203.0.113.6"), siteIps("c"));
	}

	@Test
	void rowsWithoutHostFieldStayOutWhenSiteSelected() throws Exception {
		writeLog(lineWithoutHostField("203.0.113.1", 444), line("203.0.113.1", 444, "-"),
				lineWithoutHostField("203.0.113.2", 444));
		server("a", "a.example.com", null).setDef(1);

		BlockedRequestLogReader.Result r = readSite("a");

		assertEquals(List.of("203.0.113.1"), r.rows().stream().map(BlockedRequestLogReader.Row::ip).toList());
		assertEquals(1, r.rows().get(0).count());
	}

	@Test
	void singleTrailingFieldRowsStayOutWhenSiteSelected() throws Exception {
		writeLog("203.0.113.9 - - [23/Oct/2026:10:00:00 +0000] \"GET /a HTTP/1.1\" 444 0 \"-\" \"curl/8.0\" \"198.51.100.9\"");
		server("a", "a.example.com", null).setDef(1);

		assertEquals(List.of(), siteIps("a"));
		assertEquals(List.of("203.0.113.9"), CrowdSecGuardController.readBlocked(log, null, SINCE).rows().stream()
				.map(BlockedRequestLogReader.Row::ip).toList());
	}

	@Test
	void noHostRowsListedWithoutSiteFilter() throws Exception {
		writeLog(lineWithoutHostField("203.0.113.1", 444), line("203.0.113.1", 444, "-"),
				lineWithoutHostField("203.0.113.2", 444));

		BlockedRequestLogReader.Result r = CrowdSecGuardController.readBlocked(log, null, SINCE);

		assertEquals(List.of("203.0.113.1", "203.0.113.2"),
				r.rows().stream().map(BlockedRequestLogReader.Row::ip).sorted().toList());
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
		return CrowdSecGuardController.blockedRows(raw, servers, ip -> null);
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

		Map<String, Object> page = CrowdSecGuardController.bansPage(bans(), created, null, 1, 20, false, ip -> null);
		@SuppressWarnings("unchecked")
		List<Map<String, Object>> records = (List<Map<String, Object>>) page.get("records");
		assertEquals(5, page.get("count"));
		assertEquals(true, page.get("createdAvailable"));
		assertEquals(Instant.parse("2026-10-23T10:00:00Z").toEpochMilli(), records.get(0).get("createdAt"));
		assertEquals(Instant.parse("2026-10-23T11:00:00Z").toEpochMilli(), records.get(2).get("createdAt"));
		// alert 查不到的 decision：createdAt 是 null，畫面顯示「—」
		assertTrue(records.get(3).containsKey("createdAt"));
		assertEquals(null, records.get(3).get("createdAt"));

		assertEquals(false, CrowdSecGuardController.bansPage(bans(), Map.of(), null, 1, 20, false, ip -> null).get("createdAvailable"));
		assertEquals(false, CrowdSecGuardController.bansPage(bans(), created, null, 1, 20, true, ip -> null).get("createdAvailable"));
	}

	@Test
	void bansSearchForSingleIpAlsoFindsCoveringRanges() {
		Map<String, Long> none = Map.of();
		assertEquals(List.of("203.0.113.5", "203.0.113.0/24"), values(CrowdSecGuardController.bansPage(bans(), none, " 203.0.113.5 ", 1, 20, false, ip -> null)));
		// 網段內、但名單裡沒有這個 IP 的精確行
		assertEquals(List.of("203.0.113.0/24"), values(CrowdSecGuardController.bansPage(bans(), none, "203.0.113.77", 1, 20, false, ip -> null)));
		assertEquals(List.of("2001:db8::1", "2001:db8::/32"), values(CrowdSecGuardController.bansPage(bans(), none, "2001:DB8:0::1", 1, 20, false, ip -> null)));
		// 不是完整 IP 時照舊是子字串比對
		assertEquals(List.of("203.0.113.5", "203.0.113.0/24"), values(CrowdSecGuardController.bansPage(bans(), none, "203.0.113", 1, 20, false, ip -> null)));
		assertEquals(List.of(), values(CrowdSecGuardController.bansPage(bans(), none, "192.0.2.1", 1, 20, false, ip -> null)));
		// 單一 IP 不做子字串比對：203.0.113.5 不該帶出 203.0.113.50
		JSONArray prefixed = bans();
		prefixed.add(JSONUtil.createObj().set("id", 99).set("value", "203.0.113.50"));
		assertEquals(List.of("203.0.113.5", "203.0.113.0/24"), values(CrowdSecGuardController.bansPage(prefixed, none, "203.0.113.5", 1, 20, false, ip -> null)));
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
				Map<String, Object> page = CrowdSecGuardController.bansPage(decisions, Map.of(), ip, 1, 20, community, x -> null);
				assertEquals(List.of("192.0.2.1", "192.0.2.1/32", "192.0.2.0/24"), values(page));
				assertEquals(3, page.get("count"));
			}
			for (String ip : List.of("2001:db8::1", "2001:DB8:0:0:0:0:0:1")) {
				Map<String, Object> page = CrowdSecGuardController.bansPage(decisions, Map.of(), ip, 1, 2, community, x -> null);
				assertEquals(List.of("2001:db8::1", "2001:db8::1/128"), values(page));
				assertEquals(3, page.get("count"));
				assertEquals(List.of("2001:db8::/64"), values(CrowdSecGuardController.bansPage(decisions, Map.of(), ip, 2, 2, community, x -> null)));
			}
			assertEquals(List.of("192.0.2.1", "192.0.2.1/32", "192.0.2.0/24", "192.0.2.10", "192.0.2.10/32"),
					values(CrowdSecGuardController.bansPage(decisions, Map.of(), "192.0.2", 1, 20, community, x -> null)));
		}
	}

	@Test
	void bansPageBeyondTheEndIsEmptyEvenForHugePageNumbers() {
		Map<String, Long> none = Map.of();
		assertEquals(List.of("198.51.100.0/24", "2001:db8::1"), values(CrowdSecGuardController.bansPage(bans(), none, null, 2, 2, false, ip -> null)));
		for (int page : new int[] { 4, Integer.MAX_VALUE, Integer.MAX_VALUE / 200 + 2 }) {
			Map<String, Object> out = CrowdSecGuardController.bansPage(bans(), none, null, page, 200, false, ip -> null);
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
		CrowdSecGuardController.RecentWafEvents failed = CrowdSecGuardController.recentWafEvents(() -> {
			throw new IllegalStateException("db down");
		});
		assertTrue(failed.failed());
		assertTrue(failed.rows().isEmpty());

		CrowdSecGuardController.RecentWafEvents empty = CrowdSecGuardController.recentWafEvents(List::of);
		assertFalse(empty.failed());
		assertTrue(empty.rows().isEmpty());
	}

	/** 只有 WAF 事件的讀取由 query 決定，其他相依都回固定結果 */
	@SuppressWarnings("unchecked")
	private static Map<String, Object> ipLookup(Supplier<List<WafEventService.Row>> query) {
		CrowdSecGuardController controller = new CrowdSecGuardController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", new InMemorySqlHelper());
		ReflectUtil.setFieldValue(controller, "ipLookupService", new IpLookupService() {
			@Override
			public Result lookup(String ip) {
				return new Result(ip, null, null, List.of(), "none");
			}
		});
		ReflectUtil.setFieldValue(controller, "wafEventService", new WafEventService() {
			@Override
			public List<Row> recentForIp(String ip, int limit) {
				return query.get();
			}
		});
		JsonResult<?> result = controller.ipLookup("203.0.113.5");
		assertTrue(result.isSuccess());
		return (Map<String, Object>) result.getObj();
	}

	@Test
	void wafEventsFailedWhenQueryThrows() {
		Map<String, Object> obj = ipLookup(() -> {
			throw new IllegalStateException("db down");
		});
		assertEquals(true, obj.get("wafEventsFailed"));
		assertEquals(List.of(), obj.get("wafEvents"));
		assertNotNull(obj.get("result"));
	}

	@Test
	void wafEventsNotFailedWhenEmpty() {
		Map<String, Object> obj = ipLookup(List::of);
		assertEquals(false, obj.get("wafEventsFailed"));
		assertEquals(List.of(), obj.get("wafEvents"));
	}

	@Test
	void blockedRowsIncludeCountryCode() {
		List<BlockedRequestLogReader.Row> raw = CrowdSecGuardController.readBlocked(log, null, SINCE).rows();
		List<Map<String, Object>> out = CrowdSecGuardController.blockedRows(raw, servers, ip -> "tw");
		assertEquals(2, out.size());
		assertEquals("TW", out.get(0).get("country"));
	}

	@Test
	void blockedRowsKeepRowWhenCountryLookupFails() {
		List<BlockedRequestLogReader.Row> raw = CrowdSecGuardController.readBlocked(log, null, SINCE).rows();
		List<Map<String, Object>> out = CrowdSecGuardController.blockedRows(raw, servers, ip -> {
			throw new IllegalStateException("boom");
		});
		assertEquals(2, out.size());
		for (Map<String, Object> row : out) {
			assertTrue(row.containsKey("country"));
			assertEquals(null, row.get("country"));
			assertNotNull(row.get("ip"));
		}
	}

	@Test
	void decisionCountryByScope() {
		java.util.function.Function<String, String> geo = ip -> "tw";
		assertEquals("TW", CrowdSecGuardController.decisionCountry("Ip", "1.2.3.4", geo));
		assertEquals(null, CrowdSecGuardController.decisionCountry("Range", "1.2.3.0/24", geo));
		assertEquals("CN", CrowdSecGuardController.decisionCountry("Country", "CN", geo));
		assertEquals(null, CrowdSecGuardController.decisionCountry("AS", "13335", geo));
		assertEquals(null, CrowdSecGuardController.decisionCountry("Ip", "1.2.3.4", ip -> {
			throw new IllegalStateException("boom");
		}));
	}

	@Test
	void decisionCountryIgnoresScopeCase() {
		java.util.function.Function<String, String> geo = ip -> "TW";
		assertEquals("TW", CrowdSecGuardController.decisionCountry("ip", "1.2.3.4", geo));
		assertEquals(null, CrowdSecGuardController.decisionCountry("range", "1.2.3.0/24", geo));
		assertEquals("CN", CrowdSecGuardController.decisionCountry("COUNTRY", "CN", geo));
	}

	@Test
	void decisionCountryNormalizesCountryScopeValue() {
		java.util.function.Function<String, String> geo = ip -> null;
		assertEquals("CN", CrowdSecGuardController.decisionCountry("Country", "cn", geo));
		assertEquals(null, CrowdSecGuardController.decisionCountry("Country", "XYZ", geo));
		assertEquals(null, CrowdSecGuardController.decisionCountry("Country", "", geo));
	}

	@Test
	@SuppressWarnings("unchecked")
	void bansPageLooksUpCountryOnlyForReturnedPage() {
		JSONArray all = new JSONArray();
		for (int i = 0; i < 45; i++) {
			all.add(JSONUtil.parseObj("{\"id\":" + i + ",\"scope\":\"Ip\",\"value\":\"203.0.113." + i + "\"}"));
		}
		AtomicInteger calls = new AtomicInteger();
		Map<String, Object> page = CrowdSecGuardController.bansPage(all, Map.of(), null, 2, 20, false, ip -> {
			calls.incrementAndGet();
			return "TW";
		});
		List<Map<String, Object>> records = (List<Map<String, Object>>) page.get("records");
		assertEquals(20, records.size());
		assertEquals(20, calls.get());
		for (Map<String, Object> r : records) {
			assertTrue(r.containsKey("country"));
			assertEquals("TW", r.get("country"));
		}
		assertEquals(45, page.get("count"));
	}

	@Test
	@SuppressWarnings("unchecked")
	void bansUsesGeoLookupForIpDecisions() {
		CrowdSecGuardController controller = new CrowdSecGuardController();
		ReflectUtil.setFieldValue(controller, "crowdSecClient", new CrowdSecClient() {
			@Override
			public boolean canRead() {
				return true;
			}

			@Override
			public boolean isConfigured() {
				return false;
			}

			@Override
			public String listBansRaw(boolean community) {
				return "[{\"id\":1,\"scope\":\"Ip\",\"value\":\"1.2.3.4\"}]";
			}
		});
		ReflectUtil.setFieldValue(controller, "geoLookup", new GeoLookup() {
			@Override
			public Country country(String ip) {
				return Country.of("TW");
			}
		});
		Map<String, Object> obj = (Map<String, Object>) controller.bans("local", "", 1, 20).getObj();
		List<Map<String, Object>> records = (List<Map<String, Object>>) obj.get("records");
		assertEquals(1, records.size());
		assertEquals("TW", records.get(0).get("country"));
	}

	/** 補封鎖時間的 alert 查詢回 5xx：封鎖名單照列，封鎖時間顯示「—」 */
	@Test
	@SuppressWarnings("unchecked")
	void bansKeepDashWhenActiveAlertsUnavailable() {
		AtomicInteger alertCalls = new AtomicInteger();
		CrowdSecGuardController controller = new CrowdSecGuardController();
		ReflectUtil.setFieldValue(controller, "crowdSecClient", new CrowdSecClient() {
			@Override
			public boolean canRead() {
				return true;
			}

			@Override
			public boolean isConfigured() {
				return true;
			}

			@Override
			public String listBansRaw(boolean community) {
				return "[{\"id\":1,\"scope\":\"Ip\",\"value\":\"1.2.3.4\"}]";
			}

			@Override
			public String activeDecisionAlertsRaw() {
				alertCalls.incrementAndGet();
				throw new LapiUnavailableException("crowdsec activeDecisionAlerts HTTP 503");
			}
		});
		ReflectUtil.setFieldValue(controller, "geoLookup", new GeoLookup() {
			@Override
			public Country country(String ip) {
				return Country.of("TW");
			}
		});

		JsonResult result = controller.bans("local", "", 1, 20);

		assertEquals(1, alertCalls.get());
		assertTrue(result.isSuccess());
		Map<String, Object> obj = (Map<String, Object>) result.getObj();
		List<Map<String, Object>> records = (List<Map<String, Object>>) obj.get("records");
		assertEquals(1, records.size());
		assertEquals("1.2.3.4", records.get(0).get("value"));
		assertTrue(records.get(0).containsKey("createdAt"));
		assertEquals(null, records.get(0).get("createdAt"));
		assertEquals(false, obj.get("createdAvailable"));
	}

	@Test
	void requestCountryStopsAfterFirstUnavailable() {
		AtomicInteger calls = new AtomicInteger();
		var lookup = CrowdSecGuardController.requestCountry(ip -> {
			calls.incrementAndGet();
			return GeoLookup.Country.unavailable();
		});
		for (int i = 0; i < 200; i++) {
			assertEquals(null, lookup.apply("203.0.113." + i));
		}
		assertEquals(1, calls.get());
	}

	@Test
	void requestCountryIgnoresNonSingleIp() {
		AtomicInteger calls = new AtomicInteger();
		var lookup = CrowdSecGuardController.requestCountry(ip -> {
			calls.incrementAndGet();
			return GeoLookup.Country.of("TW");
		});
		assertEquals(null, lookup.apply("1.2.3.0/24"));
		assertEquals(null, lookup.apply("not-an-ip"));
		assertEquals(0, calls.get());
		assertEquals("TW", lookup.apply("1.2.3.4"));
		assertEquals(1, calls.get());
	}

	@Test
	void requestCountryKeepsLookingAfterNotFound() {
		AtomicInteger calls = new AtomicInteger();
		var lookup = CrowdSecGuardController.requestCountry(ip ->
				calls.incrementAndGet() == 1 ? GeoLookup.Country.none() : GeoLookup.Country.of("TW"));
		assertEquals(null, lookup.apply("1.2.3.4"));
		assertEquals("TW", lookup.apply("1.2.3.5"));
		assertEquals(2, calls.get());
	}

	@Test
	void requestCountryIsPerRequest() {
		AtomicInteger calls = new AtomicInteger();
		Function<String, GeoLookup.Country> countryOf = ip ->
				calls.incrementAndGet() == 1 ? GeoLookup.Country.unavailable() : GeoLookup.Country.of("TW");
		var first = CrowdSecGuardController.requestCountry(countryOf);
		var second = CrowdSecGuardController.requestCountry(countryOf);
		assertEquals(null, first.apply("1.2.3.4"));
		assertEquals(null, first.apply("1.2.3.5"));
		assertEquals("TW", second.apply("1.2.3.4"));
		assertEquals(2, calls.get());
	}

	private CrowdSecGuardController unavailableController(AtomicInteger calls) {
		var controller = new CrowdSecGuardController();
		controller.geoLookup = new GeoLookup() {
			@Override
			public Country country(String ip) {
				calls.incrementAndGet();
				return Country.unavailable();
			}
		};
		return controller;
	}

	private static String recentLine(String ip) {
		String time = ZonedDateTime.now().minusMinutes(1)
				.format(DateTimeFormatter.ofPattern("dd/MMM/yyyy:HH:mm:ss Z", Locale.ENGLISH));
		return line(ip, 444, "shop.example.test").replace("23/Oct/2026:10:00:00 +0000", time);
	}

	@Test
	@SuppressWarnings("unchecked")
	void blockedLooksUpCountryOncePerRequest() throws Exception {
		AtomicInteger calls = new AtomicInteger();
		var controller = unavailableController(calls);
		var home = new HomeConfig();
		home.home = tmp.toString();
		ReflectUtil.setFieldValue(controller, "homeConfig", home);
		controller.serverService = new ServerService() {
			@Override
			public List<Server> getListByProxyType(String[] types) {
				return List.of();
			}
		};
		Files.createDirectories(tmp.resolve("log"));
		Files.write(tmp.resolve("log/access.log"), List.of(recentLine("1.2.3.4"),
				recentLine("1.2.3.5"), recentLine("1.2.3.6")));
		List<Integer> counts = new ArrayList<>();
		for (int i = 0; i < 2; i++) {
			var obj = (Map<String, Object>) controller.blocked(null, 60).getObj();
			counts.add(calls.get());
			var rows = (List<Map<String, Object>>) obj.get("rows");
			assertEquals(3, rows.size());
			rows.forEach(row -> assertEquals(null, row.get("country")));
		}
		assertEquals(List.of(1, 2), counts);
	}

	@Test
	@SuppressWarnings("unchecked")
	void blockedListsNoHostRowsUnderSelectedDefaultSite() throws Exception {
		var controller = unavailableController(new AtomicInteger());
		var home = new HomeConfig();
		home.home = tmp.toString();
		ReflectUtil.setFieldValue(controller, "homeConfig", home);
		server("a", "a.example.com", null).setDef(1);
		server("b", "b.example.com", null);
		controller.serverService = new ServerService() {
			@Override
			public List<Server> getListByProxyType(String[] types) {
				return servers;
			}
		};
		Files.createDirectories(tmp.resolve("log"));
		Files.write(tmp.resolve("log/access.log"), List.of(recentLine("1.2.3.4").replace("shop.example.test", "-")));

		var a = (Map<String, Object>) controller.blocked("a", 60).getObj();
		var b = (Map<String, Object>) controller.blocked("b", 60).getObj();

		assertEquals(1, ((List<?>) a.get("rows")).size());
		assertEquals(0, ((List<?>) b.get("rows")).size());
	}

	@Test
	@SuppressWarnings("unchecked")
	void bansLooksUpCountryOncePerRequest() {
		AtomicInteger calls = new AtomicInteger();
		var controller = unavailableController(calls);
		ReflectUtil.setFieldValue(controller, "crowdSecClient", new CrowdSecClient() {
			@Override
			public boolean canRead() {
				return true;
			}

			@Override
			public boolean isConfigured() {
				return false;
			}

			@Override
			public String listBansRaw(boolean community) {
				return """
						[{"id":1,"scope":"Ip","value":"1.2.3.4"},
						 {"id":2,"scope":"Ip","value":"1.2.3.5"},
						 {"id":3,"scope":"Ip","value":"1.2.3.6"},
						 {"id":4,"scope":"Country","value":"JP"}]
						""";
			}
		});
		List<Integer> counts = new ArrayList<>();
		for (int i = 0; i < 2; i++) {
			var obj = (Map<String, Object>) controller.bans("local", "", 1, 20).getObj();
			counts.add(calls.get());
			var rows = (List<Map<String, Object>>) obj.get("records");
			assertEquals(4, rows.size());
			assertEquals(1, rows.stream().filter(row -> "Country".equals(row.get("scope"))).count());
			rows.forEach(row -> assertEquals("Country".equals(row.get("scope")) ? "JP" : null, row.get("country")));
		}
		assertEquals(List.of(1, 2), counts);
	}

	/** targets 端點接上真的 client、封鎖與解析程式；superAdmins 記下每次 apply 收到的 superAdmin */
	private CrowdSecGuardController targetsController(FakeLapi lapi, String password, InMemorySqlHelper sql, Admin admin,
			List<Boolean> superAdmins) {
		Map<String, String> env = Map.of("CROWDSEC_LAPI_URL", lapi.url(), "CROWDSEC_MACHINE_PASSWORD", password,
				"CROWDSEC_BOUNCER_KEY", "bouncer-key-0123456789");
		CrowdSecClient client = new CrowdSecClient();
		ReflectUtil.setFieldValue(client, "credentials", new CrowdSecCredentials(env::get, tmp.resolve("no-secrets")));
		MessageUtils messages = TestMessages.load();
		messages.setSettingService(new SettingService() {
			@Override
			public String get(String key) {
				return "lang".equals(key) ? "zh_TW" : null;
			}
		});
		DenyAllowService denyAllow = new DenyAllowService();
		ReflectUtil.setFieldValue(denyAllow, "sqlHelper", sql);
		OperateLogService operateLog = new OperateLogService();
		ReflectUtil.setFieldValue(operateLog, "sqlHelper", sql);
		CrowdSecController bans = new CrowdSecController();
		ReflectUtil.setFieldValue(bans, "crowdSecClient", client);
		ReflectUtil.setFieldValue(bans, "m", messages);
		CrowdSecTargetService targets = new CrowdSecTargetService() {
			@Override
			public Applied apply(String action, String lines, String duration, String reason, String adminName,
					boolean superAdmin) {
				superAdmins.add(superAdmin);
				return super.apply(action, lines, duration, reason, adminName, superAdmin);
			}
		};
		ReflectUtil.setFieldValue(targets, "crowdSecClient", client);
		ReflectUtil.setFieldValue(targets, "crowdSecController", bans);
		ReflectUtil.setFieldValue(targets, "denyAllowService", denyAllow);
		ReflectUtil.setFieldValue(targets, "operateLogService", operateLog);
		ReflectUtil.setFieldValue(targets, "m", messages);
		var controller = new CrowdSecGuardController() {
			@Override
			public Admin getAdmin() {
				return admin;
			}
		};
		controller.crowdSecController = bans;
		controller.operateLogService = operateLog;
		controller.crowdSecTargetService = targets;
		return controller;
	}

	/** 實際輸出的 JSON 裡的 obj */
	private static JSONObject jsonObj(JsonResult result) {
		return JSONUtil.parseObj(ONode.serialize(result)).getJSONObject("obj");
	}

	@Test
	void targetsApplyLogsEachSuccess() throws Exception {
		String password = TestEnv.fixturePass("crowdsec-machine");
		InMemorySqlHelper sql = new InMemorySqlHelper();
		Admin admin = new Admin();
		admin.setName("boss");
		admin.setType(0);
		List<Boolean> superAdmins = new ArrayList<>();
		try (FakeLapi lapi = new FakeLapi("nginxwebui", password, "bouncer-key-0123456789")) {
			var controller = targetsController(lapi, password, sql, admin, superAdmins);
			lapi.decisionsJson = "[{\"id\":1,\"scope\":\"Ip\",\"value\":\"192.0.2.7\"}]";

			JsonResult result = controller.targetsApply("ban", "198.51.100.24\n203.0.113.0/28\n192.0.2.7", "", "scan");

			assertTrue(result.isSuccess());
			JSONObject obj = jsonObj(result);
			assertEquals(Set.of("done", "failed"), obj.keySet());
			assertEquals(0, obj.getJSONArray("failed").size());
			JSONArray done = obj.getJSONArray("done");
			assertEquals(3, done.size());
			assertEquals(Set.of("value", "skipped", "denyConflicts", "allowExact"), done.getJSONObject(0).keySet());
			assertEquals("198.51.100.24", done.getJSONObject(0).getStr("value"));
			assertEquals(false, done.getJSONObject(0).getBool("skipped"));
			assertEquals("203.0.113.0/28", done.getJSONObject(1).getStr("value"));
			assertEquals("192.0.2.7", done.getJSONObject(2).getStr("value"));
			assertEquals(true, done.getJSONObject(2).getBool("skipped"));
			List<OperateLog> logs = sql.findAll(OperateLog.class);
			assertEquals(List.of("[CrowdSec] ban 198.51.100.24 4h (scan)", "[CrowdSec] ban 203.0.113.0/28 4h (scan)"),
					logs.stream().map(OperateLog::getAfterConf).toList());
			assertTrue(logs.stream().allMatch(l -> "boss".equals(l.getAdminName())));

			// 單筆封鎖端點的紀錄與批次的相同
			assertTrue(controller.ban("198.51.100.24", "", "scan").isSuccess());
			assertEquals(logs.get(0).getAfterConf(), sql.findAll(OperateLog.class).get(2).getAfterConf());

			lapi.postAlertsStatus = 503;
			admin.setType(1);
			JSONObject failed = jsonObj(controller.targetsApply("ban", "198.51.100.30", null, null));
			assertEquals(0, failed.getJSONArray("done").size());
			assertEquals(Set.of("value", "msg"), failed.getJSONArray("failed").getJSONObject(0).keySet());
			assertEquals("198.51.100.30", failed.getJSONArray("failed").getJSONObject(0).getStr("value"));
			assertEquals("連不到 CrowdSec", failed.getJSONArray("failed").getJSONObject(0).getStr("msg"));

			JsonResult invalid = controller.targetsApply("ban", "198.51.100.31\nexample.com", null, null);
			assertFalse(invalid.isSuccess());
			assertEquals("無效的 IP 或 CIDR", invalid.getMsg());
			assertEquals(3, sql.findAll(OperateLog.class).size());
			assertEquals(List.of(true, false, false), superAdmins);
		}
	}

	/** sessionType：session 帳號的類型，空白表示沒有 session；currentType：getAdmin() 帳號的類型；0 是超級管理員 */
	@ParameterizedTest
	@CsvSource({ "1, true, 0, false", ", true, 0, false", ", false, 0, true", "0, true, 1, true" })
	void applyRoleComesFromSession(Integer sessionType, boolean withCreditKey, int currentType, boolean expected)
			throws Exception {
		String password = TestEnv.fixturePass("crowdsec-machine");
		InMemorySqlHelper sql = new InMemorySqlHelper();
		Admin current = new Admin();
		current.setName("boss");
		current.setType(currentType);
		var ctx = new FakeContext("/adminPage/crowdsecGuard/targets/apply");
		if (sessionType != null) {
			Admin login = new Admin();
			login.setName("login");
			login.setType(sessionType);
			ctx.session("admin", login);
		}
		if (withCreditKey) {
			ctx.param("creditKey", "node");
		}
		List<Boolean> superAdmins = new ArrayList<>();
		try (FakeLapi lapi = new FakeLapi("nginxwebui", password, "bouncer-key-0123456789")) {
			var controller = targetsController(lapi, password, sql, current, superAdmins);

			JsonResult result = Context.currentWith(ctx,
					() -> controller.targetsApply("ban", "198.51.100.24", null, null));

			assertTrue(result.isSuccess());
			assertEquals(List.of(expected), superAdmins);
			// 操作紀錄的名字仍照 getAdmin()
			assertEquals(List.of("boss"), sql.findAll(OperateLog.class).stream().map(OperateLog::getAdminName).toList());
		}
	}

	/** 替身：每把 creditKey 都對到 owner，並把收到的鍵記進 keys */
	private static AdminService creditKeyOwner(Admin owner, List<String> keys) {
		return new AdminService() {
			@Override
			public Admin getByCreditKey(String creditKey) {
				keys.add(creditKey);
				return owner;
			}
		};
	}

	/**
	 * header：操作者角色標頭；body：本文的 operatorSuperAdmin；兩欄空白都表示不帶。
	 * ownerType：creditKey 帳號的類型，空白表示查無帳號；其餘欄位同 applyRoleComesFromSession。
	 * getAdmin() 會先看 token 標頭，可能是另一個帳號；第 2 到 8 例它都是超管而預期 false，退回去看它就會失敗
	 */
	@ParameterizedTest
	@CsvSource({ ", true, true, , 0, 1, true", ", true, true, , 1, 0, false", ", true, true, , , 0, false",
			", true, , true, 0, 0, false", ", true, , , 0, 0, false", ", true, false, true, 0, 0, false",
			", true, TRUE, , 0, 0, false", "1, true, true, , 0, 0, false", ", false, true, , 0, 1, false" })
	void applyRoleFromForwardedOperator(Integer sessionType, boolean withCreditKey, String header, String body,
			Integer ownerType, int currentType, boolean expected) throws Exception {
		String password = TestEnv.fixturePass("crowdsec-machine");
		InMemorySqlHelper sql = new InMemorySqlHelper();
		Admin current = new Admin();
		current.setName("boss");
		current.setType(currentType);
		Admin owner = null;
		if (ownerType != null) {
			owner = new Admin();
			owner.setName("owner");
			owner.setType(ownerType);
		}
		var ctx = new FakeContext("/adminPage/crowdsecGuard/targets/apply")
				.header(AppFilter.OPERATOR_SUPER_HEADER, header).param("operatorSuperAdmin", body);
		if (sessionType != null) {
			Admin login = new Admin();
			login.setName("login");
			login.setType(sessionType);
			ctx.session("admin", login);
		}
		if (withCreditKey) {
			ctx.param("creditKey", "node");
		}
		List<Boolean> superAdmins = new ArrayList<>();
		List<String> keys = new ArrayList<>();
		try (FakeLapi lapi = new FakeLapi("nginxwebui", password, "bouncer-key-0123456789")) {
			var controller = targetsController(lapi, password, sql, current, superAdmins);
			ReflectUtil.setFieldValue(controller, "adminService", creditKeyOwner(owner, keys));

			JsonResult result = Context.currentWith(ctx,
					() -> controller.targetsApply("ban", "198.51.100.24", null, null));

			assertTrue(result.isSuccess());
			assertEquals(List.of(expected), superAdmins);
			// 沒有 session、帶 creditKey 而且標頭是精確的 true 時才查 creditKey 的帳號
			boolean looksUp = sessionType == null && withCreditKey && "true".equals(header);
			assertEquals(looksUp ? List.of("node") : List.of(), keys);
		}
	}

	@Test
	void targetsPreviewReturnsCounts() throws Exception {
		String password = TestEnv.fixturePass("crowdsec-machine");
		InMemorySqlHelper sql = new InMemorySqlHelper();
		try (FakeLapi lapi = new FakeLapi("nginxwebui", password, "bouncer-key-0123456789")) {
			var controller = targetsController(lapi, password, sql, new Admin(), new ArrayList<>());

			var ctx = new FakeContext("/adminPage/crowdsecGuard/targets/preview");
			JsonResult result = Context.currentWith(ctx,
					() -> controller.targetsPreview("ban", "198.51.100.24\n\n203.0.113.0/28\n198.51.100.24/32"));
			assertTrue(result.isSuccess());
			assertTrue(ctx.getRendered());
			JSONObject obj = JSONUtil.parseObj(ctx.outputText()).getJSONObject("obj");
			assertEquals(1, obj.getInt("ips"));
			assertEquals(1, obj.getInt("ranges"));
			assertEquals(2, obj.getJSONArray("items").size());
			assertEquals("198.51.100.24", obj.getJSONArray("items").getJSONObject(0).getStr("value"));
			assertEquals("ip", obj.getJSONArray("items").getJSONObject(0).getStr("kind"));
			assertEquals("203.0.113.0/28", obj.getJSONArray("items").getJSONObject(1).getStr("value"));
			assertEquals("range", obj.getJSONArray("items").getJSONObject(1).getStr("kind"));
			// 沒有無效行時 invalidLine 是 null，欄位仍在
			var node = ONode.ofJson(ctx.outputText()).get("obj");
			assertTrue(node.hasKey("invalidLine"));
			assertTrue(node.get("invalidLine").isNull());

			var invalidCtx = new FakeContext("/adminPage/crowdsecGuard/targets/preview");
			Context.currentWith(invalidCtx, () -> controller.targetsPreview("ban", "198.51.100.24\n203.0.113.999"));
			JSONObject invalid = JSONUtil.parseObj(invalidCtx.outputText()).getJSONObject("obj");
			assertEquals(2, invalid.getInt("invalidLine"));
			assertEquals(0, invalid.getJSONArray("items").size());

			lapi.decisionsStatus = 503;
			var failedCtx = new FakeContext("/adminPage/crowdsecGuard/targets/preview");
			JsonResult failed = Context.currentWith(failedCtx, () -> controller.targetsPreview("ban", "198.51.100.24"));
			assertFalse(failed.isSuccess());
			assertEquals("連不到 CrowdSec", failed.getMsg());
			assertFalse(failedCtx.getRendered());
			assertEquals(List.of(), sql.findAll(OperateLog.class));
		}
	}

	/** 超過 200 項時兩個端點都回專用的 status，呼叫端才能和其他錯誤分開；其他錯誤維持 500 */
	@Test
	void targetsReportTooManyStatus() throws Exception {
		String password = TestEnv.fixturePass("crowdsec-machine");
		InMemorySqlHelper sql = new InMemorySqlHelper();
		Admin admin = new Admin();
		admin.setName("boss");
		admin.setType(0);
		StringBuilder over = new StringBuilder();
		for (int i = 1; i <= 201; i++) {
			over.append("10.0.0.").append(i).append('\n');
		}
		try (FakeLapi lapi = new FakeLapi("nginxwebui", password, "bouncer-key-0123456789")) {
			var controller = targetsController(lapi, password, sql, admin, new ArrayList<>());

			for (JsonResult tooMany : List.of(controller.targetsPreview("ban", over.toString()),
					controller.targetsApply("ban", over.toString(), null, null))) {
				assertFalse(tooMany.isSuccess());
				assertEquals("WAF_TOO_MANY_TARGETS", tooMany.getStatus());
				assertEquals("CrowdSec 請求失敗", tooMany.getMsg());
			}
			for (JsonResult badAction : List.of(controller.targetsPreview("delete", "198.51.100.24"),
					controller.targetsApply("delete", "198.51.100.24", null, null))) {
				assertFalse(badAction.isSuccess());
				assertEquals("500", badAction.getStatus());
			}

			// 沒有封鎖任何一項，也沒有紀錄
			assertTrue(lapi.alertBodies.isEmpty());
			assertEquals(List.of(), sql.findAll(OperateLog.class));
		}
	}
}
