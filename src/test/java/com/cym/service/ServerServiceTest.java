package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** E-628：編輯 server 時 location 描述先用舊 id 對回，再退回 path＋type；寫入前清掉送來的 id。 */
class ServerServiceTest {
	private InMemorySqlHelper sql;
	private ServerService service;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		service = new ServerService();
		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
	}

	@Test
	void locationDescrFollowsIdWhenPathOrTypeChanges() {
		seedServer("s1");
		seedLocation("s1", "L1", "/a", 0, "d");

		service.addOver(server("s1"), "[]", locations(sent("L1", "/b", 0)));

		List<Location> now = stored("s1");
		assertEquals(1, now.size());
		assertEquals("/b", now.get(0).getPath());
		assertEquals("d", now.get(0).getDescr());
		assertNotEquals("L1", now.get(0).getId());

		String keptId = now.get(0).getId();
		service.addOver(server("s1"), "[]", locations(sent(keptId, "/b", 1)));

		now = stored("s1");
		assertEquals(1, now.size());
		assertEquals(1, now.get(0).getType());
		assertEquals("d", now.get(0).getDescr());
	}

	@Test
	void locationDescrFallsBackToPathAndType() {
		seedServer("s1");
		seedLocation("s1", "L1", "/a", 0, "d");

		service.addOver(server("s1"), "[]", locations(sent(null, "/a", 0)));
		assertEquals("d", stored("s1").get(0).getDescr());

		service.addOver(server("s1"), "[]", locations(sent("no-such-id", "/a", 0)));
		assertEquals("d", stored("s1").get(0).getDescr());
	}

	@Test
	void idMatchWinsOverPathMatch() {
		seedServer("s1");
		seedLocation("s1", "L1", "/a", 0, "d1");
		seedLocation("s1", "L2", "/b", 0, "d2");

		service.addOver(server("s1"), "[]", locations(sent("L1", "/b", 0)));

		assertEquals("d1", stored("s1").get(0).getDescr());
	}

	@Test
	void idMatchWithoutDescrDoesNotFallBack() {
		seedServer("s1");
		seedLocation("s1", "L1", "/a", 0, null);
		seedLocation("s1", "L2", "/b", 0, "d2");

		service.addOver(server("s1"), "[]", locations(sent("L1", "/b", 0)));

		assertNull(stored("s1").get(0).getDescr());
	}

	@Test
	void locationIdOfAnotherServerIsIgnored() {
		seedServer("s1");
		seedServer("s2");
		seedLocation("s2", "L2", "/p", 0, "x");

		service.addOver(server("s1"), "[]", locations(sent("L2", "/q", 0)));

		List<Location> mine = stored("s1");
		assertEquals(1, mine.size());
		assertNull(mine.get(0).getDescr());
		Location other = sql.findById("L2", Location.class);
		assertNotNull(other);
		assertEquals("s2", other.getServerId());
		assertEquals("/p", other.getPath());
		assertEquals("x", other.getDescr());
	}

	@Test
	void locationIdIsClearedBeforeInsert() {
		seedServer("s1");

		service.addOver(server("s1"), "[]", locations(sent("ext-1", "/a", 0)));

		List<Location> now = stored("s1");
		assertEquals(1, now.size());
		assertNotEquals("ext-1", now.get(0).getId());
	}

	@Test
	void locationParamsStayOnNewLocationId() {
		seedServer("s1");
		Location l = sent("ext-1", "/a", 0);
		l.setLocationParamJson("[{\"name\":\"proxy_read_timeout\",\"value\":\"60s\"}]");

		service.addOver(server("s1"), "[]", locations(l));

		Location now = stored("s1").get(0);
		List<Param> params = sql.findAll(Param.class);
		assertEquals(1, params.size());
		assertEquals(now.getId(), params.get(0).getLocationId());
		assertNotEquals("ext-1", params.get(0).getLocationId());
	}

	@Test
	void nullPathOrTypeDoesNotThrow() {
		seedServer("s1");
		seedLocation("s1", "L1", null, null, "old");

		assertDoesNotThrow(() -> service.addOver(server("s1"), "[]", locations(sent(null, "/x", 0))));

		assertNull(stored("s1").get(0).getDescr());

		// path 相同、只有舊 type 為 null：不可在比 type 時丟例外
		seedServer("s3");
		seedLocation("s3", "L3", "/x", null, "old");
		assertDoesNotThrow(() -> service.addOver(server("s3"), "[]", locations(sent(null, "/x", 0))));
		assertNull(stored("s3").get(0).getDescr());
	}

	@Test
	void sentLocationDescrIsNotAdopted() {
		seedServer("s1");
		seedLocation("s1", "L1", "/a", 0, "d");
		Location withDescr = sent(null, "/a", 0);
		withDescr.setDescr("x");

		service.addOver(server("s1"), "[]", locations(withDescr));
		assertEquals("d", stored("s1").get(0).getDescr());

		Location unmatched = sent(null, "/zzz", 0);
		unmatched.setDescr("x");
		service.addOver(server("s1"), "[]", locations(unmatched));
		assertNull(stored("s1").get(0).getDescr());
	}

	@Test
	void oversizedStoredLocationDescrSurvivesEdit() {
		seedServer("s1");
		String longDescr = "字".repeat(1500);
		seedLocation("s1", "L1", "/a", 0, longDescr);

		service.addOver(server("s1"), "[]", locations(sent("L1", "/b", 0)));

		List<Location> now = stored("s1");
		assertEquals(1, now.size());
		assertEquals("/b", now.get(0).getPath());
		assertEquals(longDescr, now.get(0).getDescr());
	}

	@Test
	void claimedOldLocationIsNotCopiedByPathFallback() {
		seedServer("s1");
		seedLocation("s1", "L1", "/a", 0, "d");

		service.addOver(server("s1"), "[]", locations(sent("L1", "/b", 0), sent(null, "/a", 0)));
		assertEquals("d", descrOf("/b"));
		assertNull(descrOf("/a"));

		seedServer("s2");
		seedLocation("s2", "L1", "/a", 0, "d");
		service.addOver(server("s2"), "[]", locations(sent(null, "/a", 0), sent("L1", "/b", 0)));
		List<Location> now = stored("s2");
		assertEquals(2, now.size());
		for (Location l : now) {
			assertEquals("/b".equals(l.getPath()) ? "d" : null, l.getDescr());
		}
	}

	private static final String SCHEME_IF = "if ($scheme = http) { return 301 https://$host$request_uri; }";

	/** E-629：把 body 包進一個 server（含一個 proxy_pass 的 location）寫成設定檔 */
	private Path confOf(Path dir, String... bodies) throws Exception {
		StringBuilder sb = new StringBuilder();
		int i = 0;
		for (String body : bodies) {
			sb.append("server { server_name s").append(i++).append(".test; ").append(body)
					.append(" location / { proxy_pass http://127.0.0.1:1; } }\n");
		}
		Path file = dir.resolve("import" + System.nanoTime() + ".conf");
		Files.writeString(file, sb.toString());
		return file;
	}

	private Server importOne(Path dir, String body) throws Exception {
		service.importServer(confOf(dir, body).toString());
		List<Server> all = sql.findAll(Server.class);
		assertEquals(1, all.size());
		return all.get(0);
	}

	@Test
	void importLocationRewriteIsNotRedirect(@TempDir Path dir) throws Exception {
		Server s = importOne(dir, "listen 443 ssl; location /x { rewrite ^/a /b; proxy_pass http://127.0.0.1:2; }");
		assertEquals(0, s.getRewrite());
	}

	@Test
	void importWithoutListenDefaultsTo80(@TempDir Path dir) throws Exception {
		Server s = importOne(dir, "");
		assertEquals("80", s.getListen());
		assertEquals(0, s.getSsl());
		assertEquals(0, s.getRewrite());
		assertEquals(0, s.getIpv6());
	}

	@Test
	void importRewriteNeedsPlainListen(@TempDir Path dir) throws Exception {
		Server s = importOne(dir, "listen 443 ssl; " + SCHEME_IF);
		assertEquals(0, s.getRewrite());
	}

	@Test
	void importRewriteDirectiveInsideIfCounts(@TempDir Path dir) throws Exception {
		Server s = importOne(dir, "listen 80; listen 443 ssl; if ($scheme = http) { rewrite ^ https://$host$request_uri permanent; }");
		assertEquals(1, s.getRewrite());
		assertEquals("80", s.getRewriteListen());
	}

	private ServerService.ImportResult importResultOf(Path dir, String... bodies) throws Exception {
		return service.importServer(confOf(dir, bodies).toString());
	}

	private Server onlyServer() {
		List<Server> all = sql.findAll(Server.class);
		assertEquals(1, all.size());
		return all.get(0);
	}

	@Test
	void importPicksSslListenAndRewrite(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = importResultOf(dir,
				"listen 80; listen 443 ssl; ssl_certificate /a.pem; ssl_certificate_key /a.key; " + SCHEME_IF);
		Server s = onlyServer();
		assertEquals("443", s.getListen());
		assertEquals(1, s.getSsl());
		assertEquals(1, s.getRewrite());
		assertEquals("80", s.getRewriteListen());
		assertEquals("/a.pem", s.getPem());
		assertEquals("/a.key", s.getKey());
		assertEquals(0, r.unusedListens);
		assertEquals(1, r.imported);
		assertEquals(0, r.duplicate);
		assertEquals(0, r.invalid);
	}

	@Test
	void importFirstPlainListenWinsOthersUnused(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = importResultOf(dir, "listen 80; listen 8080; listen 9090;");
		Server s = onlyServer();
		assertEquals("80", s.getListen());
		assertEquals(0, s.getSsl());
		assertEquals(2, r.unusedListens);
	}

	@Test
	void importIpv6TwinSetsIpv6(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = importResultOf(dir, "listen 443 ssl; listen [::]:443 ssl;");
		Server s = onlyServer();
		assertEquals("443", s.getListen());
		assertEquals(1, s.getIpv6());
		assertEquals(0, r.unusedListens);
	}

	@Test
	void importPureIpv6KeepsBracketListen(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = importResultOf(dir, "listen [::]:443 ssl;");
		Server s = onlyServer();
		assertEquals("[::]:443", s.getListen());
		assertEquals(1, s.getSsl());
		assertEquals(0, s.getIpv6());
		assertEquals(0, r.unusedListens);

		sql.deleteByQuery(new com.cym.sqlhelper.utils.ConditionAndWrapper(), Server.class);
		r = importResultOf(dir, "listen [::]:80; listen [::]:443 ssl;");
		s = onlyServer();
		assertEquals("[::]:443", s.getListen());
		assertEquals(0, s.getIpv6());
		assertEquals(1, r.unusedListens);
	}

	@Test
	void importIpv6OtherPortIsUnused(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = importResultOf(dir, "listen 443 ssl; listen [::]:8443 ssl;");
		assertEquals(0, onlyServer().getIpv6());
		assertEquals(1, r.unusedListens);
	}

	@Test
	void importRewriteNeedsSchemeIfPointingToHttps(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = importResultOf(dir,
				"listen 80; listen 443 ssl; if ($host = a.test) { return 301 https://b.test; }");
		assertEquals(0, onlyServer().getRewrite());
		assertEquals(1, r.unusedListens);

		sql.deleteByQuery(new com.cym.sqlhelper.utils.ConditionAndWrapper(), Server.class);
		importResultOf(dir, "listen 80; listen 443 ssl; if ($scheme = http) { return 403; }");
		assertEquals(0, onlyServer().getRewrite());
	}

	@Test
	void importRewriteTwinIpv6RowConsumed(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = importResultOf(dir,
				"listen 80; listen [::]:80; listen 443 ssl; listen [::]:443 ssl; " + SCHEME_IF);
		Server s = onlyServer();
		assertEquals("443", s.getListen());
		assertEquals(1, s.getIpv6());
		assertEquals(1, s.getRewrite());
		assertEquals("80", s.getRewriteListen());
		assertEquals(0, r.unusedListens);

		sql.deleteByQuery(new com.cym.sqlhelper.utils.ConditionAndWrapper(), Server.class);
		r = importResultOf(dir, "listen 80; listen [::]:80; listen 443 ssl; " + SCHEME_IF);
		assertEquals(0, onlyServer().getIpv6());
		assertEquals(1, r.unusedListens);
	}

	@Test
	void importSslOnlyFromMainListen(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = importResultOf(dir, "listen 80; listen [::]:443 ssl; listen 8443 http2;");
		Server s = onlyServer();
		assertEquals("80", s.getListen());
		assertEquals(0, s.getSsl());
		assertEquals(0, s.getIpv6());
		assertEquals(1, s.getHttp2());
		assertEquals(2, r.unusedListens);
	}

	@Test
	void importEachListenHasOneRole(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = importResultOf(dir, "listen 80; listen 443 ssl; listen 8443 ssl; " + SCHEME_IF);
		Server s = onlyServer();
		assertEquals("443", s.getListen());
		assertEquals("80", s.getRewriteListen());
		assertEquals(1, r.unusedListens);
	}

	@Test
	void importKeepsFileOrder(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = importResultOf(dir, "listen 80;", "listen 81;");
		assertEquals(2, r.imported);
		Server a = null;
		Server b = null;
		for (Server s : sql.findAll(Server.class)) {
			if ("s0.test".equals(s.getServerName())) {
				a = s;
			} else if ("s1.test".equals(s.getServerName())) {
				b = s;
			}
		}
		assertNotNull(a);
		assertNotNull(b);
		assertTrue(a.getSeq() > b.getSeq());
	}

	private Path rawConf(Path dir, String text) throws Exception {
		Path file = dir.resolve("raw" + System.nanoTime() + ".conf");
		Files.writeString(file, text);
		return file;
	}

	private static String block(String name, String body) {
		return "server { " + (name == null ? "" : "server_name " + name + "; ") + body + " }\n";
	}

	private static final String ROOT_LOC = "location / { proxy_pass http://127.0.0.1:1; }";

	private void seedHttp(String name, String listen, Integer proxyType) {
		Server s = new Server();
		s.setProxyType(proxyType);
		s.setServerName(name);
		s.setListen(listen);
		sql.insertOrUpdate(s);
	}

	@Test
	void importSkipsInvalidAndReportsCounts(@TempDir Path dir) throws Exception {
		Path file = rawConf(dir, block("a.test", "listen 18631; " + ROOT_LOC) + block("bad.test", "listen 99999; " + ROOT_LOC)
				+ block("b.test", "listen 18632; " + ROOT_LOC));
		ServerService.ImportResult r = service.importServer(file.toString());
		assertEquals(2, r.imported);
		assertEquals(0, r.duplicate);
		assertEquals(1, r.invalid);
		assertEquals(0, r.unusedListens);
		assertEquals(2, sql.findAll(Server.class).size());

		r = service.importServer(file.toString());
		assertEquals(0, r.imported);
		assertEquals(2, r.duplicate);
		assertEquals(1, r.invalid);
		assertEquals(2, sql.findAll(Server.class).size());
	}

	@Test
	void reimportSkipsDuplicates(@TempDir Path dir) throws Exception {
		Path file = rawConf(dir, block("a.test", "listen 18631; " + ROOT_LOC) + block("bad.test", "listen 99999; " + ROOT_LOC)
				+ block("b.test", "listen 18632; " + ROOT_LOC));
		service.importServer(file.toString());
		ServerService.ImportResult r = service.importServer(file.toString());
		assertEquals(0, r.imported);
		assertEquals(2, r.duplicate);
		assertEquals(1, r.invalid);
		assertEquals(2, sql.findAll(Server.class).size());
	}

	@Test
	void importFirstOfSameFileWins(@TempDir Path dir) throws Exception {
		Path file = rawConf(dir, block("a.test", "listen 80; location /one { proxy_pass http://127.0.0.1:1; }")
				+ block("a.test", "listen 80; location /two { proxy_pass http://127.0.0.1:1; }"));
		ServerService.ImportResult r = service.importServer(file.toString());
		assertEquals(1, r.imported);
		assertEquals(1, r.duplicate);
		Server kept = onlyServer();
		List<Location> locations = stored(kept.getId());
		assertEquals(1, locations.size());
		assertEquals("/one", locations.get(0).getPath());
	}

	@Test
	void importBlankNamesWithSameListenAreDuplicates(@TempDir Path dir) throws Exception {
		Path file = rawConf(dir, block(null, "listen 80; " + ROOT_LOC) + block(null, "listen 80; " + ROOT_LOC));
		ServerService.ImportResult r = service.importServer(file.toString());
		assertEquals(1, r.imported);
		assertEquals(1, r.duplicate);
		assertEquals(1, sql.findAll(Server.class).size());
	}

	@Test
	void importDedupeComparesHttpServersOnly(@TempDir Path dir) throws Exception {
		seedHttp(null, "80", 0);
		seedHttp("", "81", 1);
		seedHttp("a.test b.test", "82", 0);
		Path file = rawConf(dir, block(null, "listen 80; " + ROOT_LOC) + block(null, "listen 81; " + ROOT_LOC)
				+ "server { server_name a.test\tb.test; listen 82; " + ROOT_LOC + " }\n");
		ServerService.ImportResult r = service.importServer(file.toString());
		assertEquals(1, r.imported);
		assertEquals(2, r.duplicate);
		assertEquals(0, r.invalid);
		assertEquals(4, sql.findAll(Server.class).size());
	}

	@Test
	void importSkippedServerListensNotCounted(@TempDir Path dir) throws Exception {
		seedHttp("dup.test", "80", 0);
		Path file = rawConf(dir, block("bad.test", "listen 99999; listen 81; listen 82; " + ROOT_LOC)
				+ block("dup.test", "listen 80; listen 8080; listen 9090; " + ROOT_LOC));
		ServerService.ImportResult r = service.importServer(file.toString());
		assertEquals(0, r.imported);
		assertEquals(1, r.duplicate);
		assertEquals(1, r.invalid);
		assertEquals(0, r.unusedListens);
	}

	@Test
	void importInvalidLocationSkipsWholeServer(@TempDir Path dir) throws Exception {
		Path file = rawConf(dir, block("a.test", "listen 80; location /ok { proxy_pass http://127.0.0.1:1; } location /a /b { root /w; }"));
		ServerService.ImportResult r = service.importServer(file.toString());
		assertEquals(0, r.imported);
		assertEquals(1, r.invalid);
		assertEquals(0, sql.findAll(Server.class).size());
		assertEquals(0, sql.findAll(Location.class).size());
	}

	@Test
	void importIgnoresLocationsThatAreNotWritten(@TempDir Path dir) throws Exception {
		Path file = rawConf(dir, block("a.test", "listen 80; location /a /b { return 204; }"));
		ServerService.ImportResult r = service.importServer(file.toString());
		assertEquals(1, r.imported);
		assertEquals(0, r.invalid);
		assertEquals(1, sql.findAll(Server.class).size());
		assertEquals(0, sql.findAll(Location.class).size());
	}

	@Test
	void importOverCapOrBadRewriteListenIsInvalid(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = service.importServer(rawConf(dir, block("a.test", "listen 1-4097; " + ROOT_LOC)).toString());
		assertEquals(1, r.invalid);
		assertEquals(0, r.imported);

		r = service.importServer(rawConf(dir, block("b.test", "listen unix:/x; listen 443 ssl; " + SCHEME_IF + " " + ROOT_LOC)).toString());
		assertEquals(1, r.invalid);
		assertEquals(0, r.imported);
		assertEquals(0, sql.findAll(Server.class).size());
	}

	@Test
	void importInvalidEarlierDoesNotShadowLater(@TempDir Path dir) throws Exception {
		Path file = rawConf(dir, block("a.test", "listen 80; location /a /b { root /w; } location /first { proxy_pass http://127.0.0.1:1; }")
				+ block("a.test", "listen 80; location /second { proxy_pass http://127.0.0.1:1; }"));
		ServerService.ImportResult r = service.importServer(file.toString());
		assertEquals(1, r.imported);
		assertEquals(1, r.invalid);
		assertEquals(0, r.duplicate);
		List<Location> locations = stored(onlyServer().getId());
		assertEquals(1, locations.size());
		assertEquals("/second", locations.get(0).getPath());
	}

	@Test
	void importInvalidServerFieldSkipsWholeServer(@TempDir Path dir) throws Exception {
		for (String body : new String[] { "listen [zz]:80;", "listen 443 ssl; ssl_certificate \"/a{b}.pem\";" }) {
			ServerService.ImportResult r = service.importServer(rawConf(dir, block("a.test", body + " " + ROOT_LOC)).toString());
			assertEquals(0, r.imported, body);
			assertEquals(1, r.invalid, body);
			assertEquals(0, r.duplicate, body);
			assertEquals(0, sql.findAll(Server.class).size(), body);
			assertEquals(0, sql.findAll(Location.class).size(), body);
		}
	}

	@Test
	void importRewriteNeedsSslMainListen(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = importResultOf(dir, "listen 80; " + SCHEME_IF);
		Server s = onlyServer();
		assertEquals(0, s.getSsl());
		assertEquals(0, s.getRewrite());
		assertNull(s.getRewriteListen());
		assertEquals(0, r.unusedListens);
	}

	@Test
	void importRewriteIgnoresIpv6OnlyPlainListen(@TempDir Path dir) throws Exception {
		ServerService.ImportResult r = importResultOf(dir, "listen 443 ssl; listen [::]:80; " + SCHEME_IF);
		Server s = onlyServer();
		assertEquals("443", s.getListen());
		assertEquals(0, s.getRewrite());
		assertNull(s.getRewriteListen());
		assertEquals(0, s.getIpv6());
		assertEquals(1, r.unusedListens);
	}

	@Test
	void importUnparsableFileWritesNothing(@TempDir Path dir) throws Exception {
		Path file = rawConf(dir, "server {\n listen ;\n");
		assertThrows(Exception.class, () -> service.importServer(file.toString()));
		assertEquals(0, sql.findAll(Server.class).size());
	}

	private String descrOf(String path) {
		for (Location l : stored("s1")) {
			if (path.equals(l.getPath())) {
				return l.getDescr();
			}
		}
		throw new AssertionError("no location " + path);
	}

	private void seedServer(String id) {
		Server s = server(id);
		sql.insertOrUpdate(s);
	}

	private static Server server(String id) {
		Server s = new Server();
		s.setId(id);
		s.setProxyType(0);
		s.setListen("80");
		return s;
	}

	/** 舊資料直接寫入（InMemorySqlHelper 沿用指定的 id）；新資料另外 new，不與舊資料共用參考 */
	private void seedLocation(String serverId, String id, String path, Integer type, String descr) {
		Location l = new Location();
		l.setId(id);
		l.setServerId(serverId);
		l.setPath(path);
		l.setType(type);
		l.setDescr(descr);
		sql.insertOrUpdate(l);
	}

	private static Location sent(String id, String path, Integer type) {
		Location l = new Location();
		l.setId(id);
		l.setPath(path);
		l.setType(type);
		return l;
	}

	private static List<Location> locations(Location... ls) {
		return new ArrayList<>(List.of(ls));
	}

	private List<Location> stored(String serverId) {
		List<Location> out = new ArrayList<>();
		for (Location l : sql.findAll(Location.class)) {
			if (serverId.equals(l.getServerId())) {
				out.add(l);
			}
		}
		return out;
	}

	@Test
	void setSeqSwapsWithoutStderrOutput() {
		Server a = new Server();
		a.setSeq(1L);
		a.setServerName("a.test");
		a.setListen("80");
		sql.insert(a);
		Server b = new Server();
		b.setSeq(2L);
		b.setServerName("b.test");
		b.setListen("81");
		sql.insert(b);

		PrintStream original = System.err;
		ByteArrayOutputStream captured = new ByteArrayOutputStream();
		System.setErr(new PrintStream(captured, true, StandardCharsets.UTF_8));
		try {
			service.setSeq(a.getId(), 1);
		} finally {
			System.setErr(original);
		}

		assertEquals(2L, sql.findById(a.getId(), Server.class).getSeq());
		assertEquals(1L, sql.findById(b.getId(), Server.class).getSeq());
		String output = captured.toString(StandardCharsets.UTF_8);
		assertFalse(output.contains("tagert:"), output);
		assertFalse(output.contains("server:"), output);
	}

	// ───────────── E-746：刪除 server／location 時一併刪它們的參數 ─────────────

	private void seedParam(String name, String serverId, String locationId, String upstreamId) {
		Param p = new Param();
		p.setName(name);
		p.setServerId(serverId);
		p.setLocationId(locationId);
		p.setUpstreamId(upstreamId);
		sql.insert(p);
	}

	/** s1（location L1）與 s2（location L2）各有一筆 server 參數與 location 參數，另有一筆只屬於 upstream */
	private void seedParams() {
		for (String n : List.of("1", "2")) {
			seedServer("s" + n);
			seedLocation("s" + n, "L" + n, "/", 0, null);
			seedParam("server" + n, "s" + n, null, null);
			seedParam("location" + n, null, "L" + n, null);
		}
		seedParam("upstream", null, null, "u1");
	}

	private List<String> paramNames() {
		return sql.findAll(Param.class).stream().map(Param::getName).toList();
	}

	private List<String> serverIds() {
		return sql.findAll(Server.class).stream().map(Server::getId).toList();
	}

	@Test
	void deleteByIdRemovesServerAndLocationParams() {
		seedParams();

		service.deleteById("s1");

		assertEquals(List.of("server2", "location2", "upstream"), paramNames());
		assertEquals(List.of("s2"), serverIds());
		assertEquals(0, stored("s1").size());
		assertEquals(1, stored("s2").size());
	}

	@Test
	void deleteByIdBatchRemovesParamsOfAll() {
		seedParams();

		service.deleteById("s1,s2");

		assertEquals(List.of("upstream"), paramNames());
		assertEquals(List.of(), serverIds());
		assertEquals(0, sql.findAll(Location.class).size());
	}

	@Test
	void deleteByIdOfServerWithoutLocationsKeepsOtherParams() {
		seedParams();
		seedServer("s3");
		seedParam("server3", "s3", null, null);

		service.deleteById("s3");

		assertEquals(List.of("server1", "location1", "server2", "location2", "upstream"), paramNames());
		assertEquals(List.of("s1", "s2"), serverIds());
	}

	@Test
	void deleteByIdIgnoresEmptyIdSegments() {
		seedParams();
		seedParam("emptyServer", "", null, null);
		seedParam("emptyLocation", null, "", null);

		service.deleteById("");
		assertEquals(7, paramNames().size());

		service.deleteById(",s1");
		assertEquals(List.of("server2", "location2", "upstream", "emptyServer", "emptyLocation"), paramNames());
		assertEquals(List.of("s2"), serverIds());
	}

	@Test
	void deleteByIdOfMissingIdIsNoop() {
		seedParams();

		service.deleteById("nope");

		assertEquals(5, paramNames().size());
		assertEquals(List.of("s1", "s2"), serverIds());
		assertEquals(2, sql.findAll(Location.class).size());
	}

	@Test
	void deleteLocationByIdRemovesItsParams() {
		seedParams();
		seedParam("emptyLocation", null, "", null);

		service.deleteLocationById("");
		service.deleteLocationById(null);
		assertEquals(6, paramNames().size());
		assertEquals(2, sql.findAll(Location.class).size());

		service.deleteLocationById("L1");
		assertEquals(List.of("server1", "server2", "location2", "upstream", "emptyLocation"), paramNames());
		assertEquals(0, stored("s1").size());
		assertEquals(1, stored("s2").size());
	}
}
