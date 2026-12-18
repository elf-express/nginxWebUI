package com.cym.utils;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Set;

import org.junit.jupiter.api.Test;

/** E-554：國家代碼只接受 countries.json 裡的兩碼大寫代碼。 */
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
}
