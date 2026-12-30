package com.cym.service;

import java.sql.PreparedStatement;
import java.util.Map;
import java.util.Set;
import java.util.function.Supplier;

import com.cym.config.SQLConstants;
import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.model.Setting;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.JdbcTemplate;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.sqlhelper.utils.WafEventWriter;

@Component
public class SettingService {
	@Inject
	SqlHelper sqlHelper;
	@Inject
	JdbcTemplate jdbcTemplate;

	/** lang 的快取：每個請求都會讀，set／remove 時同步更新或清除 */
	String cachedLang;

	public void set(String key, String value) {
		Setting setting = sqlHelper.findOneByQuery(new ConditionAndWrapper().eq("key", key), Setting.class);
		if (setting == null) {
			setting = new Setting();
		}

		setting.setKey(key);
		setting.setValue(value);

		sqlHelper.insertOrUpdate(setting);
		if ("lang".equals(key)) {
			cachedLang = value;
		}
	}

	/**
	 * 依呼叫端提供的 key 回傳 setting 值前，必須以 {@link #isSecretKey(String)}
	 * 同時檢查輸入的 key 與 {@link #findSetting(String)} 命中列的 key，排除機密。
	 * 本清單只保護 setting 的通用讀取；qpsMonitorToken 也會寫入 nginx.conf。
	 * sso_clientID 是公開識別碼。
	 */
	public static final Set<String> SECRET_KEYS = Set.of("mail_pass", "ai.apiKey", "sso_clientSecret",
			"password", "username", "qpsMonitorToken", "remoteCode", "crowdsecWafWebhookUrl");

	public static boolean isSecretKey(String key) {
		return key != null && SECRET_KEYS.stream().anyMatch(key.trim()::equalsIgnoreCase);
	}

	/**
	 * SMTP 設定的 key（mail_ 開頭，含 mail_pass）。只能經超管的 admin/updateMailSetting 寫入：
	 * 若能改 mail_host，下次寄信就會拿保存的 mail_pass 向別人的主機做 SMTP AUTH。trim 後忽略大小寫。
	 */
	public static boolean isMailKey(String key) {
		return key != null && key.trim().regionMatches(true, 0, "mail_", 0, 5);
	}

	/** 以和 get 相同的條件取回命中的資料列（依欄位 collation 比對，命中列的 key 可能與輸入不同寫法）。 */
	public Setting findSetting(String key) {
		return sqlHelper.findOneByQuery(new ConditionAndWrapper().eq("key", key), Setting.class);
	}

	public String get(String key) {
		if ("lang".equals(key) && cachedLang != null) {
			return cachedLang;
		}
		Setting setting = sqlHelper.findOneByQuery(new ConditionAndWrapper().eq("key", key), Setting.class);

		if (setting == null) {
			return null;
		} else {
			if ("lang".equals(key) && cachedLang == null) {
				cachedLang = setting.getValue();
			}
			return setting.getValue();
		}
	}

	/**
	 * 在同一個交易內寫入 set、刪除 remove 的設定（E-501：同步成功的 metadata 一起發布，不會只寫一半）。
	 * 沒有 JdbcTemplate（單元測試）時逐筆以 set／remove 寫入。
	 */
	public void applyChanges(Map<String, String> set, Set<String> remove) {
		if (jdbcTemplate == null) {
			set.forEach(this::set);
			remove.forEach(this::remove);
			return;
		}
		String q = SQLConstants.SUFFIX;
		String table = q + "setting" + q;
		Supplier<String> ids = WafEventWriter.idsOf(sqlHelper);
		jdbcTemplate.inTransaction(c -> {
			String now = String.valueOf(System.currentTimeMillis());
			for (Map.Entry<String, String> e : set.entrySet()) {
				int updated;
				try (PreparedStatement ps = c.prepareStatement(
						"UPDATE " + table + " SET " + q + "value" + q + "=?," + q + "update_time" + q + "=? WHERE " + q + "key" + q + "=?")) {
					ps.setString(1, e.getValue());
					ps.setString(2, now);
					ps.setString(3, e.getKey());
					updated = ps.executeUpdate();
				}
				if (updated == 0) {
					try (PreparedStatement ps = c.prepareStatement("INSERT INTO " + table + " (id," + q + "key" + q + "," + q + "value" + q + ","
							+ q + "create_time" + q + "," + q + "update_time" + q + ") VALUES (?,?,?,?,?)")) {
						ps.setString(1, ids.get());
						ps.setString(2, e.getKey());
						ps.setString(3, e.getValue());
						ps.setString(4, now);
						ps.setString(5, now);
						ps.executeUpdate();
					}
				}
			}
			for (String key : remove) {
				try (PreparedStatement ps = c.prepareStatement("DELETE FROM " + table + " WHERE " + q + "key" + q + "=?")) {
					ps.setString(1, key);
					ps.executeUpdate();
				}
			}
			return null;
		});
	}

	public void remove(String key) {
		sqlHelper.deleteByQuery(new ConditionAndWrapper().eq("key", key), Setting.class);
		if ("lang".equals(key)) {
			cachedLang = null;
		}
	}
}
