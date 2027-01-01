package com.cym.upgrade;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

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
