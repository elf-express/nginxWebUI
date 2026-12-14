package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.model.Www;
import com.cym.service.SettingService;
import com.cym.service.UploadTicketService;
import com.cym.service.WwwService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-546 D-S5：www/addOver 只解壓伺服器發出的上傳代號，成功才消耗。 */
class WwwControllerAddOverTest {
	@TempDir
	Path tmp;

	private InMemorySqlHelper sql;
	private WwwController controller;
	private UploadTicketService tickets;
	private MessageUtils m;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		WwwService www = new WwwService();
		ReflectUtil.setFieldValue(www, "sqlHelper", sql);
		tickets = new UploadTicketService();
		controller = new WwwController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "wwwService", www);
		ReflectUtil.setFieldValue(controller, "uploadTicketService", tickets);
	}

	private String zip(String name, String entry) throws IOException {
		Path p = tmp.resolve(name);
		try (OutputStream out = Files.newOutputStream(p); ZipOutputStream zos = new ZipOutputStream(out)) {
			zos.putNextEntry(new ZipEntry(entry));
			zos.write("hello".getBytes(StandardCharsets.UTF_8));
			zos.closeEntry();
		}
		return p.toString().replace("\\", "/");
	}

	private Www www(String dir) {
		Www w = new Www();
		w.setDir(dir);
		return w;
	}

	private String dir(String name) {
		return tmp.resolve(name).toString().replace("\\", "/");
	}

	@Test
	void rejectsPathNotIssuedByServer() throws IOException {
		String other = zip("other.zip", "index.html");
		String target = dir("site");

		JsonResult r = controller.addOver(www(target), other);

		assertFalse(r.isSuccess());
		assertEquals(m.get("wwwStr.uploadExpired"), r.getMsg());
		assertFalse(new File(target, "index.html").exists());
		assertTrue(new File(other).isFile());
		assertTrue(sql.findAll(Www.class).isEmpty());
	}

	@Test
	void acceptsIssuedPathOnceAndConsumes() throws IOException {
		String p = zip("a.zip", "index.html");
		String target = dir("site");
		tickets.issue(p);

		JsonResult r = controller.addOver(www(target), p);

		assertTrue(r.isSuccess(), r.getMsg());
		assertTrue(new File(target, "index.html").isFile());
		assertFalse(tickets.isValid(p));
		assertEquals(1, sql.findAll(Www.class).size());

		JsonResult again = controller.addOver(www(dir("site2")), p);
		assertFalse(again.isSuccess());
		assertEquals(m.get("wwwStr.uploadExpired"), again.getMsg());
	}

	@Test
	void keepsTicketWhenSameDir() throws IOException {
		String target = dir("site");
		sql.insertOrUpdate(www(target));
		String p = zip("a.zip", "index.html");
		tickets.issue(p);

		JsonResult r = controller.addOver(www(target), p);

		assertFalse(r.isSuccess());
		assertEquals(m.get("wwwStr.sameDir"), r.getMsg());
		assertTrue(tickets.isValid(p));

		JsonResult retry = controller.addOver(www(dir("site2")), p);
		assertTrue(retry.isSuccess(), retry.getMsg());
	}

	@Test
	void keepsTicketWhenZipNotSafe() throws IOException {
		String p = zip("evil.zip", "../evil");
		String target = dir("site");
		tickets.issue(p);

		JsonResult r = controller.addOver(www(target), p);

		assertFalse(r.isSuccess());
		assertEquals(m.get("wwwStr.zipNotSafe"), r.getMsg());
		assertTrue(tickets.isValid(p));
		assertFalse(tmp.resolve("evil").toFile().exists());
	}
}
