package com.cym.service.ai;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import com.cym.service.ai.AiReplyParser.FixSuggestion;
import com.cym.service.ai.AiReplyParser.Placement;

class AiReplyParserTest {
	private static final String JSON = "{\"explanation\":\"gzp 不是指令\",\"original\":\"gzp on;\",\"replacement\":\"gzip on;\"}";

	@Test
	void parsesPlainJson() throws Exception {
		FixSuggestion s = AiReplyParser.parse(JSON);
		assertEquals("gzp 不是指令", s.explanation());
		assertEquals("gzp on;", s.original());
		assertEquals("gzip on;", s.replacement());
	}

	@Test
	void parsesFencedJsonWithProse() throws Exception {
		FixSuggestion s = AiReplyParser.parse("Here is the fix:\n```json\n" + JSON + "\n```\nHope it helps.");
		assertEquals("gzip on;", s.replacement());
	}

	@Test
	void emptyReplacementMeansDelete() throws Exception {
		assertEquals("", AiReplyParser.parse("{\"explanation\":\"move it\",\"original\":\"if ($a) { }\",\"replacement\":\"\"}").replacement());
	}

	@Test
	void rejectsNonJsonAndKeepsTheRawTextAsDetail() {
		AiException e = assertThrows(AiException.class, () -> AiReplyParser.parse("I think you should use gzip."));
		assertEquals(AiException.Code.BAD_REPLY, e.code());
		assertTrue(e.detail().contains("use gzip"));
	}

	@Test
	void rejectsMissingOrUnchangedFields() {
		AiException missing = assertThrows(AiException.class, () -> AiReplyParser.parse("{\"explanation\":\"why\",\"replacement\":\"x;\"}"));
		assertEquals("why", missing.detail());
		assertThrows(AiException.class, () -> AiReplyParser.parse("{\"explanation\":\"e\",\"original\":\"a;\"}"));
		assertThrows(AiException.class, () -> AiReplyParser.parse("{\"explanation\":\"e\",\"original\":\"a;\",\"replacement\":\"a;\"}"));
	}

	@Test
	void placesExactText() throws Exception {
		Placement p = AiReplyParser.place(AiReplyParser.parse(JSON), "http {\n    gzp on;\n}\n", 2);
		assertEquals("gzp on;", p.original());
		assertEquals(2, p.line());
	}

	@Test
	void fallsBackToStrippedText() throws Exception {
		FixSuggestion s = new FixSuggestion("e", "  gzp on;  ", "  gzip on;");
		Placement p = AiReplyParser.place(s, "http {\n\tgzp on;\n}\n", 2);
		assertEquals("gzp on;", p.original());
		assertEquals("gzip on;", p.replacement());
	}

	@Test
	void nearestOccurrenceWins() throws Exception {
		String conf = "server {\n listen 80;\n}\nserver {\n listen 80;\n}\nserver {\n listen 80;\n}\n";
		FixSuggestion s = new FixSuggestion("e", "listen 80;", "listen 8080;");
		assertEquals(5, AiReplyParser.place(s, conf, 6).line());
		assertEquals(2, AiReplyParser.place(s, conf, 0).line());
	}

	@Test
	void rejectsTextThatIsNotInTheFile() {
		AiException e = assertThrows(AiException.class, () -> AiReplyParser.place(new FixSuggestion("model says", "gzipp on;", "gzip on;"), "http {}", 1));
		assertEquals(AiException.Code.BAD_REPLY, e.code());
		assertEquals("model says", e.detail());
	}

	@Test
	void parsesJsonAfterProseThatContainsBraces() throws Exception {
		FixSuggestion s = AiReplyParser.parse("Sure {see below}:\n```json\n{\"explanation\":\"x\",\"original\":\"location / { }\",\"replacement\":\"location / { return 200; }\"}\n```\n");
		assertEquals("location / { }", s.original());
	}

	@Test
	void placesMultiLineTextWithDifferentIndentation() throws Exception {
		FixSuggestion s = new FixSuggestion("e", "location / {\n  proxy_pas http://a;\n}", "location / {\n  proxy_pass http://a;\n}");
		String conf = "server {\n    location / {\n        proxy_pas http://a;\n    }\n}\n";
		Placement p = AiReplyParser.place(s, conf, 3);
		assertEquals(2, p.line());
		assertEquals("location / {\n        proxy_pas http://a;\n    }", p.original());
		assertTrue(p.replacement().contains("proxy_pass"));
	}

	@Test
	void placesMultiLineTextInCrlfFile() throws Exception {
		FixSuggestion s = new FixSuggestion("e", "location / {\n  proxy_pas http://a;\n}", "location / {\n  proxy_pass http://a;\n}");
		String conf = "server {\r\n    location / {\r\n        proxy_pas http://a;\r\n    }\r\n}\r\n";
		Placement p = AiReplyParser.place(s, conf, 3);
		assertEquals(2, p.line());
		assertEquals("location / {\r\n        proxy_pas http://a;\r\n    }", p.original());
		assertTrue(conf.contains(p.original()));
	}

	@Test
	void skipsEarlierBraceObjectsWithoutRequiredFields() throws Exception {
		FixSuggestion s = AiReplyParser.parse("Use {name} or {\"note\":\"x\"} then:\n" + JSON);
		assertEquals("gzip on;", s.replacement());
	}

	@Test
	void parsesJsonFollowedByProseWithClosingBrace() throws Exception {
		FixSuggestion s = AiReplyParser.parse(JSON + "\nNote: block ends with }");
		assertEquals("gzp on;", s.original());
		s = AiReplyParser.parse("```json\n" + JSON + "\n```\nAlso see {upstream} docs");
		assertEquals("gzip on;", s.replacement());
	}

	@Test
	void rejectsPlacementThatChangesNothing() {
		AiException e = assertThrows(AiException.class, () -> AiReplyParser.place(new FixSuggestion("same", "a;", " a;"), "http {\n a;\n}", 2));
		assertEquals(AiException.Code.BAD_REPLY, e.code());
		assertEquals("same", e.detail());
	}
}
