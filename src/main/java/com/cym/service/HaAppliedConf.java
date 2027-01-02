package com.cym.service;

import java.io.IOException;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.ConfExt;
import com.cym.ext.ConfFile;
import com.cym.utils.NginxPathGuard;
import com.cym.utils.NginxPathGuard.Kind;
import com.cym.utils.ToolUtils;

import cn.hutool.core.util.StrUtil;

/**
 * nginx 正在用的設定是由哪一份資料產生的：每一類記一個指紋（E-1010）。
 * 會讀寫線上檔案的對照結果，所以除了 {@link #hasRecord} 與 {@link #matchesRecord}，每個方法都要在持有 ConfWriteLock 時呼叫。
 */
@Component
public class HaAppliedConf {
	/** ha.applied.<類別>，值是 {@link HaSyncService#fingerprint} 的指紋 */
	private static final String APPLIED = "ha.applied.";
	private static final String CERT = "cert";

	private final Logger logger = LoggerFactory.getLogger(HaAppliedConf.class);

	@Inject
	SettingService settingService;
	@Inject
	ConfService confService;
	@Inject
	HaSyncService haSyncService;

	/** 重新載入前一刻的 9 類指紋，成功後交給 {@link #recordAfterReload}；取不到回 null，不影響重新載入 */
	public Map<String, String> beforeReload() {
		try {
			return haSyncService.fingerprints(HaSyncService.CATEGORIES);
		} catch (RuntimeException e) {
			notRecorded(e);
			return null;
		}
	}

	/**
	 * 確認重新載入成功後呼叫，before 是載入前的 {@link #beforeReload}。線上檔案就是 before 產生的才記下 before，
	 * 否則不動原本的記錄（替換後又存了別的，或在編輯模式手動改過）。憑證上傳不拿 ConfWriteLock，所以 cert 不同仍記 before：
	 * 新的憑證還沒載入，要等下次套用。記錄失敗只寫日誌。
	 */
	public void recordAfterReload(Map<String, String> before) {
		if (before == null) {
			return;
		}
		try {
			boolean onDisk = isOnDisk(build());
			// 產生之後才取，載入或產生途中改過就看得出來
			Map<String, String> after = haSyncService.fingerprints(HaSyncService.CATEGORIES);
			if (onDisk && withoutCert(before).equals(withoutCert(after))) {
				save(before);
			}
		} catch (RuntimeException e) {
			notRecorded(e);
		}
	}

	/** 憑證一類現在的指紋，要在續期的重新載入之前取；取不到回 null */
	public String certFingerprint() {
		try {
			return haSyncService.fingerprint(CERT);
		} catch (RuntimeException e) {
			notRecorded(e);
			return null;
		}
	}

	/**
	 * 續期的憑證重新載入成功後呼叫，只更新憑證一類，其他類別可能還有沒套用的修改。
	 * fingerprint 是重新載入之前的 {@link #certFingerprint}；還沒有記錄時不記，留給 {@link #isCurrent} 整份比對。
	 */
	public void recordCert(String fingerprint) {
		try {
			if (fingerprint != null && applied() != null) {
				save(Map.of(CERT, fingerprint));
			}
		} catch (RuntimeException e) {
			notRecorded(e);
		}
	}

	/** 這 9 類指紋是不是 nginx 正在用的那一份；還沒有記錄時先和線上檔案比對 */
	public boolean isCurrent(Map<String, String> fingerprints) {
		Map<String, String> applied = applied();
		if (applied == null) {
			recordIfOnDisk();
			applied = applied();
		}
		return applied != null && applied.equals(fingerprints);
	}

	/** 有沒有記錄；只讀，可以不持鎖 */
	public boolean hasRecord() {
		return applied() != null;
	}

	/** 只和記錄比，沒有記錄就是 false；可以不持鎖，結果只能用來顯示或先擋掉，要送出時一律再用 {@link #isCurrent} */
	public boolean matchesRecord(Map<String, String> fingerprints) {
		return fingerprints.equals(applied());
	}

	/** 沒有記錄時用線上檔案建立：看不出 nginx 載入的是哪一張憑證，所以前後 9 類都要相同，cert 也不能變 */
	private void recordIfOnDisk() {
		try {
			Map<String, String> before = haSyncService.fingerprints(HaSyncService.CATEGORIES);
			boolean onDisk = isOnDisk(build());
			if (onDisk && before.equals(haSyncService.fingerprints(HaSyncService.CATEGORIES))) {
				save(before);
			}
		} catch (RuntimeException e) {
			notRecorded(e);
		}
	}

	/** 由資料庫現在的內容產生設定檔，不寫到磁碟 */
	private ConfExt build() {
		return confService.buildConf("true".equals(settingService.get("decompose")), false);
	}

	private static Map<String, String> withoutCert(Map<String, String> fingerprints) {
		Map<String, String> others = new LinkedHashMap<>(fingerprints);
		others.remove(CERT);
		return others;
	}

	/** 9 類的記錄；少了任何一類就當成沒有記錄，回 null */
	private Map<String, String> applied() {
		Map<String, String> applied = new LinkedHashMap<>();
		for (String category : HaSyncService.CATEGORIES) {
			String value = settingService.get(APPLIED + category);
			if (StrUtil.isBlank(value)) {
				return null;
			}
			applied.put(category, value);
		}
		return applied;
	}

	private void save(Map<String, String> fingerprints) {
		Map<String, String> settings = new LinkedHashMap<>();
		fingerprints.forEach((category, value) -> settings.put(APPLIED + category, value));
		settingService.applyChanges(settings, Set.of());
	}

	private void notRecorded(RuntimeException e) {
		// 例外訊息可能帶到設定內容，只記類別名
		logger.warn("Applied configuration not recorded ({})", e.getClass().getSimpleName());
	}

	/** 主檔與 conf.d 都和產生的相同：子檔不能多也不能少，內容只統一換行。讀不到就當成不同 */
	private boolean isOnDisk(ConfExt built) {
		String path = ToolUtils.handlePath(NginxPathGuard.check(Kind.CONF, settingService.get("nginxPath")).orElse(null));
		if (built == null || path == null) {
			return false;
		}
		Map<String, String> expected = new HashMap<>();
		for (ConfFile file : built.getFileList()) {
			// 寫檔時空格換成底線，見 ConfService.replace
			expected.put(file.getName().replace(' ', '_'), file.getConf());
		}
		try {
			Path main = Path.of(path);
			if (!sameText(main, built.getConf())) {
				return false;
			}
			Path confd = main.resolveSibling("conf.d");
			if (Files.notExists(confd)) {
				return expected.isEmpty();
			}
			try (DirectoryStream<Path> files = Files.newDirectoryStream(confd)) {
				for (Path file : files) {
					// 主檔可以是連到 conf.d 裡的連結，替換時會留著那個實體檔
					if (Files.isSameFile(file, main)) {
						continue;
					}
					String content = expected.remove(file.getFileName().toString());
					if (content == null || !sameText(file, content)) {
						return false;
					}
				}
			}
			return expected.isEmpty();
		} catch (IOException | DirectoryIteratorException e) {
			return false;
		}
	}

	private static boolean sameText(Path file, String content) throws IOException {
		return StatusEndpointApplier.normalize(Files.readString(file)).equals(StatusEndpointApplier.normalize(content));
	}
}
