package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;

import org.junit.jupiter.api.Test;

/** 外部指令以 exit code 判定成敗（E-485） */
class CommandRunnerTest {
	private static String java() {
		return ProcessHandle.current().info().command().orElseThrow();
	}

	@Test
	void successfulCommandReturnsZeroAndOutput() throws Exception {
		CommandRunner.Result result = CommandRunner.system().run(List.of(java(), "-version"), 30_000L);

		assertEquals(0, result.exitCode());
		assertTrue(result.output().toLowerCase().contains("version"), result.output());
	}

	@Test
	void failingCommandReturnsNonZero() throws Exception {
		CommandRunner.Result result = CommandRunner.system().run(List.of(java(), "-definitely-not-an-option"), 30_000L);

		assertNotEquals(0, result.exitCode());
	}
}
