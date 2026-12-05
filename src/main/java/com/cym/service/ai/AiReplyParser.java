package com.cym.service.ai;

import com.cym.service.ai.AiException.Code;

import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** 解析模型回覆的 JSON，並確認 original 逐字出現在對應的設定內容 */
public final class AiReplyParser {
	public record FixSuggestion(String explanation, String original, String replacement) {
	}

	public record Placement(String original, String replacement, int line) {
	}

	static final int DETAIL_MAX = 500;
	/** 回覆中最多嘗試幾個 '{' 當 JSON 起點，避免病態輸入拖慢 */
	static final int MAX_START_TRIES = 20;

	private AiReplyParser() {
	}

	public static FixSuggestion parse(String reply) throws AiException {
		String text = StrUtil.nullToEmpty(reply).trim();
		JSONObject o = extractJson(text);
		if (o == null) {
			throw new AiException(Code.BAD_REPLY, 0, StrUtil.maxLength(text, DETAIL_MAX));
		}
		String explanation = StrUtil.nullToEmpty(o.getStr("explanation")).trim();
		String original = o.getStr("original");
		String replacement = o.getStr("replacement");
		if (StrUtil.isBlank(original) || replacement == null || original.equals(replacement)) {
			throw new AiException(Code.BAD_REPLY, 0, explanation.isEmpty() ? StrUtil.maxLength(text, DETAIL_MAX) : explanation);
		}
		return new FixSuggestion(explanation, original, replacement);
	}

	/** 從夾雜說明文字或 ```json 圍欄的回覆中取出含 original／replacement 的 JSON 物件；都沒有時退而求其次回傳第一個能解析的物件 */
	private static JSONObject extractJson(String text) {
		JSONObject firstParsed = null;
		int tries = 0;
		for (int start = text.indexOf('{'); start >= 0 && tries < MAX_START_TRIES; start = text.indexOf('{', start + 1), tries++) {
			int endTries = 0;
			for (int end = text.lastIndexOf('}'); end > start && endTries < MAX_START_TRIES; end = text.lastIndexOf('}', end - 1), endTries++) {
				JSONObject o;
				try {
					o = JSONUtil.parseObj(text.substring(start, end + 1));
				} catch (RuntimeException e) {
					continue;
				}
				if (o.containsKey("original") && o.containsKey("replacement")) {
					return o;
				}
				if (firstParsed == null) {
					firstParsed = o;
				}
			}
		}
		return firstParsed;
	}

	public static Placement place(FixSuggestion s, String content, int errorLine) throws AiException {
		Placement p = find(s.original(), s.replacement(), content, errorLine);
		if (p == null && !s.original().strip().equals(s.original())) {
			p = find(s.original().strip(), s.replacement().strip(), content, errorLine);
		}
		if (p == null) {
			p = findIgnoringIndent(s.original().strip(), s.replacement().strip(), content, errorLine);
		}
		if (p == null || p.original().strip().equals(p.replacement().strip())) {
			throw new AiException(Code.BAD_REPLY, 0, s.explanation());
		}
		return p;
	}

	static Placement find(String original, String replacement, String content, int errorLine) {
		if (original.isEmpty() || content == null) {
			return null;
		}
		int bestLine = 0;
		int bestDistance = Integer.MAX_VALUE;
		for (int idx = content.indexOf(original); idx >= 0; idx = content.indexOf(original, idx + 1)) {
			int line = lineOf(content, idx);
			int distance = errorLine > 0 ? Math.abs(line - errorLine) : line;
			if (distance < bestDistance) {
				bestLine = line;
				bestDistance = distance;
			}
		}
		return bestLine == 0 ? null : new Placement(original, replacement, bestLine);
	}

	/** 逐行去掉前後空白後比對，處理模型回覆的縮排與檔案不同的多行區塊；回傳的 original 取自檔案的實際文字 */
	static Placement findIgnoringIndent(String original, String replacement, String content, int errorLine) {
		if (original.isEmpty() || content == null) {
			return null;
		}
		String[] want = original.split("\\R", -1);
		for (int i = 0; i < want.length; i++) {
			want[i] = want[i].strip();
		}
		String[] lines = content.split("\n", -1);
		int bestStart = -1;
		int bestDistance = Integer.MAX_VALUE;
		for (int i = 0; i + want.length <= lines.length; i++) {
			boolean ok = true;
			for (int j = 0; j < want.length && ok; j++) {
				ok = lines[i + j].strip().equals(want[j]);
			}
			if (ok) {
				int distance = errorLine > 0 ? Math.abs(i + 1 - errorLine) : i + 1;
				if (distance < bestDistance) {
					bestStart = i;
					bestDistance = distance;
				}
			}
		}
		if (bestStart < 0) {
			return null;
		}
		StringBuilder sb = new StringBuilder();
		for (int j = 0; j < want.length; j++) {
			String l = lines[bestStart + j];
			if (j == 0) {
				l = l.stripLeading();
			}
			if (j == want.length - 1) {
				l = l.stripTrailing();
			}
			sb.append(j > 0 ? "\n" : "").append(l);
		}
		return new Placement(sb.toString(), replacement, bestStart + 1);
	}

	static int lineOf(String content, int index) {
		int line = 1;
		for (int i = 0; i < index; i++) {
			if (content.charAt(i) == '\n') {
				line++;
			}
		}
		return line;
	}
}
