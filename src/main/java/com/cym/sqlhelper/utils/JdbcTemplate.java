package com.cym.sqlhelper.utils;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Map.Entry;
import java.util.Set;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.SQLConstants;
import com.cym.sqlhelper.config.DataSourceEmbed;

import cn.hutool.core.util.StrUtil;
import cn.hutool.db.Db;
import cn.hutool.db.Entity;

@Component
public class JdbcTemplate {
	@Inject
	DataSourceEmbed dataSourceEmbed;
	SnowFlake snowFlake = new SnowFlake(1, 1);
	static Logger logger = LoggerFactory.getLogger(JdbcTemplate.class);
	/** 目前執行緒的 runInTx 狀態；沒有值代表不在 runInTx 裡 */
	private final ThreadLocal<TxState> currentTx = new ThreadLocal<>();

	private static class TxState {
		/** 加入這個交易的內層第一次丟出的例外；有值就只能復原，不能提交 */
		Throwable nestedFailure;
	}

	/**
	 * 綁定參數正規化:所有欄位皆為 TEXT,統一以 String(或 null)綁定,消除跨 DB 型別行為差異
	 * (SQLite 動態型別 vs PostgreSQL 嚴格型別;實測 PG 存 Boolean 得 'true'、SQLite 得 '1',
	 * 導致 eq(field, true) 查詢在 SQLite 上永遠 miss)。
	 * Boolean → "1"/"0"(對齊 legacy sqlite-jdbc 存法);Number → 十進位字串;其餘 → toString()。
	 */
	static Object normalize(Object value) {
		if (value == null || value instanceof String) {
			return value;
		}
		if (value instanceof Boolean) {
			return ((Boolean) value) ? "1" : "0";
		}
		return value.toString();
	}

	private static Object[] normalizeAll(Object... array) {
		if (array == null) {
			return array;
		}
		Object[] out = new Object[array.length];
		for (int i = 0; i < array.length; i++) {
			out[i] = normalize(array[i]);
		}
		return out;
	}

	@FunctionalInterface
	public interface ConnectionWork<T> {
		T apply(Connection connection) throws SQLException;
	}

	public <T> T withConnection(ConnectionWork<T> work) {
		try (Connection connection = dataSourceEmbed.getDataSource().getConnection()) {
			return work.apply(connection);
		} catch (SQLException e) {
			throw new IllegalStateException("WAF database query failed", e);
		}
	}

	void evict(Connection connection) {
		dataSourceEmbed.evict(connection);
	}

	/** Read using the caller's transaction and connection. */
	public List<Map<String, Object>> queryForList(Connection connection, String sql, List<String> values) throws SQLException {
		return queryForList(connection, sql, values, WafSiteQuery.ReadBudget.UNLIMITED);
	}

	public List<Map<String, Object>> queryForList(Connection connection, String sql, List<String> values,
			WafSiteQuery.ReadBudget budget) throws SQLException {
		try (PreparedStatement statement = connection.prepareStatement(sql); var watch = budget.watch(statement)) {
			for (int i = 0; i < values.size(); i++) {
				statement.setString(i + 1, values.get(i));
			}
			try (ResultSet result = statement.executeQuery()) {
				ResultSetMetaData meta = result.getMetaData();
				List<Map<String, Object>> rows = new ArrayList<>();
				while (result.next()) {
					Map<String, Object> row = new HashMap<>();
					for (int i = 1; i <= meta.getColumnCount(); i++) {
						row.put(meta.getColumnLabel(i), result.getObject(i));
					}
					rows.add(row);
				}
				return rows;
			}
		}
	}

	public List<Map<String, Object>> queryForList(String formatSql, Object... array) {
		try {
//			System.out.println(">>>queryForList sql:"+formatSql+" array:"+ Arrays.toString(array));
			List<Entity> list = Db.use(dataSourceEmbed.getDataSource()).query(formatSql, normalizeAll(array));

			List<Map<String, Object>> mapList = new ArrayList<>();
			for (Entity entity : list) {
				Map<String, Object> map = new HashMap<>();
				for (Map.Entry entry : entity.entrySet()) {
//					if (entry.getValue() instanceof JdbcClob) {
//						map.put(entry.getKey().toString(), clobToStr((JdbcClob) entry.getValue()));
//					} else {
					map.put(entry.getKey().toString(), entry.getValue());
//					}

				}
				mapList.add(map);
			}

			return mapList;
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			throw new RuntimeException(e);
		}
	}

//	public String clobToStr(JdbcClob jdbcClob) {
//		try {
//			StringBuilder builder = new StringBuilder();
//			Reader rd = jdbcClob.getCharacterStream();
//			char[] str = new char[1];
//			while (rd.read(str) != -1) {
//				builder.append(new String(str));
//			}
//			return builder.toString();
//		} catch (Exception e) {
//			e.printStackTrace();
//		}
//
//		return null;
//	}

