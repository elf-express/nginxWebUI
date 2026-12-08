package com.cym.service;

import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.AsMeta;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.ConditionOrWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.AsnSourceUrls;

import cn.hutool.core.util.StrUtil;
import cn.hutool.http.HttpRequest;
import cn.hutool.http.HttpResponse;

import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonToken;

/**
 * AS metadata catalog (ipverse as-metadata as.json): parse, remote sync, search.
 * Full AsMeta only — no prefix catalog dual-storage.
 * <p>
 * Shared single-flight sync for manual + schedule.
 * <p>
 * as.json 約 70 MB、12 萬多筆：整份讀進記憶體再解析會在預設的 256m heap 下 OutOfMemory，
 * 所以同步一律從回應串流逐筆解析、每 {@link #SYNC_BATCH} 筆一個交易寫入，記憶體用量與檔案大小無關。
 */
@Component
public class AsnMetaService {

	private static final Logger logger = LoggerFactory.getLogger(AsnMetaService.class);

	/** Catalog page size hard cap (UI/API). */
	public static final int MAX_CATALOG_LIMIT = 100;

	/** 每批寫入筆數：一批一個交易。連線池只有 1 條，批次太大會讓其他請求等太久。 */
	static final int SYNC_BATCH = 500;

	/** {@code asn.meta.lastSyncError} 存的訊息長度上限。 */
	private static final int MAX_ERROR_LEN = 300;

	private static final JsonFactory JSON_FACTORY = new JsonFactory();

	/** Shared by ScheduleTask and AsnController so concurrent syncs never stack. */
	private final AtomicBoolean syncing = new AtomicBoolean(false);

	/** 目前這次同步已寫入的筆數（給狀態端點顯示進度）。 */
	private final AtomicInteger processed = new AtomicInteger(0);

	/** 名錄來源；測試換成本地資料。 */
	interface MetaSource {
		InputStream open() throws IOException;
	}

	MetaSource source = this::openRemote;

	@Inject
	SqlHelper sqlHelper;
	@Inject
	SettingService settingService;

	/** @return true if this caller acquired the lock and must call {@link #endSync()}. */
	public boolean tryBeginSync() {
		if (syncing.compareAndSet(false, true)) {
			processed.set(0);
			return true;
		}
		return false;
	}

	public void endSync() {
		syncing.set(false);
	}

	public boolean isSyncing() {
		return syncing.get();
	}

	/**
	 * 同步狀態：syncing、processed（本次已寫入筆數）、total（名錄現有筆數）、
	 * lastSyncAt（毫秒，沒同步過為 null）、lastSyncError（沒有錯誤為空字串）。
	 */
	public Map<String, Object> status() {
		Map<String, Object> map = new HashMap<>();
		map.put("syncing", syncing.get());
		map.put("processed", processed.get());
		map.put("total", sqlHelper.findAllCount(AsMeta.class));
		String at = settingService.get("asn.meta.lastSyncAt");
		map.put("lastSyncAt", StrUtil.isNotBlank(at) && at.matches("\\d+") ? Long.valueOf(at) : null);
		map.put("lastSyncError", StrUtil.nullToEmpty(settingService.get("asn.meta.lastSyncError")));
		return map;
	}

	/** Clamp page.limit into 1..MAX_CATALOG_LIMIT; fix curr if missing. */
	public static void normalizeCatalogPage(Page page) {
		if (page == null) {
			return;
		}
		if (page.getCurr() == null || page.getCurr() < 1) {
			page.setCurr(1);
		}
		if (page.getLimit() == null || page.getLimit() < 1) {
			page.setLimit(10);
		} else if (page.getLimit() > MAX_CATALOG_LIMIT) {
			page.setLimit(MAX_CATALOG_LIMIT);
		}
	}

	/**
	 * Parse ipverse as-metadata JSON array into flat rows.
	 * <ul>
	 * <li>asn may be number → String.valueOf</li>
	 * <li>null metadata fields → null columns</li>
	 * <li>blank asn entries skipped</li>
	 * </ul>
	 */
	public static List<AsMetaRow> parseAsJson(String json) {
		List<AsMetaRow> out = new ArrayList<>();
		if (StrUtil.isBlank(json)) {
			return out;
		}
		try {
			parseAsJson(new ByteArrayInputStream(json.getBytes(StandardCharsets.UTF_8)), out::add);
		} catch (IOException e) {
			throw new IllegalArgumentException("as.json parse failed: " + e.getMessage(), e);
		}
		return out;
	}

