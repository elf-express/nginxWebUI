package com.cym.service;

import java.io.File;
import java.io.IOException;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Iterator;
import java.util.Map;
import java.util.UUID;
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
	private static final String UUID_RE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
	private static final String FALLBACK_NAME = "upload";

	private final ConcurrentHashMap<String, Long> tickets;
	private LongSupplier clock = System::currentTimeMillis;
	/** null 表示用 {@link FileUtil#getTmpDir()}；測試可改成 @TempDir */
	private File tmpRoot;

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

	void setTmpRoot(File tmpRoot) {
		this.tmpRoot = tmpRoot;
	}

	private File tmpRoot() {
		return tmpRoot != null ? tmpRoot : FileUtil.getTmpDir();
	}

	/**
	 * E-562 UT-1：為一次上傳分配暫存檔 {@code <tmpDir>/<隨機 UUID>/<原檔名>}。
	 * <p>
	 * 隨機子目錄讓代號不可預測，同名重傳也不會共用路徑（purge 舊代號不會刪到新檔）。
	 * 原檔名只留最後一段並去掉 {@code ..}；結尾保留原檔名，憑證頁搬檔時靠它取檔名。
	 * </p>
	 */
	public File allocate(String originalName) {
		String name = safeUploadName(originalName);
		File dir = new File(tmpRoot(), UUID.randomUUID().toString());
		FileUtil.mkdir(dir);
		return new File(dir, name);
	}

	/** 原檔名只留最後一段並去掉 {@code ..}，不能寫出暫存目錄；沒有可用的名稱時用 {@code upload} */
	public static String safeUploadName(String originalName) {
		String name = originalName == null ? "" : originalName.replace("\\", "/");
		name = new File(name).getName().replace("..", "");
		return StrUtil.isBlank(name) || ".".equals(name) ? FALLBACK_NAME : name;
	}

	/** 記下伺服器發出的暫存路徑；同一路徑重發時刷新期限 */
	public void issue(String path) {
		purgeExpired();
		if (StrUtil.isEmpty(path)) {
			return;
		}
		tickets.put(path, clock.getAsLong() + TTL_MILLIS);
	}

	/**
	 * E-630：路徑是否為代號形狀，即正規化後恰為 {@code <上傳暫存根目錄>/<UUID>/<檔名>}。
	 * <p>
	 * 只比對字面正規化後的路徑，不解析符號連結；不看代號是否有效，
	 * 呼叫 {@link #isValid}、{@link #consume} 時一律傳原字串。
	 * </p>
	 */
	public boolean isTicketShaped(String path) {
		if (StrUtil.isEmpty(path)) {
			return false;
		}
		try {
			Path p = Paths.get(path).toAbsolutePath().normalize();
			Path dir = p.getParent();
			if (p.getFileName() == null || dir == null || dir.getFileName() == null) {
				return false;
			}
			Path root = tmpRoot().toPath().toAbsolutePath().normalize();
			return dir.getFileName().toString().matches(UUID_RE) && root.equals(dir.getParent());
		} catch (InvalidPathException e) {
			return false;
		}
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
			// E-562 UT-2：addOver 先刪 zip 再 consume，順手收掉空的 UUID 子目錄
			deleteEmptyUploadDir(new File(path).getParentFile());
		}
	}

	/** 過期紀錄一律移除，仍存在的暫存檔不分副檔名一併刪除（E-666：取消存檔的憑證私鑰不能留下）；之後收掉已空的 UUID 子目錄 */
	public void purgeExpired() {
		long now = clock.getAsLong();
		Iterator<Map.Entry<String, Long>> it = tickets.entrySet().iterator();
		while (it.hasNext()) {
			Map.Entry<String, Long> e = it.next();
			// 只移除讀到的那一版：走訪期間同名重傳刷新的紀錄（與剛上傳的檔案）不能被誤刪
			if (e.getValue() < now && tickets.remove(e.getKey(), e.getValue())) {
				File file = new File(e.getKey());
				if (file.isFile()) {
					FileUtil.del(file);
				}
				// E-562 UT-2：檔案已搬走（如憑證已存檔）時，只剩空目錄要收掉
				deleteEmptyUploadDir(file.getParentFile());
			}
		}
	}

	/** 只刪 tmpDir 正下方、UUID 格式且已經空掉的那一層目錄；tmpDir 本身與其他目錄不動 */
	private void deleteEmptyUploadDir(File dir) {
		if (dir == null || !dir.getName().matches(UUID_RE)) {
			return;
		}
		try {
			File parent = dir.getCanonicalFile().getParentFile();
			if (parent == null || !parent.equals(tmpRoot().getCanonicalFile())) {
				return;
			}
		} catch (IOException e) {
			return;
		}
		String[] children = dir.list();
		if (children != null && children.length == 0) {
			dir.delete();
		}
	}
}
