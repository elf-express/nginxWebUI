package com.cym.service;

import java.io.File;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.LongSupplier;

import org.noear.solon.annotation.Component;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.StrUtil;

/**
 * E-546 D-S5：記錄 {@code main/upload} 發出的暫存路徑（上傳代號）。
 * <p>
 * {@code www/addOver} 只接受與紀錄完全相同的字串，避免任意路徑被拿去解壓或刪除。
 * 只存在記憶體、不依賴 session（遠端節點以 creditKey 呼叫時也適用）。
 * </p>
 */
@Component
public class UploadTicketService {
	static final long TTL_MILLIS = 24 * 60 * 60 * 1000L;

	private final ConcurrentHashMap<String, Long> tickets;
	private LongSupplier clock = System::currentTimeMillis;

	public UploadTicketService() {
		this(new ConcurrentHashMap<>());
	}

	/** 測試用：可換成會在走訪時模擬並行重發的 map */
	UploadTicketService(ConcurrentHashMap<String, Long> tickets) {
		this.tickets = tickets;
	}

	void setClock(LongSupplier clock) {
		this.clock = clock;
	}

	/** 記下伺服器發出的暫存路徑；同一路徑重發時刷新期限 */
	public void issue(String path) {
		purgeExpired();
		if (StrUtil.isEmpty(path)) {
			return;
		}
		tickets.put(path, clock.getAsLong() + TTL_MILLIS);
	}

	/** 路徑必須與紀錄完全相同、未過期且檔案仍在 */
	public boolean isValid(String path) {
		purgeExpired();
		if (StrUtil.isEmpty(path)) {
			return false;
		}
		Long expiry = tickets.get(path);
		if (expiry == null || expiry < clock.getAsLong()) {
			return false;
		}
		return new File(path).isFile();
	}

	public void consume(String path) {
		if (path != null) {
			tickets.remove(path);
		}
	}

	/** 過期紀錄一律移除；只刪仍存在的 .zip 暫存檔，其他暫存檔（如憑證頁尚未存檔的上傳）不動 */
	public void purgeExpired() {
		long now = clock.getAsLong();
		Iterator<Map.Entry<String, Long>> it = tickets.entrySet().iterator();
		while (it.hasNext()) {
			Map.Entry<String, Long> e = it.next();
			// 只移除讀到的那一版：走訪期間同名重傳刷新的紀錄（與剛上傳的 zip）不能被誤刪
			if (e.getValue() < now && tickets.remove(e.getKey(), e.getValue())) {
				String path = e.getKey();
				File file = new File(path);
				if (path.toLowerCase().endsWith(".zip") && file.isFile()) {
					FileUtil.del(file);
				}
			}
		}
	}
}