	/**
	 * 串流版：逐筆解析、逐筆交給 sink，不把整份文件留在記憶體。用不到的欄位（stats 等）直接跳過。
	 *
	 * @return 交給 sink 的筆數
	 * @throws IOException 不是 JSON 陣列、內容截斷或讀取失敗
	 */
	public static int parseAsJson(InputStream in, Consumer<AsMetaRow> sink) throws IOException {
		int n = 0;
		try (JsonParser p = JSON_FACTORY.createParser(in)) {
			if (p.nextToken() != JsonToken.START_ARRAY) {
				throw new IOException("as.json: expected a JSON array");
			}
			JsonToken t;
			while ((t = p.nextToken()) != JsonToken.END_ARRAY) {
				if (t == null) {
					throw new IOException("as.json: unexpected end of data");
				}
				if (t != JsonToken.START_OBJECT) {
					p.skipChildren();
					continue;
				}
				AsMetaRow row = readRow(p);
				if (row != null) {
					sink.accept(row);
					n++;
				}
			}
		}
		return n;
	}

	/** 讀一筆（parser 停在 START_OBJECT）；asn 缺少或空白回 null。 */
	private static AsMetaRow readRow(JsonParser p) throws IOException {
		AsMetaRow row = new AsMetaRow();
		JsonToken t;
		while ((t = p.nextToken()) != JsonToken.END_OBJECT) {
			if (t == null) {
				throw new IOException("as.json: unexpected end of data");
			}
			String name = p.currentName();
			p.nextToken();
			if ("asn".equals(name)) {
				row.asn = scalar(p);
			} else if ("lastAnnounced".equals(name)) {
				row.lastAnnounced = scalar(p);
			} else if ("metadata".equals(name) && p.currentToken() == JsonToken.START_OBJECT) {
				while ((t = p.nextToken()) != JsonToken.END_OBJECT) {
					if (t == null) {
						throw new IOException("as.json: unexpected end of data");
					}
					String key = p.currentName();
					p.nextToken();
					String value = emptyToNull(scalar(p));
					switch (key) {
					case "handle":
						row.handle = value;
						break;
					case "description":
						row.description = value;
						break;
					case "countryCode":
						row.countryCode = value;
						break;
					case "category":
						row.category = value;
						break;
					case "networkRole":
						row.networkRole = value;
						break;
					case "origin":
						row.origin = value;
						break;
					default:
						break;
					}
				}
			} else {
				p.skipChildren();
			}
		}
		if (row.asn == null) {
			return null;
		}
		String asn = row.asn.trim();
		// 數字型別偶爾會帶小數（1.0），去掉
		if (asn.matches("\\d+\\.0")) {
			asn = asn.substring(0, asn.length() - 2);
		}
		if (StrUtil.isBlank(asn)) {
			return null;
		}
		row.asn = asn;
		return row;
	}

	/** 目前 token 的純量值轉字串；null 回 null，物件／陣列整個跳過回 null。 */
	private static String scalar(JsonParser p) throws IOException {
		JsonToken t = p.currentToken();
		if (t == null || t == JsonToken.VALUE_NULL) {
			return null;
		}
		if (t.isScalarValue()) {
			return p.getText();
		}
		p.skipChildren();
		return null;
	}

	private static String emptyToNull(String s) {
		return StrUtil.isBlank(s) ? null : s;
	}

	/** 開啟遠端名錄的回應串流（不先把整份內容讀進記憶體）；關閉串流時一併關閉連線。 */
	private InputStream openRemote() throws IOException {
		// MUST use AsnSourceUrls.META_JSON_URL — never hardcode / never asn-ip legacy
		HttpResponse resp = HttpRequest.get(AsnSourceUrls.META_JSON_URL)
				.timeout(120_000)
				.header("User-Agent", "nginxWebUI/AsnMeta-sync")
				.setMaxRedirectCount(5)
				.executeAsync();
		if (!resp.isOk()) {
			int status = resp.getStatus();
			resp.close();
			throw new IOException("HTTP " + status);
		}
		return new FilterInputStream(resp.bodyStream()) {
			@Override
			public void close() throws IOException {
				try {
					super.close();
				} finally {
					resp.close();
				}
			}
		};
	}

