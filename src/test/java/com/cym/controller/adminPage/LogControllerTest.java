package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.InputStream;
import java.io.UncheckedIOException;
import java.io.IOException;
import java.lang.reflect.Field;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.Set;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.noear.snack4.ONode;
import org.noear.solon.annotation.Get;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.annotation.Post;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.ext.LogEntry;
import com.cym.ext.LogTailData;
import com.cym.model.Log;
import com.cym.service.LogDiscoveryService;
import com.cym.service.LogService;
import com.cym.service.SettingService;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.sqlhelper.utils.TableUtils;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.SqliteSqlHelper;
import com.cym.utils.BLogFileTailer;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** Endpoint behavior uses stored records and real files; only DB lookup and read failures are controlled.
 * Neither id nor guid has a specified maximum length or token format.
 */
class LogControllerTest {

	@Test
	void explicitVueOverridesLegacyPagingForm() {
		ContextHolder.currentSet(new FakeContext("/adminPage/log").method("POST")
				.param("curr", "1").param("limit", "10").param("_csrf", "token").param("legacy", "0"));
		ModelAndView view = new LogController().index(new ModelAndView(), new Page<>(), "0");
		assertEquals("/adminPage/log/spa.html", view.view());
	}

	@Test
	void pageDataUsesSessionLimitAndService() {
		ContextHolder.currentSet(new FakeContext("/adminPage/log/pageData").session("limit", "20"));
		LogController controller = new LogController();
		controller.logService = new LogService() {
			@Override
			public Page search(Page page) {
				assertEquals(20, page.getLimit());
				page.setCount(2L);
				page.setRecords(List.of(new Log(), new Log()));
				return page;
			}
		};
		JsonResult result = controller.pageData(new Page<>());
		assertTrue(result.isSuccess());
		Page<?> page = (Page<?>) result.getObj();
		assertEquals(2L, page.getCount());
		assertEquals(2, page.getRecords().size());
	}

	@Test
	void listReturnsAutoAccessThenAutoErrorThenManual() {
		LogController controller = listController(
				List.of(auto("auto-1", "/a/access.log", "access"), auto("auto-2", "/a/error.log", "error")),
				List.of(manual("7", "/data/logs/custom.log")));

		assertEquals(List.of("auto-1 auto access /a/access.log", "auto-2 auto error /a/error.log", "7 manual access /data/logs/custom.log"),
				listed(controller));
	}

	@Test
	void listEntryHasExactlyFourKeys() {
		LogController controller = listController(List.of(auto("auto-1", "/a/access.log", "access")),
				List.of(manual("7", "/m/custom.log"), manual("6", null)));

		var obj = JSONUtil.parseObj(ONode.serialize(controller.list())).getJSONObject("obj");

		assertEquals(Set.of("logs"), obj.keySet());
		var logs = obj.getJSONArray("logs");
		assertEquals(3, logs.size());
		for (int i = 0; i < logs.size(); i++) {
			assertEquals(Set.of("id", "path", "source", "role"), logs.getJSONObject(i).keySet());
		}
	}

	@Test
	void manualPathEqualToAutoIsListedOnceAsAuto() throws Exception {
		LogController controller = listController(List.of(auto("auto-1", "/a/access.log", "access")),
				List.of(manual("9", "/a/access.log"), manual("8", "/a/./access.log"), manual("7", "/a/other.log")));
		Field db = BaseController.class.getDeclaredField("sqlHelper");
		db.setAccessible(true);
		// 其他刪除方法最後都會走到 deleteByQuery
		db.set(controller, new SqlHelper() {
			@Override public void deleteByQuery(ConditionWrapper condition, Class<?> type) {
				fail("Listing must not delete the stored log");
			}
		});

		assertEquals(List.of("auto-1 auto access /a/access.log", "7 manual access /a/other.log"), listed(controller));
	}

	@Test
	void manualPathsEqualToEachOtherKeepTheFirstWithItsStoredPath() {
		LogController controller = listController(List.of(), List.of(manual("9", "/m/./x.log"), manual("8", "/m/x.log")));

		assertEquals(List.of("9 manual access /m/./x.log"), listed(controller));
	}

