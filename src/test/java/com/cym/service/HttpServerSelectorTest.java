package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.model.Server;

/** access log 的 $host 會落到哪個 HTTP 站台：依 nginx 選 server 的順序（完全相同 → 前置萬用字元 → 後置萬用字元 → 正規式 → 預設站台）。 */
class HttpServerSelectorTest {
	private final List<Server> servers = new ArrayList<>();

	private Server add(String id, String serverName) {
		Server s = new Server();
		s.setId(id);
		s.setServerName(serverName);
		s.setProxyType(0);
		s.setEnable(true);
		s.setDef(0);
		servers.add(s);
		return s;
	}

	private String select(String host) {
		return new HttpServerSelector(servers).select(host);
	}

	@Test
	void exactNamesAreCaseInsensitiveAndIgnoreTrailingDot() {
		add("first", "first.example.com");
		add("a", "A.Example.com  www.a.example.com");
		assertEquals("a", select("a.example.com"));
		assertEquals("a", select("WWW.A.Example.COM."));
	}

	@Test
	void leadingWildcardMatchesSubdomainsOnly() {
		add("first", "first.example.com");
		add("w", "*.example.com");
		assertEquals("w", select("www.example.com"));
		assertEquals("w", select("a.b.example.com"));
		// 不含 example.com 本身，落到預設站台（第一個）
		assertEquals("first", select("example.com"));
	}

	@Test
	void dotPrefixedNameAlsoCoversTheBareDomain() {
		add("first", "first.example.com");
		add("d", ".example.org");
		assertEquals("d", select("example.org"));
		assertEquals("d", select("www.example.org"));
		assertEquals("first", select("badexample.org"));
	}

	@Test
	void trailingWildcardMatchesAnyTopLevel() {
		add("first", "first.example.com");
		add("t", "www.example.*");
		assertEquals("t", select("www.example.net"));
		assertEquals("t", select("www.example.co.uk"));
		assertEquals("first", select("mail.example.net"));
	}

	@Test
	void regexNamesUseFindAndSupportNamedGroups() {
		add("first", "first.example.com");
		add("r", "~^(?P<sub>shop|blog)\\.example\\.net$");
		add("ci", "~*^API\\.example\\.net$");
		assertEquals("r", select("shop.example.net"));
		assertEquals("ci", select("api.example.net"));
		assertEquals("first", select("www.example.net"));
	}

	@Test
	void exactBeatsWildcardAndRegex() {
		add("regex", "~example\\.com$");
		add("wild", "*.example.com");
		add("exact", "www.example.com");
		assertEquals("exact", select("www.example.com"));
	}

	@Test
	void longestLeadingWildcardWins() {
		add("short", "*.example.com");
		add("long", "*.shop.example.com");
		assertEquals("long", select("a.shop.example.com"));
		assertEquals("short", select("a.blog.example.com"));
	}

	@Test
	void leadingWildcardBeatsTrailingWildcardAndTrailingBeatsRegex() {
		add("regex", "~^www\\.");
		add("tail", "www.example.*");
		add("head", "*.example.com");
		assertEquals("head", select("www.example.com"));
		assertEquals("tail", select("www.example.net"));
		assertEquals("regex", select("www.other.net"));
	}

	@Test
	void longestTrailingWildcardWins() {
		add("short", "www.*");
		add("long", "www.example.*");
		assertEquals("long", select("www.example.net"));
		assertEquals("short", select("www.other.net"));
	}

	@Test
	void firstMatchingRegexInServerOrderWins() {
		add("r1", "~\\.example\\.com$");
		add("r2", "~^www\\.");
		assertEquals("r1", select("www.example.com"));
		assertEquals("r2", select("www.example.net"));
	}

	@Test
	void invalidRegexIsSkippedWithoutThrowing() {
		add("bad", "~^(unclosed");
		add("ok", "ok.example.com");
		// 無效的正規式不參與比對；沒有 default_server 時落到第一個站台
		assertEquals("ok", select("ok.example.com"));
		assertEquals("bad", select("(unclosed"));
	}

	@Test
	void unmatchedHostFallsBackToDefaultServer() {
		add("first", "first.example.com");
		Server def = add("def", "_");
		def.setDef(1);
		assertEquals("def", select("nobody.example.com"));
		assertEquals("first", select("first.example.com"));
	}

	@Test
	void withoutDefaultServerTheFirstEnabledServerIsDefault() {
		Server off = add("off", "off.example.com");
		off.setEnable(false);
		add("first", "first.example.com");
		add("second", "second.example.com");
		assertEquals("first", select("nobody.example.com"));
		// 停用的站台不參與比對
		assertEquals("first", select("off.example.com"));
	}

