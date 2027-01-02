package com.cym.service;

import java.time.Duration;
import java.util.concurrent.TimeUnit;

import org.noear.solon.annotation.Component;

/**
 * 升版中不能改設定（E-1014）：備份之後的改動，退回時會不見。
 * 狀態只在記憶體裡，由別人推進來：AppFilter 每個請求都會問，不能每次讀檔。
 */
@Component
public class UpgradeLock {
	/** 有人正在開始升版：從等寫入結束到作業存好 */
	private boolean starting;
	/** 有升版作業進行中 */
	private boolean running;
	/** 進行中的寫入數 */
	private int writes;

	public synchronized boolean active() {
		return starting || running;
	}

	public synchronized void setRunning(boolean running) {
		this.running = running;
	}

	/** 升版中回 false，不能寫；回 true 時寫完一定要呼叫 {@link #endWrite} */
	public synchronized boolean beginWrite() {
		if (active()) {
			return false;
		}
		writes++;
		return true;
	}

	public synchronized void endWrite() {
		writes--;
		notifyAll();
	}

	/** 不再收新的寫入，並等進行中的結束；回 true 時用完要呼叫 {@link #release}。逾時、被中斷或已經有人在開始時回 false。 */
	public synchronized boolean awaitIdle(Duration limit) {
		if (starting) {
			return false;
		}
		starting = true;
		boolean idle = false;
		try {
			long deadline = System.nanoTime() + limit.toNanos();
			long left = limit.toNanos();
			while (writes > 0 && left > 0) {
				TimeUnit.NANOSECONDS.timedWait(this, left);
				left = deadline - System.nanoTime();
			}
			idle = writes == 0;
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		} finally {
			starting = idle;
		}
		return idle;
	}

	public synchronized void release() {
		starting = false;
	}
}
