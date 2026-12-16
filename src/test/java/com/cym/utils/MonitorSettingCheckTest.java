package com.cym.utils;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class MonitorSettingCheckTest {
	@Test
	void acceptsCommaAndSemicolonLists() {
		assertNull(MonitorSettingCheck.errorKey("a@b.c, d@e.f", "true"));
		assertNull(MonitorSettingCheck.errorKey("a@b.c;d@e.f", "true"));
	}

	@Test
	void rejectsPlainWord() {
		assertEquals("remoteStr.emailTips", MonitorSettingCheck.errorKey("abc", "true"));
		assertEquals("remoteStr.emailTips", MonitorSettingCheck.errorKey("a b@c", "false"));
	}

	@Test
	void rejectsEmptySegment() {
		for (String mail : new String[] { "a@b.c,,d@e.f", "a@b.c;", ",a@b.c", "a@b.c; ;d@e.f" }) {
			assertEquals("remoteStr.emailTips", MonitorSettingCheck.errorKey(mail, "true"), mail);
		}
	}

	@Test
	void emptyMailOnlyWhenOff() {
		for (String mail : new String[] { "", "   ", null }) {
			assertEquals("remoteStr.emailTips", MonitorSettingCheck.errorKey(mail, "true"));
			assertNull(MonitorSettingCheck.errorKey(mail, "false"));
		}
	}

	@Test
	void rejectsUnknownSwitch() {
		for (String monitor : new String[] { "yes", "on", "TRUE", " true ", "" }) {
			assertEquals("remoteStr.notFill", MonitorSettingCheck.errorKey("abc", monitor));
		}
	}

	@Test
	void nullMonitorIsNotFill() {
		assertEquals("remoteStr.notFill", MonitorSettingCheck.errorKey("a@b.c", null));
	}

	@Test
	void fullWidthCommaRejected() {
		assertEquals("remoteStr.emailTips", MonitorSettingCheck.errorKey("a@b.c，d@e.f", "true"));
	}

	@Test
	void normalizeTrimsAndNullIsEmpty() {
		assertEquals("", MonitorSettingCheck.normalize(null));
		assertEquals("a@b.c, d@e.f", MonitorSettingCheck.normalize(" a@b.c, d@e.f "));
	}
}
