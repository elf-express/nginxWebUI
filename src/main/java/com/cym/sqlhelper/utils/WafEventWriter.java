package com.cym.sqlhelper.utils;

import java.lang.reflect.Field;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Supplier;

import com.cym.config.SQLConstants;
import com.cym.model.WafEvent;
import com.cym.model.WafEventRule;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.core.util.StrUtil;

/**
 * WAF 事件一批的寫入（E-501）：在 {@link JdbcTemplate#inTransaction} 交付的同一條 Connection 上完成
 * 已存 alert 查重、事件查找、事件新增／更新與規則新增，不向連線池借第二條連線。
 * 參數與 {@link JdbcTemplate} 一樣以 TEXT（字串或 null）綁定；id 沿用 SqlHelper 的 SnowFlake，依呼叫順序遞增。
 */
public final class WafEventWriter {
	static final int CHUNK = 500;

	private final Connection connection;
	private final SqlHelper sqlHelper;
	private final Supplier<String> ids;
	private final boolean postgresql;

	public WafEventWriter(Connection connection, SqlHelper sqlHelper, Supplier<String> ids) throws SQLException {
		this.connection = connection;
		this.sqlHelper = sqlHelper;
		this.ids = ids != null ? ids : idsOf(sqlHelper);
		this.postgresql = "PostgreSQL".equalsIgnoreCase(connection.getMetaData().getDatabaseProductName());
	}

	/** SqlHelper 用的 id 來源（同一個 SnowFlake，與其他寫入不會撞號） */
	public static Supplier<String> idsOf(SqlHelper sqlHelper) {
		return sqlHelper.snowFlake::nextId;
	}

	public String newId() {
		return ids.get();
	}

	/** 這些 alert 鍵中已存過規則的 */
	public Set<String> existingAlertIds(List<String> alertIds) throws SQLException {
		Set<String> found = new HashSet<>();
		String q = SQLConstants.SUFFIX;
		for (int i = 0; i < alertIds.size(); i += CHUNK) {
			List<String> chunk = alertIds.subList(i, Math.min(i + CHUNK, alertIds.size()));
			String sql = "SELECT " + q + "alert_id" + q + " FROM " + q + "waf_event_rule" + q + " WHERE " + q + "alert_id" + q + " IN ("
					+ marks(chunk.size(), "?") + ")";
			for (Map<String, Object> row : query(sql, chunk)) {
				Object v = row.get("alert_id");
				if (v != null) {
					found.add(v.toString());
				}
			}
		}
		return found;
	}

	/** 這些 eventKey 已存在的事件；PostgreSQL 以 md5 表達式索引找候選，再以完整鍵等值複核 */
	public Map<String, WafEvent> findEvents(List<String> keys) throws SQLException {
		Map<String, WafEvent> byKey = new LinkedHashMap<>();
		String q = SQLConstants.SUFFIX;
		for (int i = 0; i < keys.size(); i += CHUNK) {
			List<String> chunk = keys.subList(i, Math.min(i + CHUNK, keys.size()));
			List<Object> values = new ArrayList<>(chunk);
			String sql;
			if (postgresql) {
				values.addAll(chunk);
				sql = "SELECT * FROM \"waf_event\" WHERE md5(\"event_key\") IN (" + marks(chunk.size(), "md5(?)") + ") AND \"event_key\" IN ("
						+ marks(chunk.size(), "?") + ")";
			} else {
				sql = "SELECT * FROM " + q + "waf_event" + q + " WHERE " + q + "event_key" + q + " IN (" + marks(chunk.size(), "?") + ")";
			}
			for (WafEvent e : sqlHelper.buildObjects(query(sql, values), WafEvent.class)) {
				byKey.putIfAbsent(e.getEventKey(), e);
			}
		}
		return byKey;
	}

	/** 這些事件的規則列記下的 alert 鍵：事件 id → alert 鍵 */
	public Map<String, Set<String>> alertIdsOf(List<String> eventIds) throws SQLException {
		Map<String, Set<String>> byEvent = new LinkedHashMap<>();
		String q = SQLConstants.SUFFIX;
		for (int i = 0; i < eventIds.size(); i += CHUNK) {
			List<String> chunk = eventIds.subList(i, Math.min(i + CHUNK, eventIds.size()));
			String sql = "SELECT " + q + "event_id" + q + "," + q + "alert_id" + q + " FROM " + q + "waf_event_rule" + q + " WHERE " + q
					+ "event_id" + q + " IN (" + marks(chunk.size(), "?") + ")";
			for (Map<String, Object> row : query(sql, chunk)) {
				Object alertId = row.get("alert_id");
				if (alertId != null) {
					byEvent.computeIfAbsent(row.get("event_id").toString(), k -> new HashSet<>()).add(alertId.toString());
				}
			}
		}
		return byEvent;
	}

