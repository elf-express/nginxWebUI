package com.cym.utils;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import com.warrenstrange.googleauth.GoogleAuthenticator;

/** 兩步驗證碼對應的時間窗：只收本窗與前後各一窗。金鑰與時間固定，結果不隨執行時間改變。 */
class AuthUtilsWindowTest {
	private static final String KEY = "JBSWY3DPEHPK3PXP";
	private static final long NOW = 1_700_000_010_000L;
	private static final long WINDOW = NOW / 30_000;

	private final AuthUtils authUtils = new AuthUtils();

	private static int codeAt(long window) {
		return new GoogleAuthenticator().getTotpPassword(KEY, window * 30_000L);
	}

	@Test
	void returnsWindowOfMatchingCode() {
		for (long window = WINDOW - 1; window <= WINDOW + 1; window++) {
			assertEquals(window, authUtils.matchedWindow(KEY, String.valueOf(codeAt(window)), NOW));
			assertEquals(window, authUtils.matchedWindow(KEY, String.format("%06d", codeAt(window)), NOW));
		}
	}

	@Test
	void rejectsCodesTwoWindowsAway() {
		assertNull(authUtils.matchedWindow(KEY, String.valueOf(codeAt(WINDOW - 2)), NOW));
		assertNull(authUtils.matchedWindow(KEY, String.valueOf(codeAt(WINDOW + 2)), NOW));
	}

	@Test
	void rejectsMalformedCodes() {
		assertNull(authUtils.matchedWindow(KEY, "abc", NOW));
		assertNull(authUtils.matchedWindow(KEY, "", NOW));
		assertNull(authUtils.matchedWindow(KEY, null, NOW));
		assertNull(authUtils.matchedWindow(KEY, "0" + String.format("%06d", codeAt(WINDOW)), NOW));
	}

	/** 金鑰缺漏或解不開時當成碼不符，不丟例外（登入端點才不會變成 500） */
	@Test
	void unusableKeyReturnsNull() {
		assertNull(authUtils.matchedWindow(null, "123456", NOW));
		assertNull(authUtils.matchedWindow("", "123456", NOW));
		assertNull(authUtils.matchedWindow("!!!!", "123456", NOW));
	}
}
