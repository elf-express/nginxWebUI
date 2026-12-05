package com.cym.service.ai;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import com.cym.service.NginxDocService;
import com.cym.service.ai.OpenAiCompatClient.ChatMessage;

class AiPromptBuilderTest {
	private static NginxDocService docs;

	@BeforeAll
	static void load() throws Exception {
		List<String> pages = new ArrayList<>();
		try (var paths = Files.list(Path.of("docs/nginxdocumentation"))) {
			for (Path p : paths.filter(x -> x.getFileName().toString().endsWith("page.md")).toList()) {
				pages.add(Files.readString(p));
			}
		}
		docs = new NginxDocService();
		docs.load(pages);
	}

	private static String numbered(int count) {
		StringBuilder sb = new StringBuilder();
		for (int i = 1; i <= count; i++) {
			sb.append("line_").append(i).append(" x;\n");
		}
		return sb.toString();
	}

	private static String user(List<ChatMessage> msgs) {
		return msgs.get(1).content();
	}

	@Test
	void excerptIsCenteredOnTheErrorLine() {
		String user = user(AiPromptBuilder.build("zh_TW", "out", "nginx.conf", numbered(100), 50, docs, List.of()));
		assertTrue(user.contains("line_30 x;"));
		assertTrue(user.contains("line_70 x;"));
		assertFalse(user.contains("line_29 x;"));
		assertFalse(user.contains("line_71 x;"));
		assertTrue(user.contains("nginx.conf line 50: line_50 x;"));
	}

	@Test
	void lineOutsideTheFileFallsBackToTheTop() {
		String user = user(AiPromptBuilder.build("zh_TW", "out", "a.conf", numbered(10), 99, docs, List.of()));
		assertTrue(user.contains("line_1 x;"));
		assertFalse(user.contains("Error location"));
	}

	@Test
	void includesOfficialDefinitionsSuggestionsAndCheckerResults() {
		String conf = "http {\n    gzip on;\n    gzp on;\n}\n";
		String user = user(AiPromptBuilder.build("en_US", "nginx: [emerg] unknown directive \"gzp\" in /h/temp/nginx.conf:3", "nginx.conf", conf, 3, docs,
				List.of("第 3 行: 未知指令 gzp,是否想寫 gzip ?")));
		assertTrue(user.contains("- gzip: syntax"));
		assertTrue(user.contains("ngx_http_gzip_module"));
		assertTrue(user.contains("- gzp: not found in the official documentation"));
		assertTrue(user.contains("第 3 行: 未知指令 gzp"));
		assertTrue(user.contains("unknown directive \"gzp\""));
	}

	@Test
	void systemPromptAsksForJsonInTheUiLanguage() {
		List<ChatMessage> msgs = AiPromptBuilder.build("zh_TW", "out", "nginx.conf", "x;", 1, docs, List.of());
		assertEquals("system", msgs.get(0).role());
		assertEquals("user", msgs.get(1).role());
		String system = msgs.get(0).content();
		assertTrue(system.contains("Traditional Chinese"));
		assertTrue(system.contains("\"explanation\""));
		assertTrue(system.contains("\"original\""));
		assertTrue(system.contains("\"replacement\""));
		assertTrue(AiPromptBuilder.build("en_US", "o", "f", "x;", 1, docs, List.of()).get(0).content().contains("English"));
		assertTrue(AiPromptBuilder.build(null, "o", "f", "x;", 1, docs, List.of()).get(0).content().contains("Simplified Chinese"));
	}

	@Test
	void longOutputIsTruncated() {
		String user = user(AiPromptBuilder.build("en_US", "x".repeat(10000), "f", "y;", 1, docs, List.of()));
		assertFalse(user.contains("x".repeat(4001)));
		assertTrue(user.contains("x".repeat(3900)));
	}

	@Test
	void errorLineDirectiveSurvivesTheDirectiveCap() {
		StringBuilder conf = new StringBuilder("http {\n");
		String[] names = { "gzip", "listen", "server_name", "root", "index", "charset", "sendfile", "tcp_nopush", "tcp_nodelay", "keepalive_timeout",
				"proxy_pass", "client_max_body_size", "access_log", "error_log" };
		for (String n : names) {
			conf.append("    ").append(n).append(" x;\n");
		}
		conf.append("    gzp on;\n}\n");
		int errorLine = names.length + 2;
		String user = user(AiPromptBuilder.build("en_US", "o", "nginx.conf", conf.toString(), errorLine, docs, List.of()));
		String gzpLine = user.lines().filter(l -> l.startsWith("- gzp: not found in the official documentation; similar:")).findFirst().orElse("");
		assertTrue(List.of(gzpLine.substring(gzpLine.indexOf("similar:") + "similar:".length()).trim().split(", ")).contains("gzip"), user);
	}
}
