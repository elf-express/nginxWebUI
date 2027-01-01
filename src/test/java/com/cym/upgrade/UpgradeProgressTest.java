package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.ServerSocketChannel;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.upgrade.UpgradeProgress.Phase;
import com.cym.upgrade.UpgradeProgress.Result;

class UpgradeProgressTest {
	@TempDir
	Path dir;

	@Test
	void missingFileIsIdle() throws Exception {
		UpgradeProgress progress = UpgradeProgress.read(dir);
		assertEquals(Phase.idle, progress.phase);
		assertNull(progress.jobId);
		assertEquals(List.of(), progress.warnings);
	}

	@Test
	void keepsEveryFieldButNotTheAnswerOnlyOnes() throws Exception {
		UpgradeProgress saved = full();
		saved.write(dir);
		UpgradeProgress read = UpgradeProgress.read(dir);
		assertNull(read.refused);
		assertNull(read.healthy);
		read.refused = saved.refused;
		read.healthy = saved.healthy;
		assertEquals(saved.toJson(), read.toJson());
		assertEquals(1, Files.list(dir).count());
	}

	@Test
	void answerIsOneLineAndCarriesTheAnswerOnlyFields() throws Exception {
		UpgradeProgress saved = full();
		saved.backupPath = "/backup/a\nb";
		String json = saved.toJson();
		assertFalse(json.contains("\n"));
		UpgradeProgress read = UpgradeProgress.parse(json);
		assertEquals("phase", read.refused);
		assertEquals(Boolean.FALSE, read.healthy);
		assertEquals("/backup/a\nb", read.backupPath);
	}

	@Test
	void copyDoesNotShareWarnings() {
		UpgradeProgress saved = full();
		UpgradeProgress copy = saved.copy();
		copy.warnings.add("confirmTimeout");
		assertEquals(List.of("upgraderOld"), saved.warnings);
	}

	@Test
	void brokenFileIsAnErrorNotIdle() throws Exception {
		for (String text : List.of("", "{", "{}", "{\"phase\":\"nope\"}", "[]")) {
			Files.writeString(dir.resolve(UpgradeProgress.FILE), text);
			assertThrows(IOException.class, () -> UpgradeProgress.read(dir), text);
		}
	}

	@Test
	void writeNeverFollowsLinksOthersLeftInTheSharedFolder() throws Exception {
		Path victim = Files.writeString(dir.resolve("victim"), "secret");
		Path shared = Files.createDirectory(dir.resolve("upgrade"));
		Files.createSymbolicLink(shared.resolve(UpgradeProgress.FILE + ".tmp"), victim);
		Files.createSymbolicLink(shared.resolve(UpgradeProgress.FILE), victim);

		full().write(shared);

		assertEquals("secret", Files.readString(victim));
		assertTrue(Files.isRegularFile(shared.resolve(UpgradeProgress.FILE), LinkOption.NOFOLLOW_LINKS));
		assertEquals("job-1", UpgradeProgress.read(shared).jobId);
	}

	@Test
	void writtenFileIsReadableByTheOtherContainer() throws Exception {
		full().write(dir);
		assertEquals("rw-r--r--", PosixFilePermissions.toString(Files.getPosixFilePermissions(dir.resolve(UpgradeProgress.FILE))));
	}

	@Test
	void writtenFileDoesNotDependOnTheUmask() throws Exception {
		Process process = new ProcessBuilder("sh", "-c", "umask 077; exec \"$@\"", "sh", ProcessHandle.current().info().command().orElseThrow(), "-cp",
				System.getProperty("java.class.path"), UpgradeProgressTest.class.getName(), dir.toString()).inheritIO().start();
		assertEquals(0, process.waitFor());
		assertEquals("rw-r--r--", PosixFilePermissions.toString(Files.getPosixFilePermissions(dir.resolve(UpgradeProgress.FILE))));
	}

	/** 給上一個測試用：在另一個 umask 的行程裡寫一次。 */
	public static void main(String[] args) throws Exception {
		full().write(Path.of(args[0]));
	}