	@Test
	void blankOrInvalidManualPathsAreAllListed() {
		LogController controller = listController(List.of(), List.of(manual("9", null), manual("8", null), manual("7", ""), manual("6", ""),
				manual("5", "  "), manual("4", "  "), manual("3", "/m/\0error.log"), manual("2", "/m/\0error.log"), manual("1", "/m/ok.log")));

		assertEquals(List.of("9 manual access ", "8 manual access ", "7 manual access ", "6 manual access ", "5 manual access   ",
				"4 manual access   ", "3 manual error /m/\0error.log", "2 manual error /m/\0error.log", "1 manual access /m/ok.log"), listed(controller));
	}

	@Test
	void manualRoleComesFromFileName() {
		LogController controller = listController(List.of(), List.of(manual("4", "/x/my-error.log"), manual("3", "/x/ERROR_app.log"),
				manual("2", "/var/error/site.log"), manual("1", "/x/access.log")));

		assertEquals(List.of("4 manual error /x/my-error.log", "3 manual error /x/ERROR_app.log", "2 manual access /var/error/site.log",
				"1 manual access /x/access.log"), listed(controller));
	}

	@Test
	void listSucceedsWithNoAutoLogWhenNginxPathIsInvalid() throws Exception {
		String conf = "access_log /a/access.log;\n";
		Path valid = Files.writeString(directory.resolve("nginx.conf"), conf);
		Path invalid = Files.writeString(directory.resolve("a;b.conf"), conf);
		String[] nginxPath = { valid.toString() };
		LogController controller = listController(List.of(), List.of(manual("7", "/m/custom.log")));
		controller.logDiscoveryService = new LogDiscoveryService();
		ReflectUtil.setFieldValue(controller.logDiscoveryService, "settingService", new SettingService() {
			@Override public String get(String key) { return "nginxPath".equals(key) ? nginxPath[0] : null; }
		});
		// 同樣內容、合法路徑時找得到，證明下面的 0 筆是因為路徑不合法
		assertEquals(2, listed(controller).size());

		nginxPath[0] = invalid.toString();

		assertEquals(List.of("7 manual access /m/custom.log"), listed(controller));
	}

	@Test
	void listIsNotLimitedToOneHttpMethod() throws Exception {
		var list = LogController.class.getMethod("list");
		assertEquals("list", list.getAnnotation(Mapping.class).value());
		assertNull(list.getAnnotation(Get.class));
		assertNull(list.getAnnotation(Post.class));
	}

	@Test
	void listAllReturnsEveryStoredLogInPagedSearchOrder() throws Exception {
		try (SqliteSqlHelper db = new SqliteSqlHelper()) {
			((TableUtils) ReflectUtil.getFieldValue(db, "tableUtils")).initTable(Log.class);
			LogService service = new LogService();
			ReflectUtil.setFieldValue(service, "sqlHelper", db);
			for (String path : List.of("/m/b.log", "/m/c.log", "/m/a.log")) {
				db.insert(manual(null, path));
			}
			List<String> paged = new ArrayList<>();
			for (int curr = 1; curr <= 2; curr++) {
				Page<?> page = new Page<>();
				page.setCurr(curr);
				page.setLimit(2);
				service.search(page);
				page.getRecords().forEach(log -> paged.add(((Log) log).getPath()));
			}

			assertEquals(List.of("/m/a.log", "/m/c.log", "/m/b.log"), paged);
			assertEquals(paged, service.listAll().stream().map(Log::getPath).toList());
		}
	}

	private static LogEntry auto(String id, String path, String role) {
		return new LogEntry(id, path, "auto", role);
	}

	private static Log manual(String id, String path) {
		Log log = new Log();
		log.setId(id);
		log.setPath(path);
		return log;
	}

	private static LogController listController(List<LogEntry> auto, List<Log> manual) {
		LogController controller = new LogController();
		discovers(controller, auto);
		controller.logService = new LogService() {
			@Override public List<Log> listAll() { return manual; }
		};
		return controller;
	}

