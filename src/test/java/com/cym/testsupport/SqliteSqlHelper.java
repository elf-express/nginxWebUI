package com.cym.testsupport;

import com.cym.config.SQLConstants;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.model.OperateLog;
import com.cym.sqlhelper.config.DataSourceEmbed;
import com.cym.sqlhelper.utils.JdbcTemplate;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.sqlhelper.utils.SqlUtils;
import com.cym.sqlhelper.utils.TableUtils;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;

import cn.hutool.core.util.ReflectUtil;

/**
 * 真的 SqlHelper 接記憶體 SQLite，建好 Bak、BakSub、OperateLog 三張表；查詢順序等行為和正式相同，
 * {@link InMemorySqlHelper} 只照插入順序回傳。用完要關閉：SQL 方言是全域設定，關閉時還原。
 */
public class SqliteSqlHelper extends SqlHelper implements AutoCloseable {
	private final String oldSuffix = SQLConstants.SUFFIX;
	private final String oldOrderType = SQLConstants.ORDER_TYPE_INT;
	private final String oldLimitScript = SQLConstants.LIMIT_SCRIPT;
	private final HikariDataSource dataSource;

	public SqliteSqlHelper() throws Exception {
		this(new Class<?>[0]);
	}

	/** 三張表之外，另外建 extraTables 的表 */
	public SqliteSqlHelper(Class<?>... extraTables) throws Exception {
		HikariConfig config = new HikariConfig();
		config.setJdbcUrl("jdbc:sqlite::memory:");
		config.setDriverClassName("org.sqlite.JDBC");
		// 每個連線各有一個記憶體資料庫，只能開一個
		config.setMaximumPoolSize(1);
		dataSource = new HikariDataSource(config);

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
		ReflectUtil.setFieldValue(this, "jdbcTemplate", jdbc);
		ReflectUtil.setFieldValue(this, "tableUtils", tableUtils);
		ReflectUtil.setFieldValue(this, "print", false);
		for (Class<?> type : new Class<?>[]{Bak.class, BakSub.class, OperateLog.class}) {
			tableUtils.initTable(type);
		}
		for (Class<?> type : extraTables) {
			tableUtils.initTable(type);
		}
	}

	@Override
	public void close() {
		dataSource.close();
		SQLConstants.SUFFIX = oldSuffix;
		SQLConstants.ORDER_TYPE_INT = oldOrderType;
		SQLConstants.LIMIT_SCRIPT = oldLimitScript;
	}
}
