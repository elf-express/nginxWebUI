package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Admin;
import com.cym.testsupport.InMemorySqlHelper;

class AdminServiceDeleteGuardTest {
	private final AdminService service = new AdminService();

	@BeforeEach
	void setUp() {
		service.sqlHelper = new InMemorySqlHelper();
		add("B", 0);
		add("L", 1);
	}

	private void add(String id, int type) {
		Admin admin = new Admin();
		admin.setId(id);
		admin.setType(type);
		service.sqlHelper.insert(admin);
	}

	@Test
	void blocksSelf() {
		add("A", 0);
		assertEquals("adminStr.cannotDelSelf", service.deleteBlockReason(List.of("A"), "A"));
	}

	@Test
	void blocksSelfInBatch() {
		add("A", 0);
		assertEquals("adminStr.cannotDelSelf", service.deleteBlockReason(List.of(" A ", "L"), "A"));
	}

	@Test
	void blocksLastSuper() {
		assertEquals("adminStr.cannotDelLastSuper", service.deleteBlockReason(List.of("B"), "A"));
	}

	@Test
	void blocksAllRemainingSupersInBatch() {
		add("C", 0);
		assertEquals("adminStr.cannotDelLastSuper", service.deleteBlockReason(List.of(" B ", "L", "C"), "A"));
	}

	@Test
	void allowsOtherSuperWhenOneRemains() {
		add("A", 0);
		assertNull(service.deleteBlockReason(List.of("B"), "A"));
	}

	@Test
	void ignoresBlankDuplicateAndMissingIds() {
		assertNull(service.deleteBlockReason(List.of("", " "), "A"));
		assertNull(service.deleteBlockReason(List.of("L", "", "L", "nope"), "A"));
		add("A", 0);
		assertNull(service.deleteBlockReason(List.of("B", "B"), "A"));
	}
}
