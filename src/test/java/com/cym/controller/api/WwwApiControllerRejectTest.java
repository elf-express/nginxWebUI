package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.controller.adminPage.WwwController;
import com.cym.model.Www;
import com.cym.service.SettingService;
import com.cym.service.UploadTicketService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PartialUpdateSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-651：/api/www/addOver 只接受伺服器發出的上傳路徑，其他檔案不得解壓或刪除。 */
class WwwApiControllerRejectTest {
	@TempDir
	Path tmp;

	private InMemorySqlHelper sql;
	private MessageUtils m;
	private WwwApiController controller;

	@BeforeEach
	void setUp() {
		sql = new PartialUpdateSqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		WwwController www = new WwwController();
		ReflectUtil.setFieldValue(www, "sqlHelper", sql);
		ReflectUtil.setFieldValue(www, "m", m);
		ReflectUtil.setFieldValue(www, "uploadTicketService", new UploadTicketService());
		controller = new WwwApiController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "wwwController", www);
	}

	@Test
	void pathNotIssuedByServerIsRejectedAndKept() throws IOException {
		Path file = Files.writeString(tmp.resolve("site.zip"), "zip");
		Path target = tmp.resolve("site");
		Www www = new Www();
		www.setDir(target.toString());

		JsonResult<?> result = controller.addOver(www, file.toString().replace('\\', '/'));

		assertFalse(result.isSuccess());
		assertEquals(m.get("wwwStr.uploadExpired"), result.getMsg());
		assertEquals("zip", Files.readString(file));
		assertFalse(Files.exists(target));
		assertEquals(0L, sql.findAllCount(Www.class));
	}

	@Test
	void cleanUnknownIdReturnsError() {
		assertErrorInfo(controller.clean("no-such-www"));
	}

	@Test
	void getDescrUnknownIdReturnsError() {
		assertErrorInfo(controller.getDescr("no-such-www"));
	}

	@Test
	void delWithoutIdReturnsError() {
		String id = seedWww();

		assertErrorInfo(controller.del(null));

		assertNotNull(sql.findById(id, Www.class));
	}

	@Test
	void delBlankIdReturnsError() {
		String id = seedWww();

		for (String blank : new String[] { "", "   " }) {
			assertErrorInfo(controller.del(blank));
			assertNotNull(sql.findById(id, Www.class));
		}
	}

	@Test
	void delExistingIdStillDeletes() {
		String id = seedWww();

		assertTrue(controller.del(id).isSuccess());

		assertEquals(0L, sql.findAllCount(Www.class));
	}

	private void assertErrorInfo(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("commonStr.errorInfo"), result.getMsg());
	}

	private String seedWww() {
		Www www = new Www();
		www.setDir(tmp.resolve("site").toString());
		www.setDescr("old-descr");
		sql.insertOrUpdate(www);
		return www.getId();
	}

	@Test
	void editDescrUnknownIdReturnsErrorAndDoesNotInsert() {
		JsonResult<?> result = controller.editDescr("no-such-www", "ghost-description");

		assertFalse(result.isSuccess());
		assertEquals(m.get("commonStr.errorInfo"), result.getMsg());
		assertEquals(0L, sql.findAllCount(Www.class));
	}

	@Test
	void editDescrExistingIdStillUpdatesDescr() {
		String id = seedWww();

		JsonResult<?> result = controller.editDescr(id, "new-descr");

		assertTrue(result.isSuccess());
		Www saved = sql.findById(id, Www.class);
		assertEquals("new-descr", saved.getDescr());
		assertEquals(tmp.resolve("site").toString(), saved.getDir());
		assertEquals(1L, sql.findAllCount(Www.class));
	}
}