	/** 每筆寫成「id source role path」，一次比對內容、筆數與順序 */
	private static List<String> listed(LogController controller) {
		JsonResult<?> result = controller.list();
		assertTrue(result.isSuccess());
		List<?> logs = (List<?>) ((Map<?, ?>) result.getObj()).get("logs");
		return logs.stream().map(LogEntry.class::cast)
				.map(e -> e.getId() + " " + e.getSource() + " " + e.getRole() + " " + e.getPath()).toList();
	}

	@TempDir Path directory;
	private final List<BLogFileTailer> readers = new ArrayList<>();

	@AfterEach
	void closeReaders() throws Exception {
		ContextHolder.currentRemove();
		Field field = BLogFileTailer.class.getDeclaredField("sessions");
		field.setAccessible(true);
		for (BLogFileTailer reader : readers) {
			Map<?, ?> sessions = (Map<?, ?>) field.get(reader);
			for (Object session : sessions.values()) {
				var stop = session.getClass().getDeclaredMethod("stop");
				stop.setAccessible(true);
				stop.invoke(session);
			}
			sessions.clear();
		}
	}

	@Test
	void downloadStreamsTheStoredFileWithAnEncodedBasename() throws Exception {
		Path path = Files.writeString(directory.resolve("a+b #&.log"), "log content");
		LogController controller = controller(Map.of("saved-id", path.toString()), new BLogFileTailer(), "messages_en_US.properties");
		Map<String, String> response = new HashMap<>();
		ContextHolder.currentSet(new FakeContext("/adminPage/log/down") {
			@Override
			public void headerSet(String name, String value) {
				response.put(name, value);
			}
		});
		try (var download = controller.down("saved-id")) {
			assertEquals("attachment; filename*=UTF-8''a%2Bb%20%23%26.log", response.get("Content-Disposition"));
			assertArrayEquals(Files.readAllBytes(path), download.getContent().readAllBytes());
		}
	}

	@Test
	void tailDataReturnsRawLinesAndSavedPathAsJson() throws Exception {
		// Arrange
		Path path = Files.writeString(directory.resolve("raw.log"), "  <img src=x onerror=alert(1)>\n\tend\n");
		LogController controller = controller(Map.of("saved-id", path.toString()), new BLogFileTailer(), "messages_en_US.properties");
		// Act
		JsonResult result = controller.tailData("saved-id", "viewer-a");
		// Assert
		assertTrue(result.isSuccess());
		LogTailData data = (LogTailData) result.getObj();
		assertEquals("ready", data.getState());
		assertEquals(500, data.getLimit());
		assertEquals(path.toString(), data.getPath());
		assertEquals(List.of("  <img src=x onerror=alert(1)>", "\tend"), data.getLines());
		var json = JSONUtil.parseObj(JSONUtil.toJsonStr(result)).getJSONObject("obj");
		assertEquals("ready", json.getStr("state"));
		assertEquals(path.toString(), json.getStr("path"));
		assertEquals(500, json.getInt("limit"));
		assertEquals(List.of("  <img src=x onerror=alert(1)>", "\tend"), json.getJSONArray("lines").toList(String.class));
		assertEquals("access", json.getStr("role"));
	}

	@Test
	void tailDataAcceptsAutoIdAndReturnsRole() throws Exception {
		Path path = Files.writeString(directory.resolve("site.log"), "2026/12/27 10:52:16 [error] 31#31: failed\n");
		LogController controller = controller(Map.of(), new BLogFileTailer(), "messages_en_US.properties");
		discovers(controller, List.of(auto("auto-0123456789abcdef", path.toString(), "error")));

		var obj = JSONUtil.parseObj(ONode.serialize(controller.tailData("auto-0123456789abcdef", "viewer-a"))).getJSONObject("obj");

		assertEquals(Set.of("state", "path", "lines", "limit", "role"), obj.keySet());
		assertEquals("ready", obj.getStr("state"));
		assertEquals(path.toString(), obj.getStr("path"));
		assertEquals(List.of("2026/12/27 10:52:16 [error] 31#31: failed"), obj.getJSONArray("lines").toList(String.class));
		assertEquals("error", obj.getStr("role"));
	}

