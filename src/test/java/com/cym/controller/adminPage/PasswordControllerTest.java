package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.controller.api.PasswordApiController;
import com.cym.model.Password;
import com.cym.service.PasswordService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.RandomUtil;
import cn.hutool.core.util.ReflectUtil;

class PasswordControllerTest {
	@TempDir
	Path tmp;
	Path homePath;
	Path outside;
	String home;
	String rel;
	final HomeConfig homeConfig = new HomeConfig();
	final InMemorySqlHelper sql = new InMemorySqlHelper();
	final PasswordController controller = new PasswordController();
	final PasswordApiController api = new PasswordApiController();

	@BeforeEach
	void setUp() throws IOException {
		rel = "e602rel-" + RandomUtil.randomString(8);
		homePath = Files.createDirectories(tmp.resolve("home"));
		outside = Files.createDirectories(tmp.resolve("outside"));
		Files.createDirectories(homePath.resolve("password"));
		home = homePath.toString().replace('\\', '/') + "/";
		homeConfig.home = home;
		PasswordService passwordService = new PasswordService() {
			@Override
			public Long getCountByName(String name) {
				return 0L;
			}

			@Override
			public Long getCountByNameWithOutId(String name, String id) {
				return 0L;
			}
		};
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(controller, "passwordService", passwordService);
		ReflectUtil.setFieldValue(controller, "m", TestMessages.load());
		ReflectUtil.setFieldValue(api, "sqlHelper", sql);
		ReflectUtil.setFieldValue(api, "passwordController", controller);
	}

	@AfterEach
	void deleteRelativeHome() {
		FileUtil.del(FileUtil.file(rel));
	}

	private void useRelativeHome() {
		homeConfig.home = rel + "/";
		FileUtil.mkdir(FileUtil.file(rel + "/password"));
	}

	private void assumeSymlink(Path link, Path target) {
		try {
			Files.createSymbolicLink(link, target);
		} catch (UnsupportedOperationException | IOException | SecurityException e) {
			Assumptions.assumeTrue(false, "symlinks not supported: " + e);
		}
	}

	private Path file(Path path) throws IOException {
		return Files.writeString(path, "secret");
	}

	private Password record(String name, Path path) {
		Password password = new Password();
		password.setName(name);
		password.setPath(path == null ? null : path.toString().replace('\\', '/'));
		sql.insertOrUpdate(password);
		return password;
	}

	private Path insideFile(String name) throws IOException {
		return file(homePath.resolve("password").resolve(name));
	}

	private Path outsideFile() throws IOException {
		return file(outside.resolve("keep.txt"));
	}

	@Test
	void deletesFileInsidePasswordFolder() throws IOException {
		Path inside = insideFile("u1");
		Password password = record("u1", inside);

		JsonResult<?> result = controller.del(password.getId());

		assertTrue(result.isSuccess());
		assertFalse(Files.exists(inside));
		assertNull(sql.findById(password.getId(), Password.class));
	}

	@Test
	void keepsFileOutsidePasswordFolder() throws IOException {
		Path keep = outsideFile();
		Password password = record("u1", keep);

		try (LogCapture log = LogCapture.attach(PasswordController.class)) {
			JsonResult<?> result = controller.del(password.getId());

			assertTrue(result.isSuccess());
			assertTrue(Files.exists(keep));
			assertNull(sql.findById(password.getId(), Password.class));
			assertEquals(1, log.messages().size());
			assertTrue(log.messages().get(0).contains(password.getId()));
			assertFalse(log.messages().get(0).contains("keep.txt"));
		}
	}

	@Test
	void editKeepsOutsideOldFile() throws IOException {
		Path keep = outsideFile();
		Password old = record("u1", keep);

		Password edited = new Password();
		edited.setId(old.getId());
		edited.setName("u2");
		edited.setPass("pw");

		JsonResult<?> result = controller.addOver(edited);

		assertTrue(result.isSuccess());
		assertTrue(Files.exists(keep));
		assertTrue(Files.exists(homePath.resolve("password/u2")));
		assertEquals(home + "password/u2", sql.findById(old.getId(), Password.class).getPath());
	}

	@Test
	void editDeletesInsideOldFile() throws IOException {
		Path old = insideFile("u1");
		Password password = record("u1", old);

		Password edited = new Password();
		edited.setId(password.getId());
		edited.setName("u2");
		edited.setPass("pw");

		JsonResult<?> result = controller.addOver(edited);

		assertTrue(result.isSuccess());
		assertFalse(Files.exists(old));
		assertTrue(Files.exists(homePath.resolve("password/u2")));
		assertEquals(home + "password/u2", sql.findById(password.getId(), Password.class).getPath());
	}

	@Test
	void apiDeleteInside() throws IOException {
		Path inside = insideFile("u1");
		Password password = record("u1", inside);

		JsonResult<?> result = api.del(password.getId());

		assertTrue(result.isSuccess());
		assertFalse(Files.exists(inside));
		assertNull(sql.findById(password.getId(), Password.class));
	}