	@Test
	void disabledDefaultServerIsNotDefault() {
		add("first", "first.example.com");
		Server def = add("def", "def.example.com");
		def.setDef(1);
		def.setEnable(false);
		assertEquals("first", select("nobody.example.com"));
	}

	@Test
	void placeholderNamesDoNotParticipate() {
		add("first", "first.example.com");
		add("u", "_ \"\" $hostname");
		assertEquals("first", select("_"));
		assertEquals("first", select("$hostname"));
	}

	@Test
	void invalidWildcardNamesDoNotParticipate() {
		add("first", "first.example.com");
		add("bad", "www.*.example.com * *example.com");
		assertEquals("first", select("www.a.example.com"));
		assertEquals("first", select("aexample.com"));
	}

	@Test
	void noServersSelectNothing() {
		assertNull(select("www.example.com"));
		add("off", "off.example.com").setEnable(false);
		assertNull(select("off.example.com"));
	}

	@Test
	void nullHostSelectsNothing() {
		add("first", "first.example.com");
		assertNull(select(null));
		assertEquals(List.of(), candidates(null));
	}

	private List<String> candidates(String host) {
		return new HttpServerSelector(servers).candidates(host);
	}

	@Test
	void sameExactNameOnTwoServersIsAmbiguous() {
		// 不同 listen 埠的兩個站台都叫 example.com：access log 只有 $host，分不出是哪一個
		add("p80", "example.com").setListen("80");
		add("p8080", "Example.com www.example.com").setListen("8080");
		assertEquals(List.of("p80", "p8080"), candidates("example.com"));
		assertEquals("p80", select("example.com"));
		assertEquals(List.of("p80", "p8080"), candidates("www.example.com"));
	}

	@Test
	void hostnamePrecedenceIsResolvedSeparatelyForEachListenPort() {
		add("wildcard80", "*.example.com").setListen("80");
		add("exact8080", "www.example.com").setListen("8080");
		assertEquals(List.of("wildcard80", "exact8080"), candidates("www.example.com"));
	}

	@Test
	void exactNameBeatsWildcardWithoutAmbiguity() {
		add("wild", "*.example.com");
		add("exact", "www.example.com");
		assertEquals(List.of("exact"), candidates("www.example.com"));
	}

	@Test
	void sameNameOnTheSameListenUsesOnlyTheFirstServer() {
		// nginx 對同一個 listen 上重複的名稱警告 conflicting server name 並忽略後面的站台
		add("first", "example.com");
		add("second", "Example.com other.example.com");
		assertEquals(List.of("first"), candidates("example.com"));
		assertEquals(List.of("second"), candidates("other.example.com"));

		servers.clear();
		add("a80", "example.com").setListen("80");
		add("b80", "example.com").setListen("80");
		add("c8080", "example.com").setListen("8080");
		assertEquals(List.of("a80", "c8080"), candidates("example.com"));
	}

	@Test
	void sameWildcardOnTheSameListenUsesOnlyTheFirstServer() {
		add("first", "first.example.com");
		add("w1", "*.example.com");
		add("w2", ".example.com");
		add("long", "*.shop.example.com");
		assertEquals(List.of("w1"), candidates("www.example.com"));
		// 較長的萬用字元仍勝出
		assertEquals(List.of("long"), candidates("a.shop.example.com"));
		// .example.com 另外涵蓋 example.com 本身，*.example.com 不涵蓋
		assertEquals(List.of("w2"), candidates("example.com"));

		servers.clear();
		add("t1", "www.example.*");
		add("t2", "www.example.*");
		assertEquals(List.of("t1"), candidates("www.example.net"));
	}

	@Test
	void firstMatchingRegexIsTheOnlyCandidate() {
		add("r1", "~^shop\\.");
		add("r2", "~^shop\\.");
		add("r3", "~\\.example\\.com$");
		assertEquals(List.of("r1"), candidates("shop.example.com"));
		assertEquals(List.of("r3"), candidates("blog.example.com"));
		servers.clear();
		add("cs", "~^api\\.");
		add("ci", "~*^api\\.");
		assertEquals(List.of("cs"), candidates("api.example.com"));
	}

	@Test
	void regexWithUppercaseLetterIsCaseInsensitiveLikeNginx() {
		add("first", "first.example.com");
		// host 一律轉小寫後比對；nginx 看到式子裡有大寫字母就改成不分大小寫，否則這個式子永遠比不中
		add("upper", "~^Shop\\.example\\.net$");
		assertEquals("upper", select("shop.example.net"));
		assertEquals("upper", select("SHOP.Example.NET"));
	}