	@ParameterizedTest
	@ValueSource(strings = { "/etc/passwd", "auto-0000000000000000", "auto-" })
	void tailDataRejectsPathsAndUnknownAutoIds(String id) throws Exception {
		LogController controller = controller(Map.of(), failingReader(), "messages_en_US.properties");
		discovers(controller, List.of(auto("auto-0123456789abcdef", "/etc/passwd", "error")));

		assertInvalidId(controller.tailData(id, "viewer-a"));
	}

	@Test
	void downloadAcceptsAutoId() throws Exception {
		Path path = Files.writeString(directory.resolve("site.log"), "auto content");
		LogController controller = controller(Map.of(), failingReader(), "messages_en_US.properties");
		discovers(controller, List.of(auto("auto-0123456789abcdef", path.toString(), "access")));
		Map<String, String> response = new HashMap<>();
		ContextHolder.currentSet(new FakeContext("/adminPage/log/down") {
			@Override
			public void headerSet(String name, String value) {
				response.put(name, value);
			}
		});

		try (var download = controller.down("auto-0123456789abcdef")) {
			assertEquals("attachment; filename*=UTF-8''site.log", response.get("Content-Disposition"));
			assertEquals("auto content", new String(download.getContent().readAllBytes()));
		}
	}

	@ParameterizedTest
	@ValueSource(strings = { "/etc/passwd", "auto-0000000000000000", "   ", "unknown-id" })
	void downloadWithUnknownIdReturns404(String id) throws Exception {
		LogController controller = controller(Map.of(), failingReader(), "messages_en_US.properties");
		discovers(controller, List.of(auto("auto-0123456789abcdef", "/etc/passwd", "error")));

		assertDownloadNotFound(controller, id);
	}

	/** 資料表真有這個 id、檔案也存在時仍不可讀；空白 id 同樣不查資料表 */
	@ParameterizedTest
	@NullAndEmptySource
	@ValueSource(strings = { "auto-0000000000000000", "auto-", "   " })
	void storedRowsWithAutoOrBlankIdsAreNeverRead(String id) throws Exception {
		Path path = Files.writeString(directory.resolve("secret.log"), "secret\n");
		Map<String, String> rows = new HashMap<>();
		rows.put(id, path.toString());
		LogController controller = controller(rows, failingReader(), "messages_en_US.properties");
		discovers(controller, List.of());

		assertInvalidId(controller.tailData(id, "viewer-a"));
		assertDownloadNotFound(controller, id);
	}

	@Test
	void autoIdStopsWorkingAsSoonAsTheConfNoLongerListsIt() throws Exception {
		Path log = Files.writeString(directory.resolve("site.log"), "line\n");
		Path conf = Files.writeString(directory.resolve("nginx.conf"), "access_log " + log + ";\n");
		LogController controller = controller(Map.of(), new BLogFileTailer(), "messages_en_US.properties");
		controller.logDiscoveryService = new LogDiscoveryService();
		ReflectUtil.setFieldValue(controller.logDiscoveryService, "settingService", new SettingService() {
			@Override public String get(String key) { return "nginxPath".equals(key) ? conf.toString() : null; }
		});
		String id = controller.logDiscoveryService.discover().get(0).getId();
		assertEquals(List.of("line"), data(controller.tailData(id, "viewer-a")).getLines());

		Files.writeString(conf, "access_log off;\n");

		assertInvalidId(controller.tailData(id, "viewer-a"));
		assertDownloadNotFound(controller, id);
	}

