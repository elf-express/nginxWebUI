package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.sqlhelper.utils.ConditionOrWrapper;

/** E-890：關鍵字搜尋照字面比對，{@code %}、{@code _}、{@code \} 都是一般字元 */
class KeywordSearchSqliteTest {
	@Test
	void likeAddsEscapeClause() {
		String sql = new ConditionOrWrapper().like("name", "a_b%c!d").build(new ArrayList<>());

		assertTrue(sql.contains("LIKE ? ESCAPE '!'"), sql);
	}

	@Test
	void likeEscapesBangPercentUnderscore() {
		assertEquals(List.of("%a!_b!%c!!d%"), boundValues("a_b%c!d"));
	}

	@Test
	void emptyKeywordBindsPercentOnly() {
		assertEquals(List.of("%%"), boundValues(""));
	}

	private static List<String> boundValues(String keyword) {
		List<String> values = new ArrayList<>();
		new ConditionOrWrapper().like("name", keyword).build(values);
		return values;
	}
}
