package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.util.UUID;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.UploadedFile;

import com.cym.service.UploadTicketService;
import com.cym.utils.JsonResult;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.ReflectUtil;

/** E-562 UT-1：main/upload 每次上傳放進新的 UUID 子目錄，代號不可預測、同名不互相覆蓋。 */
class MainControllerUploadTest {
	private static final String UUID_RE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
	private String first;
	private String second;

	@AfterEach
	void tearDown() {
		for (String p : new String[] { first, second }) {
			if (p != null) {
				// 父目錄不是 UUID 格式時只刪檔，不能刪到 tmpDir
				File parent = new File(p).getParentFile();
				FileUtil.del(parent.getName().matches(UUID_RE) ? parent : new File(p));
			}
		}
	}

	private static UploadedFile file(String name) {
		byte[] body = "zip".getBytes();
		return new UploadedFile("application/zip", body.length, new ByteArrayInputStream(body), name, "zip");
	}

	@Test
	void sameNameUploadsGetDistinctTicketsInUuidDirs() {
		UploadTicketService tickets = new UploadTicketService();
		MainController controller = new MainController();
		ReflectUtil.setFieldValue(controller, "uploadTicketService", tickets);
		String name = "e562-" + UUID.randomUUID() + ".zip";

		JsonResult a = controller.upload(null, file(name));
		JsonResult b = controller.upload(null, file(name));

		assertTrue(a.isSuccess());
		assertTrue(b.isSuccess());
		first = (String) a.getObj();
		second = (String) b.getObj();
		assertNotEquals(first, second);
		for (String p : new String[] { first, second }) {
			File f = new File(p);
			assertTrue(f.isFile(), p);
			assertTrue(tickets.isValid(p), p);
			assertTrue(p.endsWith("/" + name), p);
			assertFalse(p.contains("\\"), p);
			assertTrue(f.getParentFile().getName().matches(UUID_RE), p);
			assertEquals(FileUtil.getTmpDir().getAbsoluteFile(), f.getParentFile().getParentFile().getAbsoluteFile());
		}
	}

	@Test
	void pathInOriginalNameIsStripped() {
		MainController controller = new MainController();
		ReflectUtil.setFieldValue(controller, "uploadTicketService", new UploadTicketService());

		JsonResult r = controller.upload(null, file("../../e562-" + UUID.randomUUID() + ".zip"));

		assertTrue(r.isSuccess());
		first = (String) r.getObj();
		File f = new File(first);
		assertTrue(f.isFile());
		assertTrue(f.getParentFile().getName().matches(UUID_RE), first);
		assertEquals(FileUtil.getTmpDir().getAbsoluteFile(), f.getParentFile().getParentFile().getAbsoluteFile());
	}
}
