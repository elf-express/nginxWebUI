package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-629：匯入端點把四個數字組成一句話；數字不帶千分位。 */
class ServerControllerImportTest {
	/** SettingService.get 會把語言快取在靜態的 ViewConfig.lang，這裡自己存，不影響別的測試 */
	private String lang;
	private ServerController controller;
	private MessageUtils m;
	private ServerService.ImportResult result;
	private boolean fail;
	private int calls;

	@BeforeEach
	void setUp() {
		InMemorySqlHelper sql = new InMemorySqlHelper();
		SettingService settings = new SettingService() {
			@Override public String get(String key) {
				return "lang".equals(key) ? lang : null;
			}
		};
		lang = null;
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		calls = 0;
		fail = false;
		controller = new ServerController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ServerService servers = new ServerService() {
			@Override public ImportResult importServer(String nginxPath) throws Exception {
				calls++;
				if (fail) {
					throw new Exception("boom");
				}
				return result;
			}
		};
		ReflectUtil.setFieldValue(servers, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "serverService", servers);
	}

	private String existingFile(Path dir) throws Exception {
		return Files.writeString(dir.resolve("a.conf"), "server { }").toString();
	}

	@Test
	void resultTextCarriesFiveNumbers(@TempDir Path dir) throws Exception {
		lang = "zh_TW";
		result = new ServerService.ImportResult(2, 0, 1, 0);
		JsonResult r = controller.importServer(existingFile(dir));
		assertTrue(r.isSuccess());
		assertEquals("匯入 2 個，略過 1 個（重複 0、欄位不合格 1），未匯入的 listen 0 個", r.getObj());

		result = new ServerService.ImportResult(0, 2, 1, 0);
		r = controller.importServer(existingFile(dir));
		assertTrue(r.isSuccess());
		assertEquals("匯入 0 個，略過 3 個（重複 2、欄位不合格 1），未匯入的 listen 0 個", r.getObj());
	}

	@Test
	void resultNumbersHaveNoGroupingSeparator(@TempDir Path dir) throws Exception {
		lang = "en_US";
		result = new ServerService.ImportResult(1234, 1000, 2000, 5678);
		JsonResult r = controller.importServer(existingFile(dir));
		assertEquals("Imported 1234, skipped 3000 (1000 duplicate, 2000 invalid); 5678 listen directive(s) not imported", r.getObj());
	}

	@Test
	void missingFileReturnsFileNotExist(@TempDir Path dir) {
		for (String path : new String[] { "", dir.resolve("nope.conf").toString() }) {
			JsonResult r = controller.importServer(path);
			assertFalse(r.isSuccess());
			assertEquals(m.get("serverStr.fileNotExist"), r.getMsg());
		}
		assertEquals(0, calls);
	}

	@Test
	void parseFailureReturnsImportFail(@TempDir Path dir) throws Exception {
		fail = true;
		JsonResult r = controller.importServer(existingFile(dir));
		assertFalse(r.isSuccess());
		assertEquals(m.get("serverStr.importFail"), r.getMsg());
		assertEquals(1, calls);
	}
}
