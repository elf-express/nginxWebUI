package com.cym.config;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import cn.hutool.core.util.ReflectUtil;

class SsoReconfirmMigrationTest {
	private static class RecordingSettings extends SettingService {
		final List<String> writes = new ArrayList<>();

		RecordingSettings() {
			ReflectUtil.setFieldValue(this, "sqlHelper", new InMemorySqlHelper());
		}

		@Override
		public void set(String key, String value) {
			writes.add(key + "=" + value);
			super.set(key, value);
		}
	}

	private final RecordingSettings settings = new RecordingSettings();

	@Test
	void freshInstallOnlyWritesGate() {
		assertFalse(SsoReconfirmMigration.run(settings));
		assertEquals(List.of("ssoReconfirm20261215=1"), settings.writes);
		assertNull(settings.get("sso_needsResave"));
	}

	@Test
	void configuredInstanceMarked() {
		settings.set("sso_tokenUrl", "http://idp/token");
		var before = SsoReconfirmMigration.KEYS.stream().map(settings::get).toList();
		assertTrue(SsoReconfirmMigration.run(settings));
		assertEquals("1", settings.get("sso_needsResave"));
		assertEquals("1", settings.get("ssoReconfirm20261215"));
		assertEquals(before, SsoReconfirmMigration.KEYS.stream().map(settings::get).toList());
	}

	@Test
	void secretOnlyAlsoMarked() {
		settings.set("sso_clientSecret", "secret");
		assertTrue(SsoReconfirmMigration.run(settings));
		assertEquals("1", settings.get("sso_needsResave"));
	}

	@Test
	void gateSetWritesNothing() {
		settings.set("ssoReconfirm20261215", "1");
		settings.set("sso_tokenUrl", "http://idp/token");
		settings.writes.clear();
		assertFalse(SsoReconfirmMigration.run(settings));
		assertTrue(settings.writes.isEmpty());
	}

	@Test
	void rerunIsIdempotent() {
		settings.set("sso_clientID", "client");
		assertTrue(SsoReconfirmMigration.run(settings));
		settings.writes.clear();
		assertFalse(SsoReconfirmMigration.run(settings));
		assertTrue(settings.writes.isEmpty());
		assertEquals("1", settings.get("sso_needsResave"));
	}
}