	@Test
	void readRefusesAFileThatIsTooBig() throws Exception {
		full().write(dir);
		Path file = dir.resolve(UpgradeProgress.FILE);
		String json = Files.readString(file);
		Files.writeString(file, json + " ".repeat(65536 - json.length()));
		assertEquals("job-1", UpgradeProgress.read(dir).jobId);
		Files.writeString(file, json + " ".repeat(65537 - json.length()));
		assertThrows(IOException.class, () -> UpgradeProgress.read(dir));
	}

	@Test
	void removesOnlyItsOwnTemporaryFiles() throws Exception {
		String id = "." + UUID.randomUUID() + ".tmp";
		Path victim = Files.writeString(dir.resolve("victim"), "secret");
		Files.writeString(dir.resolve(UpgradeProgress.FILE + id), "x");
		try (ServerSocketChannel socket = ServerSocketChannel.open(StandardProtocolFamily.UNIX)) {
			socket.bind(UnixDomainSocketAddress.of(dir.resolve(UpgradeClient.SOCKET + id)));
		}
		Set<String> kept = Set.of("victim", "web.json" + id, UpgradeProgress.FILE, UpgradeProgress.FILE + ".tmp", UpgradeClient.SOCKET + ".link.tmp");
		for (String name : kept) {
			Files.writeString(dir.resolve(name), "x");
		}
		Path folder = Files.createDirectory(dir.resolve(UpgradeProgress.FILE + "." + UUID.randomUUID() + ".tmp"));
		Path link = Files.createSymbolicLink(dir.resolve(UpgradeProgress.FILE + "." + UUID.randomUUID() + ".tmp"), victim);

		UpgradeProgress.removeTemporary(dir);

		try (Stream<Path> files = Files.list(dir)) {
			Set<String> expected = new HashSet<>(kept);
			expected.add(folder.getFileName().toString());
			expected.add(link.getFileName().toString());
			assertEquals(expected, files.map(file -> file.getFileName().toString()).collect(Collectors.toSet()));
		}
	}

	@Test
	void failedWriteLeavesNoTemporaryFile() throws Exception {
		Files.createDirectories(dir.resolve(UpgradeProgress.FILE).resolve("child"));
		assertThrows(IOException.class, () -> full().write(dir));
		assertEquals(1, Files.list(dir).count());
	}

	@Test
	void readRefusesAnythingButARegularFile() throws Exception {
		full().write(dir);
		Path real = Files.move(dir.resolve(UpgradeProgress.FILE), dir.resolve("real"));
		Path file = dir.resolve(UpgradeProgress.FILE);
		Files.createSymbolicLink(file, real);
		assertThrows(IOException.class, () -> UpgradeProgress.read(dir));
		Files.delete(real);
		assertThrows(IOException.class, () -> UpgradeProgress.read(dir), "dangling link");
		Files.delete(file);
		Files.createDirectory(file);
		assertThrows(IOException.class, () -> UpgradeProgress.read(dir), "directory");
	}

	@Test
	void readRefusesFieldsWithAnotherFormat() throws Exception {
		for (String field : List.of("\"jobId\":\"../../etc\"", "\"jobId\":\"\"", "\"from\":\"latest\"", "\"to\":\"5.10.23 --privileged\"")) {
			Files.writeString(dir.resolve(UpgradeProgress.FILE), "{\"phase\":\"prepared\"," + field + "}");
			assertThrows(IOException.class, () -> UpgradeProgress.read(dir), field);
		}
		Files.writeString(dir.resolve(UpgradeProgress.FILE), "{\"phase\":\"idle\",\"jobId\":null}");
		assertNull(UpgradeProgress.read(dir).jobId);
	}

	private static UpgradeProgress full() {
		UpgradeProgress progress = new UpgradeProgress();
		progress.phase = Phase.done;
		progress.jobId = "job-1";
		progress.from = "5.10.22";
		progress.to = "5.10.23";
		progress.result = Result.rolledBack;
		progress.failedStep = "health";
		progress.reason = "timeout";
		progress.warnings.add("upgraderOld");
		progress.backupPath = "/backup/job-1";
		progress.updatedAt = 1767312000123L;
		progress.refused = "phase";
		progress.healthy = false;
		return progress;
	}
}
