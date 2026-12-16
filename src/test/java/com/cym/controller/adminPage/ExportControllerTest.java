package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

import com.cym.model.Admin;

class ExportControllerTest {
	@Test
	void parseImportRejectsEmpty() {
		assertThrows(IllegalArgumentException.class, () -> ExportController.parseImport(""));
		assertThrows(IllegalArgumentException.class, () -> ExportController.parseImport("   "));
	}

	@Test
	void parseImportRejectsNonJson() {
		for (String value : new String[] { "\u0089PNG", "null", "[]", "{\"basicList\":[] garbage}", "{}{}" }) {
			assertThrows(IllegalArgumentException.class, () -> ExportController.parseImport(value), value);
		}
	}

	@Test
	void parseImportStripsBom() {
		assertTrue(ExportController.parseImport("\uFEFF{\"basicList\":[]}").getBasicList().isEmpty());
	}

	@Test
	void superAdminNeedsTypeZero() {
		assertFalse(ExportController.isSuperAdmin(null));
		Admin limited = new Admin();
		limited.setType(1);
		assertFalse(ExportController.isSuperAdmin(limited));
		assertFalse(ExportController.isSuperAdmin(new Admin()));
		Admin root = new Admin();
		root.setType(0);
		assertTrue(ExportController.isSuperAdmin(root));
	}
}
