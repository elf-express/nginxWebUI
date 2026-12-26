package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Admin;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.EncodePassUtils;

import cn.hutool.core.util.ReflectUtil;

/** 以登入輸入的原值查帳號 id，條件與 login 相同。 */
class AdminServiceLoginIdTest {
	private InMemorySqlHelper sql;
	private AdminService service;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		service = new AdminService();
		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
	}

	private Admin addAdmin(String name) {
		Admin admin = new Admin();
		admin.setName(name);
		admin.setPass(EncodePassUtils.encode("Admin123"));
		sql.insert(admin);
		return admin;
	}

	@Test
	void findsByExactName() {
		Admin alice = addAdmin("alice");
		Admin bob = addAdmin("bob");

		assertEquals(alice.getId(), service.findIdByName("alice"));
		assertEquals(bob.getId(), service.findIdByName("bob"));
	}

	@Test
	void paddedNameIsNotFound() {
		addAdmin("bob");

		assertNull(service.findIdByName(" bob"));
		assertNull(service.login(" bob", "Admin123"));
		assertNotNull(service.login("bob", "Admin123"));
	}

	@Test
	void unknownAndBlankReturnNull() {
		addAdmin("bob");

		assertNull(service.findIdByName("nobody"));
		assertNull(service.findIdByName(""));
		assertNull(service.findIdByName(null));
	}
}