	/**
	 * Download full catalog from {@link AsnSourceUrls#META_JSON_URL}, upsert by asn.
	 * Sets {@code asn.meta.lastSyncAt} / {@code asn.meta.lastSyncError}.
	 * <p>
	 * 中途失敗時已寫入的批次會留著（都是依 asn 的 upsert，重跑即可補齊），並記下錯誤再拋出。
	 *
	 * @return number of rows upserted
	 */
	public int syncFromRemote() {
		processed.set(0);
		long now = System.currentTimeMillis();
		try {
			List<AsMetaRow> batch = new ArrayList<>(SYNC_BATCH);
			try (InputStream in = source.open()) {
				parseAsJson(in, row -> {
					batch.add(row);
					if (batch.size() >= SYNC_BATCH) {
						upsertBatch(batch, now);
						batch.clear();
					}
				});
			}
			upsertBatch(batch, now);
		} catch (Throwable e) {
			// Throwable：OutOfMemoryError 這類 Error 也要留下紀錄，否則畫面上看不出同步失敗
			String msg = StrUtil.isNotBlank(e.getMessage()) ? e.getMessage() : e.getClass().getSimpleName();
			logger.error("AsMeta sync failed after {} rows: {}", processed.get(), msg);
			try {
				settingService.set("asn.meta.lastSyncError", StrUtil.maxLength(msg, MAX_ERROR_LEN));
			} catch (Exception ignored) {
				// 記錄失敗不蓋掉原本的錯誤
			}
			throw new IllegalStateException("AsMeta sync failed url=" + AsnSourceUrls.META_JSON_URL, e);
		}
		int n = processed.get();
		settingService.set("asn.meta.lastSyncAt", String.valueOf(now));
		settingService.set("asn.meta.lastSyncError", "");
		logger.info("AsMeta sync done: {} rows from {}", n, AsnSourceUrls.META_JSON_URL);
		return n;
	}

	/** 一批依 asn upsert：先一次查出這批已存在的資料列，再整批在同一個交易寫入。 */
	private void upsertBatch(List<AsMetaRow> batch, long now) {
		if (batch.isEmpty()) {
			return;
		}
		List<String> asns = new ArrayList<>(batch.size());
		for (AsMetaRow row : batch) {
			asns.add(row.asn);
		}
		Map<String, AsMeta> existing = new HashMap<>();
		for (AsMeta m : sqlHelper.findListByQuery(new ConditionAndWrapper().in("asn", asns), AsMeta.class)) {
			existing.put(m.getAsn(), m);
		}
		List<AsMeta> out = new ArrayList<>(batch.size());
		for (AsMetaRow row : batch) {
			AsMeta m = existing.get(row.asn);
			if (m == null) {
				m = new AsMeta();
				// 同一批內重複的 asn 只留一筆
				existing.put(row.asn, m);
				out.add(m);
			} else if (!out.contains(m)) {
				out.add(m);
			}
			m.setAsn(row.asn);
			m.setHandle(row.handle);
			m.setDescription(row.description);
			m.setCountryCode(row.countryCode);
			m.setCategory(row.category);
			m.setNetworkRole(row.networkRole);
			m.setOrigin(row.origin);
			m.setLastAnnounced(row.lastAnnounced);
			m.setSyncedAt(now);
		}
		sqlHelper.saveAllInTx(out);
		processed.addAndGet(batch.size());
	}

	/**
	 * Search AsMeta with optional free-text, category, and country filters.
	 * <p>
	 * Free-text: digits → exact asn match; otherwise OR like on handle + description.
	 */
	public Page search(Page page, String q, String category, String countryCode) {
		ConditionAndWrapper c = new ConditionAndWrapper();
		if (StrUtil.isNotBlank(category)) {
			c.eq("category", category);
		}
		if (StrUtil.isNotBlank(countryCode)) {
			c.eq("countryCode", countryCode.trim().toUpperCase());
		}
		if (StrUtil.isNotBlank(q)) {
			String qq = q.trim();
			if (qq.matches("\\d+")) {
				c.eq("asn", qq);
			} else {
				// handle OR description like (ConditionOrWrapper)
				c.and(new ConditionOrWrapper().like("handle", qq).like("description", qq));
			}
		}
		return sqlHelper.findPage(c, page, AsMeta.class);
	}

	/** Package-visible DTO for parse results (also used by unit tests). */
	public static class AsMetaRow {
		public String asn;
		public String handle;
		public String description;
		public String countryCode;
		public String category;
		public String networkRole;
		public String origin;
		public String lastAnnounced;
	}
}
