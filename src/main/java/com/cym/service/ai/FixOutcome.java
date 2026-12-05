package com.cym.service.ai;

import java.util.List;

import com.cym.service.ai.ConfSourceService.Candidate;

/** fixConf 的結果；passed 為 true 表示伺服器端重跑 nginx -t 已通過，其餘欄位無意義 */
public record FixOutcome(boolean passed, String explanation, boolean main, String file, int line, String original, String replacement,
		Candidate source, List<Candidate> candidates) {
	public static FixOutcome passedOutcome() {
		return new FixOutcome(true, "", true, "", 0, "", "", null, List.of());
	}
}
