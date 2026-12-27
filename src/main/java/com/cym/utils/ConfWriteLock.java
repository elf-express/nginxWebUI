package com.cym.utils;

import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import cn.hutool.core.util.StrUtil;

/**
 * 整個程式共用的一把鎖：寫入正式設定檔與重載 nginx 都要先取得它，兩者才不會交錯。
 * 重載與 QPS 監控端點的套用、移除用 {@link #lock}，一直等到取得為止；使用者送出的寫入用 {@link #tryAcquire}，等不到就放棄。
 * 鎖的順序：持有這把鎖時可以再取 ConfService 的 synchronized 或 NginxTestService 的 temp 鎖，反過來不行；
 * 所以鎖取在呼叫 ConfService 之前，不放進 ConfService 的寫檔方法（校驗會在持有 temp 鎖時呼叫它）。
 */
public final class ConfWriteLock {
	private static final Logger logger = LoggerFactory.getLogger(ConfWriteLock.class);

	private static final ReentrantLock LOCK = new ReentrantLock();

	/** {@link #tryAcquire} 預設最多等幾秒 */
	public static final long DEFAULT_TIMEOUT_SECONDS = 30;
	/** 系統屬性：覆寫等待上限（秒），每次取鎖時讀；只給測試縮短用 */
	public static final String TIMEOUT_PROPERTY = "nginxwebui.confLockTimeoutSeconds";

	/** ACQUIRED 以外都沒有取得鎖，不可以呼叫 {@link #unlock} */
	public enum Result {
		ACQUIRED, TIMEOUT, INTERRUPTED
	}

	private ConfWriteLock() {
	}

	/** 一直等到取得鎖，不因執行緒被中斷而放棄 */
	public static void lock() {
		LOCK.lock();
	}

	public static void unlock() {
		LOCK.unlock();
	}

	/**
	 * 限時取鎖；被中斷時恢復中斷旗標並回 INTERRUPTED。
	 * 沒取得時在這裡記一行 WARN，呼叫端不用再記；request 是寫進那一行的 {@code op=…} 片段，不可放設定內容
	 */
	public static Result tryAcquire(String request) {
		long limit = timeoutSeconds();
		try {
			if (LOCK.tryLock(limit, TimeUnit.SECONDS)) {
				return Result.ACQUIRED;
			}
			logger.warn("Gave up waiting for the conf lock: {} reason=timeout limit={}s", request, limit);
			return Result.TIMEOUT;
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			logger.warn("Gave up waiting for the conf lock: {} reason=interrupted", request);
			return Result.INTERRUPTED;
		}
	}

	private static long timeoutSeconds() {
		String v = System.getProperty(TIMEOUT_PROPERTY);
		if (StrUtil.isNotBlank(v)) {
			try {
				long n = Long.parseLong(v.trim());
				if (n > 0) {
					return n;
				}
			} catch (NumberFormatException ignored) {
			}
			logger.warn("{}={} 不是正整數，改用預設 {}s", TIMEOUT_PROPERTY, v, DEFAULT_TIMEOUT_SECONDS);
		}
		return DEFAULT_TIMEOUT_SECONDS;
	}

	/** 給測試確認持鎖範圍 */
	public static boolean isHeldByCurrentThread() {
		return LOCK.isHeldByCurrentThread();
	}

	/** 給測試確認 thread 已經排在這把鎖上 */
	public static boolean hasQueued(Thread thread) {
		return LOCK.hasQueuedThread(thread);
	}
}
