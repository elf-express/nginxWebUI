package com.cym.service.ai;

import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

import com.cym.model.NginxDirective;
import com.cym.service.NginxDocService;
import com.cym.service.ai.OpenAiCompatClient.ChatMessage;

import cn.hutool.core.util.StrUtil;

/** 把 nginx -t 錯誤、出錯行附近的設定、官方指令定義與靜態檢查結果組成提示詞，要求模型只回 JSON */
public final class AiPromptBuilder {
	static final int RADIUS = 20;
	static final int MAX_OUTPUT = 4000;
	static final int MAX_DIRECTIVES = 12;
	private static final Pattern NAME = Pattern.compile("[a-z][a-z0-9_]*");

	private AiPromptBuilder() {
	}

	public static List<ChatMessage> build(String lang, String nginxOutput, String fileName, String content, int errorLine, NginxDocService docs,
			List<String> problems) {
		String[] lines = StrUtil.nullToEmpty(content).split("\n", -1);
		int line = errorLine > 0 && errorLine <= lines.length ? errorLine : 0;
		int from = line > 0 ? Math.max(1, line - RADIUS) : 1;
		int to = Math.min(lines.length, line > 0 ? line + RADIUS : 2 * RADIUS + 1);
		String excerpt = String.join("\n", Arrays.copyOfRange(lines, from - 1, to));

		StringBuilder user = new StringBuilder();
		user.append("nginx -t output:\n").append(StrUtil.maxLength(StrUtil.nullToEmpty(nginxOutput).trim(), MAX_OUTPUT)).append("\n\n");
		if (line > 0) {
			user.append("Error location: ").append(fileName).append(" line ").append(line).append(": ").append(lines[line - 1].trim()).append("\n\n");
		}
		user.append("Configuration excerpt (").append(fileName).append(", lines ").append(from).append("-").append(to).append("):\n").append(excerpt)
				.append("\n\n");
		user.append("Official definitions of directives in the excerpt:\n").append(docSection(directiveNames(excerpt, line > 0 ? lines[line - 1] : null), docs)).append("\n\n");
		user.append("Static check results:\n");
		user.append(problems == null || problems.isEmpty() ? "none" : String.join("\n", problems.subList(0, Math.min(10, problems.size()))));
		return List.of(new ChatMessage("system", systemPrompt(lang)), new ChatMessage("user", user.toString()));
	}

	static String systemPrompt(String lang) {
		return "You fix nginx configuration errors reported by `nginx -t`.\n"
				+ "Reply with ONE JSON object and nothing else:\n"
				+ "{\"explanation\": \"<the cause, in " + languageName(lang) + ", at most 3 sentences>\", "
				+ "\"original\": \"<exact text copied from the configuration excerpt that must be replaced>\", "
				+ "\"replacement\": \"<the corrected text>\"}\n"
				+ "Rules:\n"
				+ "- \"original\" must be copied character for character from the excerpt, including the trailing semicolon. Keep it as short as possible, normally one line.\n"
				+ "- \"replacement\" replaces \"original\" exactly. Keep the same indentation.\n"
				+ "- If a directive is in the wrong block, set \"replacement\" to an empty string and say in \"explanation\" where it belongs.\n"
				+ "- Prefer directives from the official definitions provided.";
	}

	static String languageName(String lang) {
		if ("zh_TW".equals(lang)) {
			return "Traditional Chinese (Taiwan)";
		}
		if ("en_US".equals(lang)) {
			return "English";
		}
		return "Simplified Chinese";
	}

	/** 出錯行的指令排最前面，其餘依檔案順序補到 MAX_DIRECTIVES 個，出錯行的指令不會被上限擠掉 */
	static List<String> directiveNames(String text, String errorLine) {
		Set<String> names = new LinkedHashSet<>();
		String errorName = directiveName(errorLine);
		if (errorName != null) {
			names.add(errorName);
		}
		for (String raw : text.split("\n")) {
			if (names.size() >= MAX_DIRECTIVES) {
				break;
			}
			String name = directiveName(raw);
			if (name != null) {
				names.add(name);
			}
		}
		return List.copyOf(names);
	}

	/** 一行的第一個字（去掉註解與行首的 }），長得像指令名才回傳，否則 null */
	private static String directiveName(String raw) {
		if (raw == null) {
			return null;
		}
		String line = raw.trim();
		int hash = line.indexOf('#');
		if (hash >= 0) {
			line = line.substring(0, hash).trim();
		}
		while (line.startsWith("}")) {
			line = line.substring(1).trim();
		}
		String first = line.split("[\\s{;]", 2)[0];
		return NAME.matcher(first).matches() ? first : null;
	}

	static String docSection(List<String> names, NginxDocService docs) {
		StringBuilder sb = new StringBuilder();
		for (String name : names) {
			List<NginxDirective> defs = docs.directive(name);
			if (defs.isEmpty()) {
				List<String> hints = docs.suggest(name);
				sb.append("- ").append(name).append(": not found in the official documentation");
				if (!hints.isEmpty()) {
					sb.append("; similar: ").append(String.join(", ", hints));
				}
				sb.append("\n");
				continue;
			}
			for (NginxDirective d : defs.subList(0, Math.min(3, defs.size()))) {
				sb.append("- ").append(name).append(": syntax `").append(StrUtil.nullToEmpty(d.syntax())).append("`; contexts: ")
						.append(String.join(", ", d.contexts())).append("; module: ").append(d.module()).append("\n");
			}
		}
		return sb.length() == 0 ? "none" : sb.toString().trim();
	}
}
