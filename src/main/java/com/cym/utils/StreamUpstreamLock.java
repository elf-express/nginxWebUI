package com.cym.utils;

/**
 * E-530：TCP/UDP 反向代理與它指向的負載均衡之間的引用關係，檢查與寫入要在同一把鎖內完成。
 * 「反向代理存檔」（檢查負載均衡存在且為 TCP/UDP）與「負載均衡改類型／刪除」（檢查沒有被引用）都是先讀後寫，
 * 併發時兩邊的檢查可能同時通過，留下指向 HTTP 類型或不存在負載均衡的 stream server。
 * 本工具是單一 process，行程內的鎖即可涵蓋 SQLite／PostgreSQL／MySQL。
 */
public final class StreamUpstreamLock {
	/** 上述入口一律 synchronized 這個物件；持鎖期間只做檢查與資料庫寫入。 */
	public static final Object LOCK = new Object();

	private StreamUpstreamLock() {
	}
}
