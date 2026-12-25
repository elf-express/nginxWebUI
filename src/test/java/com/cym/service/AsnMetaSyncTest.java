package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.config.SQLConstants;
import com.cym.model.AsMeta;
import com.cym.service.AsnMetaService.AsMetaRow;
import com.cym.sqlhelper.config.DataSourceEmbed;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.JdbcTemplate;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.sqlhelper.utils.SqlUtils;
import com.cym.sqlhelper.utils.TableUtils;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** ASN 名錄同步：串流解析、分批 upsert、狀態與錯誤紀錄（不連網路） */
class AsnMetaSyncTest {
	private InMemorySqlHelper sql;
	private SettingService settings;
	private AsnMetaService service;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		settings = new SettingService();
		settings.sqlHelper = sql;
		service = new AsnMetaService();
		service.sqlHelper = sql;
		service.settingService = settings;
	}

	/** 與真實 as.json 同形狀：帶用不到的 stats（巢狀物件與陣列） */
	private static String feed(int count, String description) {
		StringBuilder sb = new StringBuilder("[");
		for (int i = 1; i <= count; i++) {
			if (i > 1) {
				sb.append(',');
			}
			sb.append("{\"asn\":").append(i).append(",\"metadata\":{\"handle\":\"H").append(i).append("\",\"description\":\"").append(description)
					.append("\",\"countryCode\":\"TW\",\"country\":\"Taiwan\",\"origin\":\"authoritative\",\"category\":\"hosting\","
							+ "\"networkRole\":\"stub\",\"registered\":null},"
							+ "\"stats\":{\"ipv4\":{\"prefixes\":8},\"ipv6\":null,\"connectivity\":{\"providerAsns\":[7046,29132]}},"
							+ "\"lastAnnounced\":\"2026-12-08\"}");
		}
		return sb.append(']').toString();
	}

	private static InputStream stream(String s) {
		return new ByteArrayInputStream(s.getBytes(StandardCharsets.UTF_8));
	}

	@Test
	void streamParseReadsFieldsAndSkipsStats() throws Exception {
		List<AsMetaRow> rows = new ArrayList<>();
		int n = AsnMetaService.parseAsJson(stream(feed(3, "Example Net")), rows::add);
		assertEquals(3, n);
		AsMetaRow r = rows.get(2);
		assertEquals("3", r.asn);
		assertEquals("H3", r.handle);
		assertEquals("Example Net", r.description);
		assertEquals("TW", r.countryCode);
		assertEquals("hosting", r.category);
		assertEquals("stub", r.networkRole);
		assertEquals("authoritative", r.origin);
		assertEquals("2026-12-08", r.lastAnnounced);
	}

	@Test
	void streamParseRejectsTruncatedOrNonArray() {
		String full = feed(3, "x");
		assertThrows(IOException.class, () -> AsnMetaService.parseAsJson(stream(full.substring(0, full.length() - 40)), r -> {
		}));
		assertThrows(IOException.class, () -> AsnMetaService.parseAsJson(stream("{\"asn\":1}"), r -> {
		}));
	}

	/** 超過一批（500）也全部寫入；重跑是更新不是重複新增 */
	@Test
	void syncUpsertsAcrossBatchesWithoutDuplicates() {
		int count = AsnMetaService.SYNC_BATCH * 2 + 201;
		service.source = () -> stream(feed(count, "first"));
		assertEquals(count, service.syncFromRemote());
		assertEquals(count, sql.findAllCount(AsMeta.class));

		service.source = () -> stream(feed(count, "second"));
		assertEquals(count, service.syncFromRemote());
		assertEquals(count, sql.findAllCount(AsMeta.class));
		AsMeta last = sql.findOneByQuery(new ConditionAndWrapper().eq("asn", String.valueOf(count)), AsMeta.class);
		assertEquals("second", last.getDescription());

		Map<String, Object> st = service.status();
		assertEquals(false, st.get("syncing"));
		assertEquals(count, st.get("processed"));
		assertEquals((long) count, st.get("total"));
		assertNotNull(st.get("lastSyncAt"));
		assertEquals("", st.get("lastSyncError"));
	}

	/** 來源失敗：記下錯誤、既有名錄不動；之後成功會清掉錯誤 */
	@Test
	void syncFailureIsRecordedAndKeepsExistingRows() {
		service.source = () -> stream(feed(5, "ok"));
		service.syncFromRemote();

		service.source = () -> {
			throw new IOException("HTTP 503");
		};
		assertThrows(IllegalStateException.class, () -> service.syncFromRemote());
		assertEquals("sync_failed", service.status().get("lastSyncError"));
		assertEquals(5L, service.status().get("total"));

		service.source = () -> stream(feed(5, "ok"));
		service.syncFromRemote();
		assertEquals("", service.status().get("lastSyncError"));
	}

	/** E-616（D-DA25）：設定與回應只留固定代碼，原始例外訊息只寫 log */
	@Test
	void syncFailureStoresFixedCodeOnly() {
		service.source = () -> {
			throw new IOException("jdbc:secret-host");
		};
		try (LogCapture log = LogCapture.attach(AsnMetaService.class)) {
			assertThrows(IllegalStateException.class, () -> service.syncFromRemote());
			assertEquals(1, log.messages().stream().filter(msg -> msg.contains("secret-host")).count(), log.messages().toString());
		}
		assertEquals("sync_failed", service.status().get("lastSyncError"));
		assertEquals("sync_failed", settings.get("asn.meta.lastSyncError"));
		assertFalse(JSONUtil.toJsonStr(service.status()).contains("secret-host"));
	}

	/** 內容截斷：已完成的批次留著（upsert 可重跑），錯誤有紀錄 */
	@Test
	void truncatedFeedKeepsFinishedBatchesAndRecordsError() {
		String full = feed(AsnMetaService.SYNC_BATCH + 50, "x");
		service.source = () -> stream(full.substring(0, full.length() - 40));
		assertThrows(IllegalStateException.class, () -> service.syncFromRemote());
		assertEquals((long) AsnMetaService.SYNC_BATCH, service.status().get("total"));
		assertNotEquals("", service.status().get("lastSyncError"));
		assertNull(service.status().get("lastSyncAt"));
	}

	@Test
	void beginSyncIsSingleFlightAndResetsProgress() {
		service.source = () -> stream(feed(3, "x"));
		service.syncFromRemote();
		assertTrue(service.tryBeginSync());
		assertFalse(service.tryBeginSync());
		assertEquals(true, service.status().get("syncing"));
		assertEquals(0, service.status().get("processed"));
		service.endSync();
		assertTrue(service.tryBeginSync());
		service.endSync();
	}

	/** 實際 SQL（SQLite）：分批交易寫入、重跑更新同一列；交易內任一筆失敗整批 rollback */
	@Test
	void syncOnSqliteWritesInTransactions() throws Exception {
		String oldSuffix = SQLConstants.SUFFIX;
		String oldOrderType = SQLConstants.ORDER_TYPE_INT;
		String oldLimitScript = SQLConstants.LIMIT_SCRIPT;
		HikariConfig config = new HikariConfig();
		config.setJdbcUrl("jdbc:sqlite::memory:");
		config.setDriverClassName("org.sqlite.JDBC");
		config.setMaximumPoolSize(1);
		try (HikariDataSource dataSource = new HikariDataSource(config)) {
			SQLConstants.SUFFIX = "`";
			SQLConstants.ORDER_TYPE_INT = "SIGNED";
			SQLConstants.LIMIT_SCRIPT = " LIMIT {offset},{limit}";
			DataSourceEmbed embed = new DataSourceEmbed();
			embed.setDataSource(dataSource);
			JdbcTemplate jdbc = new JdbcTemplate();
			ReflectUtil.setFieldValue(jdbc, "dataSourceEmbed", embed);
			SqlUtils sqlUtils = new SqlUtils();
			ReflectUtil.setFieldValue(sqlUtils, "jdbcTemplate", jdbc);
			ReflectUtil.setFieldValue(sqlUtils, "print", false);
			TableUtils tableUtils = new TableUtils();
			ReflectUtil.setFieldValue(tableUtils, "jdbcTemplate", jdbc);
			ReflectUtil.setFieldValue(tableUtils, "sqlUtils", sqlUtils);
			SqlHelper real = new SqlHelper();
			ReflectUtil.setFieldValue(real, "jdbcTemplate", jdbc);
			ReflectUtil.setFieldValue(real, "tableUtils", tableUtils);
			ReflectUtil.setFieldValue(real, "print", false);
			tableUtils.initTable(AsMeta.class);

			int count = AsnMetaService.SYNC_BATCH + 7;
			service.sqlHelper = real;
			service.source = () -> stream(feed(count, "first"));
			assertEquals(count, service.syncFromRemote());
			assertEquals(count, real.findAllCount(AsMeta.class));
			AsMeta before = real.findOneByQuery(new ConditionAndWrapper().eq("asn", "7"), AsMeta.class);
			assertEquals("first", before.getDescription());
			assertEquals("hosting", before.getCategory());
			assertNotNull(before.getCreateTime());

			service.source = () -> stream(feed(count, "second"));
			service.syncFromRemote();
			assertEquals(count, real.findAllCount(AsMeta.class));
			AsMeta after = real.findOneByQuery(new ConditionAndWrapper().eq("asn", "7"), AsMeta.class);
			assertEquals(before.getId(), after.getId());
			assertEquals("second", after.getDescription());

			// 第二句失敗 → 第一句也不能留下
			List<String> sqls = List.of("INSERT INTO `as_meta` (`id`,`asn`) VALUES (?,?)", "INSERT INTO `no_such_table` (`id`) VALUES (?)");
			List<Object[]> params = List.of(new Object[] { "tx-1", "999999" }, new Object[] { "tx-2" });
			assertThrows(RuntimeException.class, () -> jdbc.executeInTx(sqls, params));
			assertEquals(count, real.findAllCount(AsMeta.class));
		} finally {
			SQLConstants.SUFFIX = oldSuffix;
			SQLConstants.ORDER_TYPE_INT = oldOrderType;
			SQLConstants.LIMIT_SCRIPT = oldLimitScript;
		}
	}
}
