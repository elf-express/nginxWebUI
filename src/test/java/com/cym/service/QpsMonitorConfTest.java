package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.HashMap;
import java.util.Map;

import org.junit.jupiter.api.Test;

/** 首頁 QPS 監控端點（E-485）的設定值、狀態對應與 nginx 區塊 */
class QpsMonitorConfTest {
	static final String TOKEN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123456";

	private final Map<String, String> store = new HashMap<>();
	private final SettingService settings = new SettingService() {
		@Override
		public void set(String key, String value) {
			store.put(key, value);
		}

		@Override
		public String get(String key) {
			return store.get(key);
		}

		@Override
		public void remove(String key) {
			store.remove(key);
		}
	};

	@Test
	void migrateInitializesTokenPortAndPendingOnce() {
		QpsMonitorConf.migrate(settings);

		assertEquals(QpsMonitorConf.PENDING, store.get(QpsMonitorConf.STATE_KEY));
		assertEquals("18081", store.get(QpsMonitorConf.PORT_KEY));
		String token = store.get(QpsMonitorConf.TOKEN_KEY);
		assertNotNull(QpsMonitorConf.endpoint("18081", token), token);

		store.put(QpsMonitorConf.TOKEN_KEY, TOKEN);
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		QpsMonitorConf.migrate(settings);

		assertEquals(TOKEN, store.get(QpsMonitorConf.TOKEN_KEY));
		assertEquals(QpsMonitorConf.APPLIED, store.get(QpsMonitorConf.STATE_KEY));
	}

	@Test
	void migrateKeepsValidTokenAndCustomPort() {
		store.put(QpsMonitorConf.TOKEN_KEY, TOKEN);
		store.put(QpsMonitorConf.PORT_KEY, "19000");

		QpsMonitorConf.migrate(settings);

		assertEquals(TOKEN, store.get(QpsMonitorConf.TOKEN_KEY));
		assertEquals("19000", store.get(QpsMonitorConf.PORT_KEY));
		assertEquals(QpsMonitorConf.PENDING, store.get(QpsMonitorConf.STATE_KEY));
	}

	@Test
	void migrateReplacesInvalidToken() {
		store.put(QpsMonitorConf.TOKEN_KEY, "short");

		QpsMonitorConf.migrate(settings);

		assertNotEquals("short", store.get(QpsMonitorConf.TOKEN_KEY));
		assertNotNull(QpsMonitorConf.endpoint("18081", store.get(QpsMonitorConf.TOKEN_KEY)));
	}

	@Test
	void migrateReplacesInvalidPort() {
		for (String bad : new String[] { "80", "1023", "65536", "abc", " " }) {
			store.clear();
			store.put(QpsMonitorConf.PORT_KEY, bad);

			QpsMonitorConf.migrate(settings);

			assertEquals("18081", store.get(QpsMonitorConf.PORT_KEY), "port " + bad);
		}
	}

	@Test
	void migrateLeavesPendingStateUntouched() {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.PENDING);
		store.put(QpsMonitorConf.TOKEN_KEY, TOKEN);
		store.put(QpsMonitorConf.PORT_KEY, "19000");

		QpsMonitorConf.migrate(settings);

