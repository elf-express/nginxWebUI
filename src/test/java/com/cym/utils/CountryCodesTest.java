package com.cym.utils;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Set;

import org.junit.jupiter.api.Test;

/** E-554：寫入只接受 countries.json 裡的兩碼大寫代碼；讀取既有資料時兩碼英文字母都可用。 */
class CountryCodesTest {

	@Test
	void knownHasAllCountries() {
		Set<String> known = CountryCodes.known();
		assertEquals(199, known.size());
		assertTrue(known.containsAll(List.of("TW", "JP", "US")), known.toString());
		assertFalse(known.contains("ZZ"));
	}

	@Test
	void isValid() {
		assertTrue(CountryCodes.isValid("TW"));
		for (String bad : new String[] { "tw", "T", "TWN", "ZZ", "<i>", null }) {
			assertFalse(CountryCodes.isValid(bad), String.valueOf(bad));
		}
	}

	@Test
	void invalidCodes() {
		assertEquals(List.of("xx", "A;}"), CountryCodes.invalidCodes("TW,xx,A;}"));
		assertEquals(List.of(), CountryCodes.invalidCodes(" TW , JP "));
		assertEquals(List.of(), CountryCodes.invalidCodes("TW,,JP"));
		assertEquals(List.of(), CountryCodes.invalidCodes(""));
		assertEquals(List.of(), CountryCodes.invalidCodes(null));
	}

	@Test
	void storedCodesKeepUsableOnly() {
		String mixed = "tw, PR ,TW,tw,<img>,A;},TWN";
		assertEquals(List.of("TW", "PR"), CountryCodes.storedCodes(mixed));
		assertEquals(3, CountryCodes.unusableCount(mixed));

		assertEquals(List.of("JP", "TW"), CountryCodes.storedCodes("jp,JP,tw"));
		assertEquals(0, CountryCodes.unusableCount("jp,JP,tw"));

		assertEquals(List.of(), CountryCodes.storedCodes("<img>,A;}"));
		assertEquals(2, CountryCodes.unusableCount("<img>,A;}"));

		for (String blank : new String[] { null, "", ",," }) {
			assertEquals(List.of(), CountryCodes.storedCodes(blank), blank);
			assertEquals(0, CountryCodes.unusableCount(blank), blank);
		}
	}
}