	public Set<String> queryForColumn(Class clazz) throws SQLException {
		Set<String> set = new HashSet<>();
		String uuid = snowFlake.nextId();
		Entity entity = new Entity();
		entity.setTableName(StrUtil.toUnderlineCase(clazz.getSimpleName()));
		entity.set("id", uuid);
		Db.use(dataSourceEmbed.getDataSource()).insert(entity);
		List<Entity> list = Db.use(dataSourceEmbed.getDataSource()).query("select * from " + SQLConstants.SUFFIX + StrUtil.toUnderlineCase(clazz.getSimpleName()) + SQLConstants.SUFFIX + " where id = ?",
				uuid);

		for (Entity entityOne : list) {
			set = entityOne.getFieldNames();
		}
		Db.use(dataSourceEmbed.getDataSource()).del(entity);

		return set;
	}

	public Long queryForCount(String formatSql, Object... array) {
		List<Map<String, Object>> list = queryForList(formatSql, array);
		if (list != null && list.size() != 0) {
			Map<String, Object> map = list.get(0);
			for (Entry<String, Object> entity : map.entrySet()) {
				if (entity.getValue() instanceof Long) {
					return (Long) entity.getValue();
				}
				if (entity.getValue() instanceof Integer) {
					return ((Integer) entity.getValue()).longValue();
				}
				if (entity.getValue() instanceof Short) {
					return ((Short) entity.getValue()).longValue();
				}
			}
		}

		return 0l;
	}

	/**
	 * DML 執行:失敗必須拋出 — 過去這裡吞掉 SQLException 只記 log,造成「UI 假成功、資料沒存」
	 * 的靜默資料遺失(使用者視角:修改不能修改)。best-effort DDL 請改用 executeQuietly()。
	 */
	public void execute(String formatSql, Object... array) {
		try {
//			System.out.println(">>>execute sql:"+formatSql);
			Db.use(dataSourceEmbed.getDataSource()).execute(formatSql, normalizeAll(array));
		} catch (SQLException e) {
			logger.error(e.getMessage(), e);
			throw new RuntimeException(e);
		}
	}

	/**
	 * 把 work 裡的多步讀寫放進同一個交易：正常結束才 commit，丟出任何例外就全部 rollback，原本的 RuntimeException／Error 原樣往外丟；
	 * 資料庫在開始或提交時丟的 SQLException 記錄後包成 RuntimeException。work 裡照常呼叫 SqlHelper，自動用同一條連線；
	 * 已經在 runInTx 裡（同一個執行緒）再呼叫就加入外層交易，不另外提交；內層丟過例外，整個交易就只能復原，
	 * 外層接住後正常結束也不會提交，改丟 RuntimeException（cause 是內層的例外）。
	 * 限制：work 裡不可呼叫 inTransaction、withConnection（連線池只有 1 條，會等自己佔住的連線），
	 * 不可換執行緒做資料庫操作，也不要做檔案、網路 I/O 或取其他鎖。
	 */
	public void runInTx(Runnable work) {
		TxState outer = currentTx.get();
		if (outer != null) {
			try {
				work.run();
			} catch (Throwable t) {
				if (outer.nestedFailure == null) {
					outer.nestedFailure = t;
				}
				throw t;
			}
			return;
		}
		TxState state = new TxState();
		currentTx.set(state);
		try {
			Db.use(dataSourceEmbed.getDataSource()).tx(db -> {
				work.run();
				if (state.nestedFailure != null) {
					throw new RuntimeException("Transaction rolled back because a nested runInTx failed", state.nestedFailure);
				}
			});
		} catch (SQLException e) {
			// hutool 的 tx 會把 work 丟的例外包成 SQLException，拆開還原
			if (e.getCause() instanceof RuntimeException) {
				throw (RuntimeException) e.getCause();
			}
			if (e.getCause() instanceof Error) {
				throw (Error) e.getCause();
			}
			logger.error(e.getMessage(), e);
			throw new RuntimeException(e);
		} finally {
			currentTx.remove();
		}
	}