		assertEquals(QpsMonitorConf.PENDING, store.get(QpsMonitorConf.STATE_KEY));
		assertEquals(TOKEN, store.get(QpsMonitorConf.TOKEN_KEY));
		assertEquals("19000", store.get(QpsMonitorConf.PORT_KEY));
	}

	@Test
	void endpointBoundaries() {
		assertEquals(1024, QpsMonitorConf.endpoint("1024", TOKEN).port());
		assertEquals(65535, QpsMonitorConf.endpoint("65535", TOKEN).port());
		assertNull(QpsMonitorConf.endpoint("1023", TOKEN));
		assertNull(QpsMonitorConf.endpoint("65536", TOKEN));

		assertNotNull(QpsMonitorConf.endpoint("18081", "a".repeat(32)));
		assertNotNull(QpsMonitorConf.endpoint("18081", "a".repeat(128)));
		assertNull(QpsMonitorConf.endpoint("18081", "a".repeat(31)));
		assertNull(QpsMonitorConf.endpoint("18081", "a".repeat(129)));
		assertNull(QpsMonitorConf.endpoint("18081", TOKEN + "\n"));
	}

	@Test
	void interruptedApplyGoesBackToPending() {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLYING);
		QpsMonitorConf.migrate(settings);
		assertEquals(QpsMonitorConf.PENDING, store.get(QpsMonitorConf.STATE_KEY));

		store.put(QpsMonitorConf.STATE_KEY, "failed:verifyFailed");
		QpsMonitorConf.migrate(settings);
		assertEquals("failed:verifyFailed", store.get(QpsMonitorConf.STATE_KEY));

		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.DISABLED);
		QpsMonitorConf.migrate(settings);
		assertEquals(QpsMonitorConf.DISABLED, store.get(QpsMonitorConf.STATE_KEY));
	}

	@Test
	void endpointValidation() {
		assertEquals(new QpsMonitorConf.Endpoint(18081, TOKEN), QpsMonitorConf.endpoint(" 18081 ", TOKEN));
		assertNull(QpsMonitorConf.endpoint("80", TOKEN));
		assertNull(QpsMonitorConf.endpoint("65536", TOKEN));
		assertNull(QpsMonitorConf.endpoint("abc", TOKEN));
		assertNull(QpsMonitorConf.endpoint(null, TOKEN));
		assertNull(QpsMonitorConf.endpoint("18081", null));
		assertNull(QpsMonitorConf.endpoint("18081", "too-short"));
		assertNull(QpsMonitorConf.endpoint("18081", TOKEN + " x"));
		assertNull(QpsMonitorConf.endpoint("18081", TOKEN + ";"));
	}

	@Test
	void readCombinesStateAndEndpoint() {
		store.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		store.put(QpsMonitorConf.PORT_KEY, "18081");
		store.put(QpsMonitorConf.TOKEN_KEY, TOKEN);

		QpsMonitorConf.Settings read = QpsMonitorConf.read(settings);

		assertEquals(QpsMonitorConf.APPLIED, read.state());
		assertEquals(new QpsMonitorConf.Endpoint(18081, TOKEN), read.endpoint());
	}

	@Test
	void emitsBlockOnlyWhileApplyingOrApplied() {
		assertTrue(QpsMonitorConf.emitsBlock(QpsMonitorConf.APPLYING));
		assertTrue(QpsMonitorConf.emitsBlock(QpsMonitorConf.APPLIED));
		assertFalse(QpsMonitorConf.emitsBlock(QpsMonitorConf.PENDING));
		assertFalse(QpsMonitorConf.emitsBlock(QpsMonitorConf.DISABLED));
		assertFalse(QpsMonitorConf.emitsBlock("failed:testFailed"));
		assertFalse(QpsMonitorConf.emitsBlock(null));
	}

	@Test
	void unavailableReasonFollowsState() {
		assertNull(QpsMonitorConf.unavailableReason(QpsMonitorConf.APPLIED, null));
		assertEquals(QpsMonitorConf.REASON_DISABLED, QpsMonitorConf.unavailableReason(QpsMonitorConf.DISABLED, null));
		assertEquals(QpsMonitorConf.APPLY_FAILED, QpsMonitorConf.unavailableReason(QpsMonitorConf.failed("reloadFailed"), null));
		assertEquals(QpsMonitorConf.PENDING_CHANGES, QpsMonitorConf.unavailableReason(QpsMonitorConf.PENDING, null));
		assertEquals(QpsMonitorConf.MODULE_MISSING,
				QpsMonitorConf.unavailableReason(QpsMonitorConf.PENDING, QpsMonitorConf.MODULE_MISSING));
		assertEquals(QpsMonitorConf.PENDING_CHANGES, QpsMonitorConf.unavailableReason(QpsMonitorConf.APPLYING, null));
		assertEquals(QpsMonitorConf.PENDING_CHANGES, QpsMonitorConf.unavailableReason(null, null));
	}

	@Test
	void renderPlainBlock() {
		String expected = "server {\n"
				+ "        listen 127.0.0.1:18081;\n"
				+ "        access_log off;\n"
				+ "        location = /__nginxwebui_status {\n"
				+ "            stub_status;\n"
				+ "            add_header X-NWU-Status-Token " + TOKEN + " always;\n"
				+ "        }\n"
				+ "        location / {\n"
				+ "            return 404;\n"
				+ "        }\n"
				+ "}";

		assertEquals(expected, QpsMonitorConf.render(18081, TOKEN, false));
	}

	@Test
	void renderWithCrowdSecSkipsBouncer() {
		String block = QpsMonitorConf.render(18081, TOKEN, true);

		assertTrue(block.contains("            stub_status;\n"
				+ "            add_header X-NWU-Status-Token " + TOKEN + " always;\n"
				+ "            access_by_lua_block {\n"
				+ "                return\n"
				+ "            }\n"
				+ "        }\n"), block);
		assertTrue(block.endsWith("\n}"), block);
	}

	@Test
	void renderRejectsInvalidValues() {
		assertThrows(IllegalArgumentException.class, () -> QpsMonitorConf.render(80, TOKEN, false));
		assertThrows(IllegalArgumentException.class, () -> QpsMonitorConf.render(18081, "bad token", false));
	}
}
