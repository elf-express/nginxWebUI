package com.cym.testsupport;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.fail;

import java.util.List;
import java.util.Map;
import java.util.TreeSet;

/** 比對可能是私鑰的內容：先比完再回報，失敗訊息只有檔名，不帶預期值與實際值。 */
public final class SecretAssertions {
	private SecretAssertions() {
	}

	public static void assertSameContent(String label, String expected, String actual) {
		if (!expected.equals(actual)) {
			fail(label + " 內容不同");
		}
	}

	/** 兩邊都是「檔名 → 內容」：檔名集合要完全相同，再逐檔比內容 */
	public static void assertSameFiles(Map<String, String> expected, Map<String, String> actual) {
		assertEquals(new TreeSet<>(expected.keySet()), new TreeSet<>(actual.keySet()));
		List<String> different = expected.keySet().stream().sorted()
				.filter(name -> !expected.get(name).equals(actual.get(name))).toList();
		if (!different.isEmpty()) {
			fail(String.join("、", different) + " 內容不同");
		}
	}
}