	@Test
	void unavailableManualLogsKeepTheStoredPathAndRole() throws Exception {
		String missing = directory.resolve("missing-error.log").toString();
		String folder = Files.createDirectory(directory.resolve("error")).toString();
		Map<String, String> rows = new HashMap<>(Map.of("missing", missing, "folder", folder, "blank", "  ", "invalid", "/m/\0error.log"));
		rows.put("null", null);
		LogController controller = controller(rows, failingReader(), "messages_en_US.properties");

		assertEquals("missing error " + missing, unavailable(controller, "missing"));
		assertEquals("unreadable error " + folder, unavailable(controller, "folder"));
		assertEquals("unreadable access   ", unavailable(controller, "blank"));
		assertEquals("unreadable error /m/\0error.log", unavailable(controller, "invalid"));
		assertEquals("unreadable access null", unavailable(controller, "null"));
	}

	private String unavailable(LogController controller, String id) {
		LogTailData data = data(controller.tailData(id, "viewer-a"));
		return data.getState() + " " + data.getRole() + " " + data.getPath();
	}

	private static void assertInvalidId(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals("Invalid log file", result.getMsg());
		assertNull(result.getObj());
	}

	private static void assertDownloadNotFound(LogController controller, String id) throws IOException {
		FakeContext context = new FakeContext("/adminPage/log/down");
		ContextHolder.currentSet(context);
		assertNull(controller.down(id));
		assertEquals(404, context.status());
	}

	/** 被叫到就算失敗：拒絕的請求不可開始讀檔 */
	private static BLogFileTailer failingReader() {
		return new BLogFileTailer() {
			@Override public List<String> readLines(String guid, String path) {
				throw new AssertionError("Must not read " + path);
			}
		};
	}

	private static void discovers(LogController controller, List<LogEntry> auto) {
		controller.logDiscoveryService = new LogDiscoveryService() {
			@Override public List<LogEntry> discover() { return auto; }
		};
	}

	@Test
	void missingFileDoesNotStartReader() throws Exception {
		Path missing = directory.resolve("missing.log");
		BLogFileTailer reader = new BLogFileTailer() {
			@Override public List<String> readLines(String guid, String path) {
				fail("Missing files must not start a tailer");
				return List.of();
			}
		};
		LogController controller = controller(Map.of("missing", missing.toString()), reader, "messages_en_US.properties");

		LogTailData data = data(controller.tailData("missing", "viewer-a"));

		assertEquals("missing", data.getState());
		assertEquals(missing.toString(), data.getPath());
		assertEquals(List.of(), data.getLines());
	}

	@ParameterizedTest
	@ValueSource(booleans = { false, true })
	void liveMissingOrUnreadableRecreationDropsOldBufferAndClosesReaderBeforeLeaseExpires(boolean directoryAtPath) throws Exception {
		Path file = Files.writeString(directory.resolve("live.log"), "old\n");
		BLogFileTailer reader = new BLogFileTailer();
		Path other = Files.writeString(directory.resolve("other.log"), "other\n");
		LogController controller = controller(Map.of("live", file.toString(), "other", other.toString()), reader, "messages_en_US.properties");
		assertEquals(List.of("old"), data(controller.tailData("live", "viewer-a")).getLines());
		var sessionsField = BLogFileTailer.class.getDeclaredField("sessions");
		sessionsField.setAccessible(true);
		Object session = ((Map<?, ?>) sessionsField.get(reader)).get("viewer-a");
		var tailerField = session.getClass().getDeclaredField("tailer");
		tailerField.setAccessible(true);
		Object tailer = tailerField.get(session);
		var cursorField = tailer.getClass().getDeclaredField("cursor");
		cursorField.setAccessible(true);
		java.io.RandomAccessFile oldCursor;
		synchronized (tailer) {
			var original = (java.io.RandomAccessFile) cursorField.get(tailer);
			long position = original.getFilePointer();
			original.close();
			Path rotated = file.resolveSibling("live.log.1");
			Files.move(file, rotated);
			oldCursor = new java.io.RandomAccessFile(rotated.toFile(), "r");
			oldCursor.seek(position);
			cursorField.set(tailer, oldCursor);
		}
		if (directoryAtPath) Files.createDirectory(file);
		assertEquals(directoryAtPath ? "unreadable" : "missing", data(controller.tailData("live", "viewer-a")).getState());
		assertThrows(IOException.class, oldCursor::length, "unavailable file must close the exact old reader immediately");
		assertFalse(controller.tailData("other", "viewer-a").isSuccess(), "invalidation must retain GUID/path binding");
		if (directoryAtPath) Files.delete(file);
		Files.writeString(file, "new\n");
		LogTailData recovered = data(controller.tailData("live", "viewer-a"));
		assertEquals("ready", recovered.getState());
		assertEquals(List.of("new"), recovered.getLines());
	}

