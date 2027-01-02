package com.cym.service;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.LongSupplier;

import org.noear.solon.annotation.Component;

/**
 * 兩步驗證的設定批次：驗證碼通過之前，待驗證的金鑰只放在記憶體，重啟就失效。
 * 每個帳號只留最新一批，較早打開的視窗才不會用到別批的金鑰。
 */
@Component
public class TotpSetupStore {
	static final long TTL_MILLIS = 10 * 60 * 1000L;

	/** 不用 record：自動產生的 toString 會帶出金鑰 */
	private static final class Setup {
		final String id = UUID.randomUUID().toString();
		final String key;
		final long createdAt;

		Setup(String key, long createdAt) {
			this.key = key;
			this.createdAt = createdAt;
		}
	}

	private final Map<String, Setup> setups = new HashMap<>();

	/** 測試換成固定時間 */
	LongSupplier clock = System::currentTimeMillis;

	/** 開新的一批並回傳識別碼；同一帳號較早的那批失效，順便清掉所有逾時的 */
	public synchronized String open(String adminId, String key) {
		setups.values().removeIf(this::expired);
		Setup setup = new Setup(key, clock.getAsLong());
		setups.put(adminId, setup);
		return setup.id;
	}

	/** 這一批待驗證的金鑰；沒有、不屬於該帳號或逾時都回 null */
	public synchronized String key(String adminId, String setupId) {
		Setup setup = setups.get(adminId);
		return setup == null || !setup.id.equals(setupId) || expired(setup) ? null : setup.key;
	}

	public synchronized void remove(String adminId) {
		setups.remove(adminId);
	}

	private boolean expired(Setup setup) {
		return clock.getAsLong() - setup.createdAt > TTL_MILLIS;
	}
}