	/** 依序新增（JDBC batch）；沒有 id 的先分配，並補上建立／更新時間 */
	public void insertEvents(List<WafEvent> events) throws SQLException {
		insert(events, WafEvent.class);
	}

	public void insertRules(List<WafEventRule> rules) throws SQLException {
		insert(rules, WafEventRule.class);
	}

	/** 依 id 更新非 null 欄位（與 SqlHelper.updateById 相同），同樣欄位組合的放進同一個 batch */
	public void updateEvents(List<WafEvent> events) throws SQLException {
		long now = System.currentTimeMillis();
		String q = SQLConstants.SUFFIX;
		Map<String, List<List<Object>>> bySql = new LinkedHashMap<>();
		for (WafEvent e : events) {
			e.setUpdateTime(now);
			List<String> sets = new ArrayList<>();
			List<Object> values = new ArrayList<>();
			for (Field field : ReflectUtil.getFields(WafEvent.class)) {
				Object v = ReflectUtil.getFieldValue(e, field);
				if (!"id".equals(field.getName()) && v != null) {
					sets.add(q + StrUtil.toUnderlineCase(field.getName()) + q + "=?");
					values.add(v);
				}
			}
			values.add(e.getId());
			String sql = "UPDATE " + q + "waf_event" + q + " SET " + String.join(",", sets) + " WHERE id = ?";
			bySql.computeIfAbsent(sql, k -> new ArrayList<>()).add(values);
		}
		for (Map.Entry<String, List<List<Object>>> entry : bySql.entrySet()) {
			batch(entry.getKey(), entry.getValue());
		}
	}

	private <T> void insert(List<T> rows, Class<T> clazz) throws SQLException {
		if (rows.isEmpty()) {
			return;
		}
		long now = System.currentTimeMillis();
		String q = SQLConstants.SUFFIX;
		Field[] fields = ReflectUtil.getFields(clazz);
		List<String> columns = new ArrayList<>();
		for (Field field : fields) {
			columns.add(q + StrUtil.toUnderlineCase(field.getName()) + q);
		}
		String sql = "INSERT INTO " + q + StrUtil.toUnderlineCase(clazz.getSimpleName()) + q + " (" + String.join(",", columns) + ") VALUES ("
				+ marks(fields.length, "?") + ")";
		List<List<Object>> params = new ArrayList<>();
		for (T row : rows) {
			if (ReflectUtil.getFieldValue(row, "id") == null) {
				ReflectUtil.setFieldValue(row, "id", newId());
			}
			ReflectUtil.setFieldValue(row, "createTime", now);
			ReflectUtil.setFieldValue(row, "updateTime", now);
			List<Object> values = new ArrayList<>();
			for (Field field : fields) {
				values.add(ReflectUtil.getFieldValue(row, field));
			}
			params.add(values);
		}
		batch(sql, params);
	}

	private void batch(String sql, List<List<Object>> params) throws SQLException {
		try (PreparedStatement ps = connection.prepareStatement(sql)) {
			for (List<Object> values : params) {
				bind(ps, values);
				ps.addBatch();
			}
			ps.executeBatch();
		}
	}

	private List<Map<String, Object>> query(String sql, List<?> values) throws SQLException {
		List<Map<String, Object>> rows = new ArrayList<>();
		try (PreparedStatement ps = connection.prepareStatement(sql)) {
			bind(ps, values);
			try (ResultSet rs = ps.executeQuery()) {
				ResultSetMetaData md = rs.getMetaData();
				while (rs.next()) {
					Map<String, Object> row = new LinkedHashMap<>();
					for (int i = 1; i <= md.getColumnCount(); i++) {
						row.put(md.getColumnLabel(i).toLowerCase(Locale.ROOT), rs.getObject(i));
					}
					rows.add(row);
				}
			}
		}
		return rows;
	}

	private static void bind(PreparedStatement ps, List<?> values) throws SQLException {
		for (int i = 0; i < values.size(); i++) {
			Object v = JdbcTemplate.normalize(values.get(i));
			if (v == null) {
				ps.setNull(i + 1, java.sql.Types.VARCHAR);
			} else {
				ps.setString(i + 1, (String) v);
			}
		}
	}

	private static String marks(int n, String mark) {
		return String.join(",", Collections.nCopies(n, mark));
	}
}