	@Test
	void pcreNamedGroupsWithUnderscoresAreAccepted() {
		add("first", "first.example.com");
		add("p", "~^(?P<sub_domain>[a-z]+)\\.example\\.org$");
		add("angle", "~^(?<site_id>\\d+)\\.example\\.net$");
		add("quote", "~^(?'tenant_1'[a-z]+)-(?P=tenant_1)\\.example\\.io$");
		add("back", "~^(?<part_a>[a-z]+)\\.\\k<part_a>\\.example\\.dev$");
		assertEquals("p", select("shop.example.org"));
		assertEquals("angle", select("42.example.net"));
		assertEquals("quote", select("acme-acme.example.io"));
		assertEquals("first", select("acme-other.example.io"));
		assertEquals("back", select("aa.aa.example.dev"));
		assertEquals("first", select("aa.bb.example.dev"));
		// 轉名稱不能撞名：sub_domain 與 subU5Fdomain 同時出現仍要能編譯
		add("both", "~^(?<sub_domain>[a-z]+)-(?<subU5Fdomain>[0-9]+)\\.example\\.biz$");
		assertEquals("both", select("ab-12.example.biz"));
		assertEquals("(?<subUU5Fdomain>x)\\k<subU5Fdomain>", HttpServerSelector.javaGroupNames("(?<subU5Fdomain>x)\\k<sub_domain>"));
		// E-504：PCRE (?P< 寫法同樣不撞名，反向參考各自對到自己的群組
		add("pboth", "~^(?P<sub_domain>[a-z]+)-(?P<subU5Fdomain>[0-9]+)-(?P=sub_domain)-(?P=subU5Fdomain)\\.example\\.app$");
		assertEquals("pboth", select("ab-12-ab-12.example.app"));
		assertEquals("first", select("ab-12-12-ab.example.app"));
		// 往回看（lookbehind）不是具名群組，不能被改寫
		assertEquals("(?<=a)b(?<!c)", HttpServerSelector.javaGroupNames("(?<=a)b(?<!c)"));
	}

	@Test
	void overlongHostSkipsRegexMatching() {
		add("first", "first.example.com");
		add("any", "~example");
		String label = "a".repeat(60);
		String ok = String.join(".", label, label, label, "example.com");
		assertEquals("any", select(ok));
		String tooLong = String.join(".", label, label, label, label, "example.com");
		assertEquals(true, tooLong.length() > HttpServerSelector.MAX_HOST_LENGTH);
		assertEquals("first", select(tooLong));
	}

	@Test
	void severalDefaultServersMakeTheDefaultAmbiguous() {
		add("first", "first.example.com");
		add("d1", "_").setDef(1);
		add("d2", "d2.example.com").setDef(1);
		assertEquals(List.of("d1", "d2"), candidates("nobody.example.com"));
		assertEquals("d1", select("nobody.example.com"));
		assertEquals(List.of("first"), candidates("first.example.com"));
	}

	@Test
	void singleCandidateWhenNamesAreUnique() {
		add("first", "first.example.com");
		add("def", "_").setDef(1);
		assertEquals(List.of("def"), candidates("nobody.example.com"));
		// 同一個站台重複列同一個名稱不算多個候選
		add("dup", "dup.example.com dup.example.com DUP.example.com");
		assertEquals(List.of("dup"), candidates("dup.example.com"));
	}

	/** 沒有 Host 的請求落到各 listen 端點的預設站台：有標 def 用標的，沒有就用第一個；依站台順序、不重複 */
	@Test
	void defaultCandidatesPerListenGroup() {
		assertEquals(List.of(), new HttpServerSelector(servers).defaultCandidates());
		add("off", "off.example.com").setEnable(false);
		servers.get(0).setListen("80");
		servers.get(0).setDef(1);
		add("tls", "tls.example.com").setListen("443");
		add("a", "a.example.com").setListen("80");
		assertEquals(List.of("tls", "a"), new HttpServerSelector(servers).defaultCandidates());
		Server b = add("b", "b.example.com");
		b.setListen("80,443");
		b.setDef(1);
		assertEquals(List.of("b"), new HttpServerSelector(servers).defaultCandidates());
		add("c", "c.example.com").setListen("8080");
		assertEquals(List.of("b", "c"), new HttpServerSelector(servers).defaultCandidates());
	}
}
