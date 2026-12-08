package com.cym.sqlhelper.utils;

import static org.junit.jupiter.api.Assertions.*;

import java.sql.SQLException;
import org.junit.jupiter.api.Test;

class WafSitePermissionTest {
	@Test
	void classifiesOnlyPermissionFailuresInCreateContext() {
		assertTrue(WafSiteQuery.isTemporaryPermissionDenied("PostgreSQL", new SQLException("denied", "42501")));
		assertFalse(WafSiteQuery.isTemporaryPermissionDenied("PostgreSQL", new SQLException("bad SQL", "42601")));
		assertTrue(WafSiteQuery.isTemporaryPermissionDenied("MySQL", new SQLException("denied", "42000", 1044)));
		assertFalse(WafSiteQuery.isTemporaryPermissionDenied("MySQL", new SQLException("bad SQL", "42000", 1064)));
		assertFalse(WafSiteQuery.isTemporaryPermissionDenied("SQLite", new SQLException("disk failure", "HY000")));
	}
}
