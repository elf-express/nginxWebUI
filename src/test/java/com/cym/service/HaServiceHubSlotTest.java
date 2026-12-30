package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import com.cym.config.HomeConfig;
import com.cym.config.VersionConfig;
import com.cym.ext.HaConfig;
import com.cym.testsupport.InMemorySqlHelper;

/** E-982：依主備角色寫 hub-slot，讓兩台的 crowdsec 錯開更新規則 */
class HaServiceHubSlotTest {
	private static final HaConfig MASTER = config("master");
	private static final HaConfig BACKUP = config("backup");

	@TempDir
	Path home;
	@TempDir
	Path outside;

	private SettingService settings;
	private HaService service;
	private Path sharedDir;
	private Path slot;

	@BeforeEach
	void setUp() {
		settings = new SettingService();
		settings.sqlHelper = new InMemorySqlHelper();
		service = new HaService();
		service.homeConfig = new HomeConfig();
		service.homeConfig.home = home + "/";
		service.settingService = settings;
		service.versionConfig = new VersionConfig();
		service.versionConfig.currentVersion = "9.9.9";
		sharedDir = home.resolve("crowdsec-waf");
		slot = sharedDir.resolve("hub-slot");
	}

	@ParameterizedTest
	@CsvSource({ "true, backup, 60", "true, master, 0", ", , 0", "false, backup, 0" })
	void slotFollowsTheRole(String enabled, String role, String expected) {
		assertEquals(expected, HaService.hubSlotOf(enabled, role));
	}

	@Test
	void saveAndClearRewriteTheSlot() throws Exception {
		service.save(BACKUP);
		assertEquals("60\n", Files.readString(slot));

		service.clear();
		assertEquals("0\n", Files.readString(slot));

		// 先刪掉：內容和 clear 寫的一樣，不刪就看不出 save 有沒有寫
		Files.delete(slot);
		service.save(MASTER);
		assertEquals("0\n", Files.readString(slot));
	}

	@Test
	void aSymlinkedSlotIsReplacedNotFollowed() throws Exception {
		Files.createDirectories(sharedDir);
		Path target = outside.resolve("target");
		// 第二種和要寫的內容相同：跟著連結讀會以為已經寫好，把連結留下
		for (String content : List.of("outside\n", "0\n")) {
			Files.writeString(target, content);
			Files.deleteIfExists(slot);
			Files.createSymbolicLink(slot, target);

			assertTrue(service.writeHubSlot());
			assertEquals(content, Files.readString(target));
			assertTrue(Files.isRegularFile(slot, LinkOption.NOFOLLOW_LINKS));
			assertEquals("0\n", Files.readString(slot));
			assertEquals(List.of(HaService.HUB_SLOT_FILE), names(sharedDir));
		}
	}

	@Test
	void aSlotWriteFailureDoesNotStopSave() throws Exception {
		Files.writeString(sharedDir, "not a directory");

		assertFalse(service.writeHubSlot());
		assertDoesNotThrow(() -> service.save(BACKUP));
		assertEquals("backup", settings.get("ha.role"));
	}

	private static HaConfig config(String role) {
		return new HaConfig(role, "192.0.2.100", "7", "192.0.2.13", "192.0.2.12", "eth1", 24, 56, "Ha982abc");
	}

	private static List<String> names(Path dir) throws IOException {
		try (Stream<Path> files = Files.list(dir)) {
			return files.map(p -> p.getFileName().toString()).sorted().toList();
		}
	}
}
