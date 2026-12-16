package com.cym.config;

import static org.junit.jupiter.api.Assertions.*;

import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Remote;
import com.cym.service.SettingService;
import com.cym.sqlhelper.bean.Update;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

class RemotePassClearMigrationTest {
	private static final String FLAG = "remotePassCleared20261216";
	private final InitConfig config = new InitConfig();
	private final SettingService settings = new SettingService();
	private int writes;
	private final InMemorySqlHelper db = new InMemorySqlHelper() {
		@Override
		public void updateMulti(ConditionWrapper where, Update update, Class<?> type) {
			assertEquals(Remote.class, type);
			assertTrue(where == null || !where.notEmpty());
			assertEquals(Map.of("pass", ""), update.getSets());
			assertNotEquals("1", settings.get(FLAG));
			writes++;
			for (Remote row : findAll(Remote.class)) {
				row.setPass((String) update.getSets().get("pass"));
			}
		}
	};

	@BeforeEach
	void setUp() {
		ReflectUtil.setFieldValue(settings, "sqlHelper", db);
		config.settingService = settings;
		config.sqlHelper = db;
	}

	private String add(String pass, int n) {
		Remote row = new Remote();
		row.setPass(pass);
		row.setCreditKey("k" + n);
		row.setIp("192.0.2." + n);
		row.setPort(8000 + n);
		row.setParentId("group" + n);
		return db.insertOrUpdate(row);
	}

	@Test
	void clearsEveryPassAndSetsFlag() {
		String[] ids = { add("secret", 1), add("secret", 2) };
		config.clearRemotePasswords();
		for (int n = 1; n <= ids.length; n++) {
			Remote row = db.findById(ids[n - 1], Remote.class);
			assertEquals("", row.getPass());
			assertEquals("k" + n, row.getCreditKey());
			assertEquals("192.0.2." + n, row.getIp());
			assertEquals(8000 + n, row.getPort());
			assertEquals("group" + n, row.getParentId());
		}
		assertEquals("1", settings.get(FLAG));
	}

	@Test
	void flagIsTheOnlyGate() {
		settings.set(FLAG, "1");
		String id = add("x", 1);
		config.clearRemotePasswords();
		assertEquals("x", db.findById(id, Remote.class).getPass());
		assertEquals(0, writes);
	}

	@Test
	void secondRunIsNoOp() {
		String id = add("secret", 1);
		config.clearRemotePasswords();
		config.clearRemotePasswords();
		assertEquals(1, writes);
		assertEquals("", db.findById(id, Remote.class).getPass());
		assertEquals("1", settings.get(FLAG));
	}

	@Test
	void emptyTableAndNullPassStillSetFlag() {
		config.clearRemotePasswords();
		assertEquals("1", settings.get(FLAG));

		settings.set(FLAG, "0");
		String id = add(null, 1);
		config.clearRemotePasswords();
		assertEquals("", db.findById(id, Remote.class).getPass());
		assertEquals("1", settings.get(FLAG));
	}
}
