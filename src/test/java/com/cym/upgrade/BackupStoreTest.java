package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class BackupStoreTest {
	private static final BackupStore.Context CONTEXT = new BackupStore.Context("5.10.22", "5.10.23",
			Map.of("nginxwebui", new BackupStore.Service("registry:5000/web:5.10.22",
					new ComposeCommand.ContainerLabels("nwui", "/srv/my app", List.of("/srv/my app/docker-compose.yml"), List.of()))),
			new BackupStore.Nginx(true, "nginx", "/home/nginxWebUI/nginx.conf", null));

	@TempDir
	Path dir;
	private final UpgradeJobTest.Host host = new UpgradeJobTest.Host(new ArrayList<>());
	private final UpgradeJobTest.Watch clock = new UpgradeJobTest.Watch();
	private Path root;
	private Path home;

	@BeforeEach
	void folders() throws IOException {
		root = Files.createDirectory(dir.resolve("backup"));
		home = Files.createDirectory(dir.resolve("home"));
		Files.writeString(home.resolve("nginx.conf"), "events {}");
	}

	@Test
	void keepsThreeNewest() throws Exception {
		BackupStore store = store(host);
		// 名稱順序與時間順序相反
		for (String jobId : List.of("e", "d", "c", "b")) {
			store.create(jobId, CONTEXT);
			clock.advance(Duration.ofMinutes(1));
		}
		store.prune(3);
		assertEquals(Set.of("d", "c", "b"), names());
		// 時鐘倒退也不能刪到剛做好的那份
		clock.advance(Duration.ofDays(-30));
		store.create("a", CONTEXT);
		store.prune(3);
		assertEquals(Set.of("c", "b", "a"), names());
	}

	@Test
	void pruneTouchesOnlyCompleteBackups() throws Exception {
		BackupStore store = store(host);
		Path outside = Files.createDirectory(dir.resolve("outside"));
		Files.writeString(outside.resolve("keep"), "x");
		Files.createSymbolicLink(root.resolve("link"), outside);
		Files.createDirectory(root.resolve("unfinished"));
		Files.writeString(root.resolve("note.txt"), "x");
		store.create("old", CONTEXT);
		clock.advance(Duration.ofMinutes(1));
		store.create("new", CONTEXT);
		store.prune(1);
		assertEquals(Set.of("link", "unfinished", "note.txt", "new"), names());
		assertTrue(Files.exists(outside.resolve("keep")));
	}

	@Test
	void failedBackupDeletesNothing() throws Exception {
		BackupStore store = store(host);
		for (String jobId : List.of("a", "b", "c")) {
			store.create(jobId, CONTEXT);
			clock.advance(Duration.ofMinutes(1));
		}
		for (String command : List.of("pg_dump", "pg_restore -l", "tar -C")) {
			host.overrides.put(command, new DockerCli.Result(1, "", "boom"));
			assertThrows(IOException.class, () -> store.create("d", CONTEXT), command);
			assertEquals(Set.of("a", "b", "c"), names(), command);
			host.overrides.clear();
		}
		assertThrows(IOException.class, () -> store.create("a", CONTEXT), "never overwrites a backup");
		assertThrows(IOException.class, () -> store.create("../x", CONTEXT));
		assertEquals(Set.of("a", "b", "c"), names());
	}

	@Test
	void aFailedCleanupDoesNotHideWhyTheBackupFailed() throws Exception {
		DockerCli docker = command -> {
			if (!command.args().contains("pg_restore")) {
				return host.run(command);
			}
			// 暫存資料夾刪不掉
			setMode(command.stdin().getParent(), "r-x------");
			return new DockerCli.Result(1, "", "boom");
		};
		IOException failure = assertThrows(IOException.class, () -> store(docker).create("a", CONTEXT));
		try (Stream<Path> left = Files.list(root)) {
			left.forEach(folder -> setMode(folder, "rwx------"));
		}
		assertEquals("docker exec failed", failure.getMessage());
	}

	@Test
	void leftoversDoNotStopPruning() throws Exception {
		BackupStore store = store(host);
		for (String jobId : List.of("a", "b", "c")) {
			store.create(jobId, CONTEXT);
			clock.advance(Duration.ofMinutes(1));
		}
		// 上次刪到一半留下的同名資料夾
		Files.writeString(Files.createDirectory(root.resolve(BackupStore.PARTIAL + "a")).resolve("database.dump"), "half");
		store.prune(1);
		assertEquals(Set.of(BackupStore.PARTIAL + "a", "c"), names());
	}

	@Test
	void excludesHaLogAndWaf() throws Exception {
		for (String file : List.of("ha/keepalived.conf", "log/access.log", "crowdsec-waf/rule.yaml", "conf.d/a b.conf", "conf.d/log/kept", "cert/ha/kept",
				".acme/key", "-dash")) {
			Files.createDirectories(home.resolve(file).getParent());
			Files.writeString(home.resolve(file), "content");
		}
		Files.setPosixFilePermissions(home.resolve(".acme/key"), PosixFilePermissions.fromString("rw-------"));
		DockerCli system = DockerCli.system();
		Path backup = store(command -> command.args().get(0).equals("tar") ? system.run(command) : host.run(command)).create("job-1", CONTEXT);

		String list = system.run("tar", "-tvf", backup.resolve("settings.tar").toString()).out();
		Set<String> files = list.lines().filter(line -> !line.endsWith("/")).map(line -> line.substring(line.indexOf("./"))).collect(Collectors.toSet());
		assertEquals(Set.of("./nginx.conf", "./conf.d/a b.conf", "./conf.d/log/kept", "./cert/ha/kept", "./.acme/key", "./-dash"), files);
		assertTrue(list.lines().anyMatch(line -> line.startsWith("-rw-------") && line.endsWith("./.acme/key")), list);
	}

	@Test
	void backupIsPrivateAndReadsBack() throws Exception {
		Path backup = store(host).create("job-1", CONTEXT);
		assertEquals(root.resolve("job-1"), backup);
		assertEquals("rwx------", mode(backup));
		for (String file : List.of("database.dump", "settings.tar", "context.json")) {
			assertEquals("rw-------", mode(backup.resolve(file)), file);
		}
		assertEquals(CONTEXT, store(host).context("job-1"));
		assertThrows(IOException.class, () -> store(host).context("missing"));
	}

	@Test
	void spaceCountsTheDatabaseAndTheSettingsTwice() throws Exception {
		Files.createDirectories(home.resolve("log"));
		Files.write(home.resolve("log/access.log"), new byte[5000]);
		Files.write(home.resolve("geo.mmdb"), new byte[291]);
		assertEquals((2L << 30) + 2 * (1000 + 9 + 291), store(host).requiredSpace());
	}

	@Test
	void leavesItsOwnFoldersOutOfTheBackup() throws Exception {
		Files.write(Files.createDirectory(home.resolve(BackupStore.OWN + "old-job-0")).resolve("nginx.conf"), new byte[5000]);
		assertEquals((2L << 30) + 2 * (1000 + 9), store(host).requiredSpace());
		store(host).create("job-1", CONTEXT);
		assertTrue(host.lines().stream().anyMatch(line -> line.endsWith(" -cf - ./nginx.conf")), host.lines().toString());
	}

	@Test
	void pathsKeepTheirSpacesSoThatTheNginxCheckSeesThem() throws Exception {
		host.overrides.put("nginxPath", new DockerCli.Result(0, "nginxPath=/home/nginxWebUI/nginx.conf \nnginxExe=\n", ""));
		assertEquals(new BackupStore.Nginx(true, "nginx", "/home/nginxWebUI/nginx.conf ", null), store(host).nginx(true));
	}

	@Test
	void leftoversAreNamedAfterTheirOwnBackup() throws Exception {
		List<DockerCli.Command> commands = new ArrayList<>();
		BackupStore store = store(command -> {
			commands.add(command);
			if (command.args().get(0).equals("sync")) {
				return new DockerCli.Result(0, "", "");
			}
			return command.args().contains(BackupStore.DATABASES) ? new DockerCli.Result(0, "0 1\n", "") : host.run(command);
		});
		String longest = "a".repeat(64);
		store.create(longest, CONTEXT);
		store.create("a".repeat(63) + "b", CONTEXT);
		// 正式的資料庫不見時什麼都不換
		for (String jobId : List.of(longest, "a".repeat(63) + "b", longest)) {
			assertThrows(IOException.class, () -> store.restore(jobId));
		}
		// 同一個編號的新備份
		store.delete(root.resolve(longest));
		store.create(longest, CONTEXT);
		assertThrows(IOException.class, () -> store.restore(longest));

		List<List<String>> names = commands.stream().filter(command -> command.args().contains(BackupStore.DATABASES))
				.map(command -> command.args().subList(command.args().size() - 2, command.args().size())).toList();
		assertEquals(4, names.size());
		assertEquals(names.get(0), names.get(2));
		assertEquals(3, Set.copyOf(names).size());
		assertTrue(names.stream().flatMap(List::stream).allMatch(name -> name.matches("nwui_(restored|failed)_[0-9a-f]{32}")), names.toString());
		// 資料夾與資料庫用同一個雜湊
		assertEquals(names.stream().map(pair -> BackupStore.OWN + "unpack-" + pair.get(0).substring("nwui_restored_".length())).toList(),
				commands.stream().filter(command -> command.args().contains("-xpf")).map(command -> Path.of(command.args().get(3)).getFileName().toString()).toList());
		assertTrue(commands.stream().noneMatch(command -> command.args().contains(BackupStore.CREATE_RESTORED) || command.args().contains(BackupStore.SWAP)));
		assertEquals(Set.of("nginx.conf"), Set.of(home.toFile().list()));
	}

	@Test
	void aBackupWithoutItsTimeIsNotRestored() throws Exception {
		BackupStore store = store(host);
		Path context = store.create("job-1", CONTEXT).resolve("context.json");
		Files.writeString(context, Files.readString(context).replaceAll(",\"createdAt\":\\d+", ""));
		int before = host.lines().size();
		assertThrows(IOException.class, () -> store.restore("job-1"));
		assertEquals(before, host.lines().size());
	}

	@Test
	void aFailedRestoreDoesNotPrintRows() throws Exception {
		Path program = Files.writeString(Files.createDirectory(dir.resolve("bin")).resolve("pg_restore"), """
				#!/bin/sh
				cat >/dev/null
				echo "$@" > "$0.args"
				[ "$FAIL" = yes ] || exit 0
				cat >&2 <<'E'
				pg_restore: error: COPY failed for table "admin": ERROR:  invalid input syntax for type bigint: "row-content"
				CONTEXT:  COPY admin, line 1, column id: "row-content"
				pg_restore: error: could not read from input file: end of file
				Command was: INSERT INTO admin VALUES ('row-content');
				E
				exit 3
				""");
		setMode(program, "rwxr-xr-x");
		DockerCli.Command command = DockerCli.Command.of("sh", "-c", BackupStore.RESTORE, "sh", "target").withStdin(home.resolve("nginx.conf"))
				.withEnv("PATH", program.getParent() + ":" + System.getenv("PATH"));
		assertEquals(new DockerCli.Result(0, "", ""), DockerCli.system().run(command.withEnv("FAIL", "no")));
		assertEquals("--exit-on-error -w -U postgres -d target\n", Files.readString(dir.resolve("bin/pg_restore.args")));

		DockerCli.Result failed = DockerCli.system().run(command.withEnv("FAIL", "yes"));
		assertEquals(3, failed.exit());
		assertEquals("", failed.out());
		assertEquals("pg_restore: error: COPY failed for table \npg_restore: error: could not read from input file: end of file\n", failed.err());
	}

	@Test
	void startRemovesOnlyItsOwnUnfinishedBackups() throws Exception {
		BackupStore store = store(host);
		store.create("job-1", CONTEXT);
		Path partial = Files.createDirectory(root.resolve(BackupStore.PARTIAL + "123"));
		Files.writeString(partial.resolve("database.dump"), "half");
		Files.createDirectory(root.resolve("other"));
		store.removePartial();
		assertEquals(Set.of("job-1", "other"), names());
	}

	@Test
	void theDatabasePasswordNeverReachesACommand() throws Exception {
		List<DockerCli.Command> commands = new ArrayList<>();
		UpgradeJobTest.Host recorded = new UpgradeJobTest.Host(commands);
		store(recorded).create("job-1", CONTEXT);
		for (DockerCli.Command command : commands) {
			assertTrue(command.args().stream().noneMatch(arg -> arg.contains("PASSWORD") || arg.contains(".Config.Env")), command.args().toString());
		}
	}

	private BackupStore store(DockerCli docker) {
		return new BackupStore(root, home, docker, new ComposeCommand(docker, "self", 1), () -> 1L << 40, clock);
	}

	private Set<String> names() throws IOException {
		try (Stream<Path> files = Files.list(root)) {
			return files.map(file -> file.getFileName().toString()).collect(Collectors.toCollection(TreeSet::new));
		}
	}

	static void setMode(Path file, String mode) {
		try {
			Files.setPosixFilePermissions(file, PosixFilePermissions.fromString(mode));
		} catch (IOException e) {
			throw new IllegalStateException(e);
		}
	}

	private static String mode(Path file) throws IOException {
		return PosixFilePermissions.toString(Files.getPosixFilePermissions(file));
	}
}
