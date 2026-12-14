package com.cym.controller.api;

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

/** E-546 R6：/api/upload/upload 也發上傳代號，/api/www/addOver 才能用。 */
class UploadControllerTest {
	private String uploaded;

	@AfterEach
	void tearDown() {
		if (uploaded != null) {
			FileUtil.del(uploaded);
		}
	}

	@Test
	void uploadIssuesTicketForReturnedPath() {
		UploadTicketService tickets = new UploadTicketService();
		UploadController controller = new UploadController();
		ReflectUtil.setFieldValue(controller, "uploadTicketService", tickets);
		String name = "e546-" + UUID.randomUUID() + ".zip";
		byte[] body = "zip".getBytes();
		UploadedFile file = new UploadedFile("application/zip", body.length, new ByteArrayInputStream(body), name, "zip");

		JsonResult r = controller.upload(file);

		assertTrue(r.isSuccess());
		uploaded = (String) r.getObj();
		assertTrue(new File(uploaded).isFile());
		assertTrue(tickets.isValid(uploaded));
	}
}