	@Test
	void apiDeleteOutside() throws IOException {
		Path keep = outsideFile();
		Password password = record("u1", keep);

		try (LogCapture log = LogCapture.attach(PasswordController.class)) {
			JsonResult<?> result = api.del(password.getId());

			assertTrue(result.isSuccess());
			assertTrue(Files.exists(keep));
			assertNull(sql.findById(password.getId(), Password.class));
			assertEquals(1, log.messages().size());
			assertTrue(log.messages().get(0).contains(password.getId()));
			assertFalse(log.messages().get(0).contains("keep.txt"));
		}
	}

	@Test
	void pathThatNormalizesOutsideIsKept() throws IOException {
		Path target = file(homePath.resolve("x"));
		Password password = record("u1", null);
		password.setPath(home + "password/../x");

		try (LogCapture log = LogCapture.attach(PasswordController.class)) {
			JsonResult<?> result = controller.del(password.getId());

			assertTrue(result.isSuccess());
			assertTrue(Files.exists(target));
			assertNull(sql.findById(password.getId(), Password.class));
			assertEquals(1, log.messages().size());
			assertTrue(log.messages().get(0).contains(password.getId()));
			assertFalse(log.messages().get(0).contains("../x"));
		}
	}

	@Test
	void emptyPathDeletesRecordOnly() {
		for (String path : new String[] { null, "" }) {
			Password password = record("u-" + path, null);
			password.setPath(path);

			try (LogCapture log = LogCapture.attach(PasswordController.class)) {
				JsonResult<?> result = controller.del(password.getId());

				assertTrue(result.isSuccess());
				assertNull(sql.findById(password.getId(), Password.class));
				assertEquals(List.of(), log.messages());
			}
		}
	}

	@Test
	void batchDeleteDecidesEachRecord() throws IOException {
		Path inside = insideFile("u1");
		Path keep = outsideFile();
		Password a = record("u1", inside);
		Password b = record("u2", keep);

		JsonResult<?> result = controller.del(a.getId() + "," + b.getId());

		assertTrue(result.isSuccess());
		assertFalse(Files.exists(inside));
		assertTrue(Files.exists(keep));
		assertNull(sql.findById(a.getId(), Password.class));
		assertNull(sql.findById(b.getId(), Password.class));
	}

	@Test
	void relativeHomeDeletesInsideFile() throws IOException {
		useRelativeHome();
		Path inside = file(FileUtil.file(rel + "/password/u1").toPath());
		Password password = record("u1", null);
		password.setPath(rel + "/password/u1");

		try (LogCapture log = LogCapture.attach(PasswordController.class)) {
			JsonResult<?> result = controller.del(password.getId());

			assertTrue(result.isSuccess());
			assertFalse(Files.exists(inside));
			assertNull(sql.findById(password.getId(), Password.class));
			assertEquals(List.of(), log.messages());
		}
	}

	@Test
	void relativeHomeEditDeletesOldFile() throws IOException {
		useRelativeHome();
		Path old = file(FileUtil.file(rel + "/password/u1").toPath());
		Password password = record("u1", null);
		password.setPath(rel + "/password/u1");

		Password edited = new Password();
		edited.setId(password.getId());
		edited.setName("u2");
		edited.setPass("pw");

		JsonResult<?> result = controller.addOver(edited);

		assertTrue(result.isSuccess());
		assertFalse(Files.exists(old));
		assertTrue(FileUtil.file(rel + "/password/u2").exists());
		assertEquals(rel + "/password/u2", sql.findById(password.getId(), Password.class).getPath());
	}

	@Test
	void deletesFileWithBracesAndDollar() throws IOException {
		Path inside = insideFile("a{b}$c");
		Password password = record("a{b}$c", inside);

		try (LogCapture log = LogCapture.attach(PasswordController.class)) {
			JsonResult<?> result = controller.del(password.getId());

			assertTrue(result.isSuccess());
			assertFalse(Files.exists(inside));
			assertNull(sql.findById(password.getId(), Password.class));
			assertEquals(List.of(), log.messages());
		}
	}

	@Test
	void symlinkRecordIsKept() throws IOException {
		Path target = file(outside.resolve("t"));
		Path link = homePath.resolve("password/u1");
		assumeSymlink(link, target);
		Password password = record("u1", link);

		try (LogCapture log = LogCapture.attach(PasswordController.class)) {
			JsonResult<?> result = controller.del(password.getId());

			assertTrue(result.isSuccess());
			assertTrue(Files.exists(target));
			assertTrue(Files.isSymbolicLink(link));
			assertNull(sql.findById(password.getId(), Password.class));
			assertEquals(1, log.messages().size());
			assertTrue(log.messages().get(0).contains(password.getId()));
			assertFalse(log.messages().get(0).contains(password.getPath()));
			assertFalse(log.messages().get(0).contains(target.toString()));
		}
	}
}