	/**
	 * 多筆 DML 包在同一個交易內執行（一次 commit）。大量寫入用：逐筆 autocommit 在 SQLite 上每筆都要落盤。
	 * 任一筆失敗整批 rollback 並拋出。連線池只有 1 條，交易期間其他查詢會等待，呼叫端要自己控制每批筆數。
	 * 在 runInTx 裡呼叫時加入外層交易，由外層一起提交或復原；任一筆失敗，外層就只能復原。
	 */
	public void executeInTx(List<String> sqls, List<Object[]> params) {
		if (sqls == null || sqls.isEmpty()) {
			return;
		}
		if (currentTx.get() != null) {
			// 再開一次 Db.tx 會提前提交外層；經 runInTx 加入，失敗才會記成只能復原
			runInTx(() -> {
				for (int i = 0; i < sqls.size(); i++) {
					execute(sqls.get(i), params.get(i));
				}
			});
			return;
		}
		try {
			Db.use(dataSourceEmbed.getDataSource()).tx(db -> {
				for (int i = 0; i < sqls.size(); i++) {
					db.execute(sqls.get(i), normalizeAll(params.get(i)));
				}
			});
		} catch (SQLException e) {
			logger.error(e.getMessage(), e);
			throw new RuntimeException(e);
		}
	}

	/** 交易內的工作：所有查寫都用傳入的 Connection，不得再向連線池借連線（連線池上限 1 時會卡住自己） */
	@FunctionalInterface
	public interface TransactionWork<T> {
		T run(Connection connection) throws Exception;
	}

	/**
	 * 借一條連線、關掉 autocommit，把它交給 work；正常結束 commit，任何例外 rollback 後拋出
	 * （RuntimeException／Error 原樣拋出，其他包成 RuntimeException）。結束時還原 autocommit 並歸還連線。
	 */
	public <T> T inTransaction(TransactionWork<T> work) {
		Connection connection;
		try {
			connection = dataSourceEmbed.getDataSource().getConnection();
		} catch (SQLException e) {
			throw new RuntimeException(e);
		}
		try {
			boolean autoCommit = connection.getAutoCommit();
			connection.setAutoCommit(false);
			try {
				T result = work.run(connection);
				connection.commit();
				return result;
			} catch (Throwable t) {
				try {
					connection.rollback();
				} catch (SQLException rollback) {
					t.addSuppressed(rollback);
				}
				if (t instanceof RuntimeException r) {
					throw r;
				}
				if (t instanceof Error err) {
					throw err;
				}
				throw new RuntimeException(t);
			} finally {
				try {
					connection.setAutoCommit(autoCommit);
				} catch (SQLException restore) {
					logger.warn("Unable to restore autocommit", restore);
				}
			}
		} catch (SQLException e) {
			throw new RuntimeException(e);
		} finally {
			try {
				connection.close();
			} catch (SQLException close) {
				logger.warn("Unable to return connection", close);
			}
		}
	}

	/** best-effort 執行(僅供存在性守衛後的 DDL:建表/建索引/加欄位),失敗只記 log 不拋出。 */
	public void executeQuietly(String formatSql, Object... array) {
		try {
			Db.use(dataSourceEmbed.getDataSource()).execute(formatSql, normalizeAll(array));
		} catch (SQLException e) {
			logger.error(e.getMessage(), e);
		}
	}

	public String databaseProductName() {
		try (Connection connection = dataSourceEmbed.getDataSource().getConnection()) {
			return connection.getMetaData().getDatabaseProductName();
		} catch (SQLException e) {
			logger.warn("Unable to read database product name", e);
			return null;
		}
	}

	/** 執行 DDL，失敗時拋出 SQLException、不記 log，由呼叫端決定如何處理 */
	public void executeDdl(String sql) throws SQLException {
		Db.use(dataSourceEmbed.getDataSource()).execute(sql);
	}

}