	@Test
	void emptyFileIsReady() throws Exception {
		Path empty = Files.createFile(directory.resolve("empty.log"));
		LogController controller = controller(Map.of("empty", empty.toString()), new BLogFileTailer(), "messages_en_US.properties");

		LogTailData data = data(controller.tailData("empty", "viewer-a"));

		assertEquals("ready", data.getState());
		assertEquals(List.of(), data.getLines());
	}

	@Test
	void readerFailureReturnsUnreadableWithoutDetailsAndCanRetry() throws Exception {
		// Arrange
		Path path = Files.writeString(directory.resolve("denied.log"), "recovered\n");
		BLogFileTailer reader = new BLogFileTailer() {
			private boolean failNext = true;
			@Override public List<String> readLines(String guid, String path) {
				if (failNext) {
					failNext = false;
					throw new UncheckedIOException(new IOException("private stack trace detail"));
				}
				return super.readLines(guid, path);
			}
		};
		LogController controller = controller(Map.of("denied", path.toString()), reader, "messages_en_US.properties");
		// Act
		JsonResult result = controller.tailData("denied", "viewer-a");
		// Assert
		assertEquals("unreadable", data(result).getState());
		assertEquals(List.of(), data(result).getLines());
		assertFalse(JSONUtil.toJsonStr(result).contains("private stack trace detail"));
		assertEquals(List.of("recovered"), data(controller.tailData("denied", "viewer-a")).getLines());
	}

	@Test
	void directoryIsUnreadableWithoutStartingReader() throws Exception {
		BLogFileTailer reader = new BLogFileTailer() {
			@Override public List<String> readLines(String guid, String path) {
				throw new AssertionError("Directories must not start a tailer");
			}
		};
		LogController controller = controller(Map.of("directory", directory.toString()), reader, "messages_en_US.properties");

		LogTailData data = data(controller.tailData("directory", "viewer-a"));

		assertEquals("unreadable", data.getState());
		assertEquals(List.of(), data.getLines());
	}

	@ParameterizedTest
	@NullAndEmptySource
	@ValueSource(strings = { "   ", "unknown-id" })
	void invalidIdReturnsLocalizedError(String id) throws Exception {
		LogController controller = controller(Map.of(), new BLogFileTailer(), "messages_en_US.properties");

		JsonResult result = controller.tailData(id, "viewer-a");

		assertFalse(result.isSuccess());
		assertEquals("500", result.getStatus());
		assertEquals("Invalid log file", result.getMsg());
		assertNull(result.getObj());
	}

	@ParameterizedTest
	@NullAndEmptySource
	@ValueSource(strings = { "   " })
	void invalidGuidReturnsLocalizedError(String guid) throws Exception {
		Path path = Files.createFile(directory.resolve("valid.log"));
		LogController controller = controller(Map.of("valid", path.toString()), new BLogFileTailer(), "messages_en_US.properties");

		JsonResult result = controller.tailData("valid", guid);

		assertFalse(result.isSuccess());
		assertEquals("500", result.getStatus());
		assertEquals("Invalid log viewer session", result.getMsg());
		assertNull(result.getObj());
	}

	@Test
	void sameGuidCannotReadAnotherStoredPath() throws Exception {
		// Arrange
		Path first = Files.writeString(directory.resolve("first.log"), "first\n");
		Path second = Files.writeString(directory.resolve("second.log"), "secret second\n");
		LogController controller = controller(Map.of("first", first.toString(), "second", second.toString()), new BLogFileTailer(), "messages_en_US.properties");
		assertEquals(List.of("first"), data(controller.tailData("first", "viewer-a")).getLines());
		// Act
		JsonResult result = controller.tailData("second", "viewer-a");
		// Assert
		assertFalse(result.isSuccess());
		assertEquals("Invalid log viewer session", result.getMsg());
		assertNull(result.getObj());
		assertEquals(List.of("first"), data(controller.tailData("first", "viewer-a")).getLines());
		assertEquals(List.of("secret second"), data(controller.tailData("second", "viewer-b")).getLines());
	}

