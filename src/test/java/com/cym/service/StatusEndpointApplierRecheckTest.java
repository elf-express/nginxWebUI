package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.testsupport.LogCapture;

class StatusEndpointApplierRecheckTest {
	@TempDir Path tmp;
	private final StatusEndpointApplierTest fixture = new StatusEndpointApplierTest();

	@BeforeEach
	void setUp() throws Exception {
		fixture.tmp = tmp;
		fixture.setUp();
	}

	private void assertRejected(String key, String value) {
		fixture.store.put(key, value);
		try (LogCapture log = LogCapture.attach(StatusEndpointApplier.class)) {
			assertNull(fixture.applier.target());
			fixture.applier.checkPending();
			assertTrue(fixture.commands.isEmpty());
			String warning = key + " is not a safe nginx path, skip qps apply";
			assertEquals(List.of(warning, warning), log.messages());
		}
	}

	@Test void targetNullWhenExeInvalid() {
		assertRejected("nginxExe", "nginx$(id)");
	}

	@Test void targetNullWhenPathInvalid() throws Exception {
		Path conf = Files.createFile(Files.createDirectory(tmp.resolve("a$b")).resolve("nginx.conf"));
		assertRejected("nginxPath", conf.toString());
		assertRejected("nginxPath", tmp.resolve("missing.conf").toString());
	}

	@Test void targetNullWhenDirInvalid() throws Exception {
		assertRejected("nginxDir", Files.createDirectory(tmp.resolve("a$b")).toString());
	}

	@Test void targetChecksValuesBeforeHandlePathCanRemoveCharacters() {
		assertRejected("nginxExe", "ng inx");
		fixture.store.put("nginxExe", "nginx");
		assertRejected("nginxPath", fixture.main.toString() + "?");
		fixture.store.put("nginxPath", fixture.main.toString());
		assertRejected("nginxDir", tmp + "#");
	}

	@Test void targetNullWhenEmpty() {
		try (LogCapture log = LogCapture.attach(StatusEndpointApplier.class)) {
			fixture.store.put("nginxExe", "");
			assertNull(fixture.applier.target());
			fixture.store.put("nginxExe", "nginx");
			fixture.store.put("nginxPath", "");
			assertNull(fixture.applier.target());
			assertTrue(log.messages().isEmpty());
		}
	}

	@Test void targetNullDirIsNull() {
		assertNull(fixture.applier.target().nginxDir());
		fixture.applier.checkPending();
		assertEquals(List.of("version", "stageTest", "test", "reload"), fixture.kinds());
		assertTrue(fixture.commands.stream().noneMatch(args -> args.contains("-p")));
	}

	@Test void targetGoodNormalized() throws Exception {
		String prefix = Files.createDirectory(tmp.resolve("prefix")).toString().replace('\\', '/');
		fixture.store.put("nginxDir", prefix.replace('/', '\\'));
		assertEquals(prefix, fixture.applier.target().nginxDir());
	}
}
