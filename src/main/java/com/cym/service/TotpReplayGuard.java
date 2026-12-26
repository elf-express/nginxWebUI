package com.cym.service;

import java.util.HashMap;
import java.util.Map;

/** 記住每個帳號最後用過的兩步驗證時間窗，同一窗或更早的碼不能再用。只存在記憶體，每帳號一筆、不移除。 */
public class TotpReplayGuard {
	private final Map<String, Long> lastWindows = new HashMap<>();

	/** 帳密與驗證碼都通過後才呼叫；時間窗比上次新時記下並回 true */
	public synchronized boolean accept(String adminId, long window) {
		Long last = lastWindows.get(adminId);
		if (last != null && window <= last) {
			return false;
		}
		lastWindows.put(adminId, window);
		return true;
	}
}
