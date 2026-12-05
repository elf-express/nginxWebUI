package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;

/** 外部指令以 exit code 判定成敗（E-485） */
class CommandRunnerTest {
	private static String java() {
		return ProcessHandle.current().info().command().orElseThrow();
	}

	/** 子行程：睡到被結束為止 */
	public static final class Sleeper {
		public static void main(String[] args) throws InterruptedException {
			Thread.sleep(60_000L);
		}
	}

	private static List<String> sleeper() throws Exception {
		String classes = Path.of(CommandRunnerTest.class.getProtectionDomain().getCodeSource().getLocation().toURI()).toString();
		return List.of(java(), "-cp", classes, Sleeper.class.getName());
	}

	private static Thread readerThread() {
		return Thread.getAllStackTraces().keySet().stream()
				.filter(t -> t.getName().startsWith(CommandRunner.READER_THREAD_PREFIX))
				.findFirst()
				.orElse(null);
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

	@Test
	void outputLargerThanPipeBufferDoesNotBlock() throws Exception {
		long start = System.nanoTime();

		CommandRunner.Result result = CommandRunner.system().run(List.of(java(), "-XX:+UnlockDiagnosticVMOptions",
				"-XX:+UnlockExperimentalVMOptions", "-XX:+PrintFlagsFinal", "-version"), 30_000L);

		assertEquals(0, result.exitCode(), result.output());
		assertTrue(result.output().length() > 65_536, String.valueOf(result.output().length()));
		assertTrue(result.output().contains("MaxHeapSize"));
		assertTrue(System.nanoTime() - start < TimeUnit.SECONDS.toNanos(20));
	}

	@Test
	void timeoutKillsProcessAndEndsNamedDaemonReader() throws Exception {
		List<String> command = sleeper();
		long start = System.nanoTime();
		CompletableFuture<CommandRunner.Result> run = new CompletableFuture<>();
		Thread caller = new Thread(() -> {
			try {
				run.complete(CommandRunner.system().run(command, 800L));
			} catch (Exception e) {
				run.completeExceptionally(e);
			}
		});
		caller.start();

		Thread reader = null;
		while (reader == null && !run.isDone()) {
			reader = readerThread();
			Thread.onSpinWait();
		}
		CommandRunner.Result result = run.get(5, TimeUnit.SECONDS);
		caller.join(1_000L);

		assertEquals(-1, result.exitCode());
		assertEquals("timeout", result.output());
		assertNotNull(reader, "output reader thread was not found");
		assertTrue(reader.isDaemon());
		reader.join(1_000L);
		assertFalse(reader.isAlive(), "output reader must end after timeout");
		for (ProcessHandle child : ProcessHandle.current().children().toList()) {
			child.onExit().get(1, TimeUnit.SECONDS);
		}
		assertTrue(System.nanoTime() - start < TimeUnit.SECONDS.toNanos(3));
	}
}
