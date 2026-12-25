package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.UploadedFile;

import com.cym.service.UploadTicketService;
import com.cym.utils.JsonResult;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.ReflectUtil;

/** E-546 R6：/api/upload/upload 也發上傳代號，/api/www/addOver 才能用。 */
class UploadControllerTest {
	private static final String UUID_RE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
	private String uploaded;

	@AfterEach
	void tearDown() {
		if (uploaded != null) {
			// E-562 UT-1：連同這次上傳的 UUID 子目錄一起清掉；父目錄不是 UUID 格式時只刪檔，不能刪到 tmpDir
			File parent = new File(uploaded).getParentFile();
			FileUtil.del(parent.getName().matches(UUID_RE) ? parent : new File(uploaded));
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
		// E-562 UT-1：放在 tmpDir 底下的 UUID 子目錄，結尾保留原檔名
		File parent = new File(uploaded).getParentFile();
		assertTrue(parent.getName().matches(UUID_RE), uploaded);
		assertEquals(FileUtil.getTmpDir().getAbsoluteFile(), parent.getParentFile().getAbsoluteFile());
		assertTrue(uploaded.endsWith("/" + name), uploaded);
	}

	/** E-651：讀取上傳內容失敗時回錯誤，也不發出上傳代號 */
	@Test
	void failedTransferIssuesNoTicket(@TempDir Path tmp) {
		List<String> issued = new ArrayList<>();
		UploadTicketService tickets = new UploadTicketService() {
			@Override
			public File allocate(String originalName) {
				return tmp.resolve(originalName).toFile();
			}

			@Override
			public void issue(String path) {
				issued.add(path);
			}
		};
		UploadController controller = new UploadController();
		ReflectUtil.setFieldValue(controller, "uploadTicketService", tickets);
		InputStream broken = new InputStream() {
			@Override
			public int read() throws IOException {
				throw new IOException("broken upload");
			}
		};

		JsonResult r = controller.upload(new UploadedFile("application/zip", 3, broken, "broken.zip", "zip"));

		assertFalse(r.isSuccess());
		assertEquals("500", r.getStatus());
		assertNull(r.getObj());
		assertEquals(List.of(), issued);
	}
}