	@Test
	void legacyTailRouteAndEscapedHtmlRemainCompatible() throws Exception {
		Path path = Files.writeString(directory.resolve("legacy.log"), "<script>alert(1)</script>\n");
		LogController controller = controller(Map.of("legacy", path.toString()), new BLogFileTailer(), "messages_en_US.properties");

		JsonResult result = controller.tailCmd("legacy", "viewer-a");

		assertTrue(result.isSuccess());
		assertEquals("<div>&lt;script&gt;alert(1)&lt;/script&gt;</div>", result.getObj());
		ModelAndView view = controller.tail(new ModelAndView(), "legacy", "http", "1");
		assertEquals("/adminPage/log/tail.html", view.view());
		assertEquals("legacy", view.model().get("id"));
	}

	@ParameterizedTest
	@NullAndEmptySource
	@ValueSource(strings = { "0", "true" })
	void tailDefaultsToVueViewerAndPreservesRawIdForTemplateEscaping(String legacy) {
		String id = "saved-\"<&>";
		ModelAndView view = new LogController().tail(new ModelAndView(), id, "http", legacy);
		assertEquals("/adminPage/log/tailSpa.html", view.view());
		assertEquals(id, view.model().get("id"));
	}

	@Test
	void tailDataIsPostAndAcceptsOnlyStoredIdAndViewerToken() throws Exception {
		assertNotNull(LogController.class.getMethod("tailData", String.class, String.class).getAnnotation(Post.class));
	}

	@ParameterizedTest
	@ValueSource(strings = { "messages.properties", "messages_zh_TW.properties", "messages_en_US.properties" })
	void errorsAndStatesHaveTranslationsInEveryLanguage(String file) throws Exception {
		Properties properties = load(file);
		LogController controller = controller(Map.of(), new BLogFileTailer(), file);

		JsonResult result = controller.tailData("unknown", "viewer-a");

		assertEquals(properties.getProperty("logStr.invalidId"), result.getMsg());
		assertEquals(properties.getProperty("logStr.invalidGuid"), controller.tailData("unknown", " ").getMsg());
		for (String key : List.of("logStr.invalidId", "logStr.invalidGuid", "logStr.ready", "logStr.missing", "logStr.unreadable")) {
			assertNotNull(properties.getProperty(key), file + ": " + key);
			assertFalse(properties.getProperty(key).isBlank(), file + ": " + key);
		}
	}

	private LogTailData data(JsonResult result) {
		assertTrue(result.isSuccess());
		return assertInstanceOf(LogTailData.class, result.getObj());
	}

	private LogController controller(Map<String, String> paths, BLogFileTailer reader, String language) throws Exception {
		LogController controller = new LogController();
		SqlHelper db = new SqlHelper() {
			@Override public <T> T findById(String id, Class<T> type) {
				if (!paths.containsKey(id)) return null;
				return type.cast(manual(id, paths.get(id)));
			}
		};
		Field dbField = BaseController.class.getDeclaredField("sqlHelper");
		dbField.setAccessible(true);
		dbField.set(controller, db);
		Properties messages = load(language);
		MessageUtils translations = new MessageUtils() {
			@Override public String get(String key) { return messages.getProperty(key); }
		};
		Field messageField = BaseController.class.getDeclaredField("m");
		messageField.setAccessible(true);
		messageField.set(controller, translations);
		controller.bLogFileTailer = reader;
		readers.add(reader);
		return controller;
	}

	private Properties load(String file) throws Exception {
		Properties properties = new Properties();
		try (InputStream stream = getClass().getClassLoader().getResourceAsStream(file)) {
			properties.load(stream);
		}
		return properties;
	}
}
