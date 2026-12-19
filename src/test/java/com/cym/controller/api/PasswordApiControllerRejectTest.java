package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.controller.adminPage.PasswordController;
import com.cym.model.Password;
import com.cym.service.PasswordService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-651：PasswordApiController 擋下不合法與重複的名稱，不得寫入資料或密碼檔。 */
class PasswordApiControllerRejectTest {
	@TempDir
	Path tmp;

	private InMemorySqlHelper sql;
	private MessageUtils m;
	private PasswordApiController controller;

	@BeforeEach
	void setUp() {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = tmp.toString().replace('\\', '/') + "/";
		PasswordService passwords = new PasswordService();
		ReflectUtil.setFieldValue(passwords, "sqlHelper", sql);
		PasswordController pages = new PasswordController();
		ReflectUtil.setFieldValue(pages, "sqlHelper", sql);
		ReflectUtil.setFieldValue(pages, "m", m);
		ReflectUtil.setFieldValue(pages, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(pages, "passwordService", passwords);
		controller = new PasswordApiController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "passwordController", pages);
	}

	@Test
	void invalidNameIsRejected() throws IOException {
		for (String name : new String[] { null, "", "../x", "a/b", "a\\b" }) {
			assertRejected("confStr.error2", controller.insertOrUpdate(password(name, "secret")));
			assertEquals(0L, sql.findAllCount(Password.class), name);
			assertNoFileWritten();
		}
	}

	@Test
	void newPasswordWithExistingNameIsRejected() throws IOException {
		String id = sql.insertOrUpdate(password("users", "old"));

		assertRejected("adminStr.nameRepetition", controller.insertOrUpdate(password("users", "new")));

		assertEquals(1L, sql.findAllCount(Password.class));
		assertEquals("old", sql.findById(id, Password.class).getPass());
		assertNoFileWritten();
	}

	@Test
	void delUnknownIdReturnsError() {
		assertRejected("commonStr.errorInfo", controller.del("no-such-password"));

		assertEquals(0L, sql.findAllCount(Password.class));
	}

	private void assertRejected(String key, JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get(key), result.getMsg());
	}

	private void assertNoFileWritten() throws IOException {
		try (Stream<Path> files = Files.walk(tmp)) {
			assertEquals(0L, files.filter(Files::isRegularFile).count());
		}
	}

	private Password password(String name, String pass) {
		Password password = new Password();
		password.setName(name);
		password.setPass(pass);
		return password;
	}
}
