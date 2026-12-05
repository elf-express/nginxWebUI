package com.cym.service;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** 執行外部指令並以 exit code 判定（E-485）；參數逐一傳給程序、不經 shell；逾時或中斷時 exitCode 為 -1 */
@FunctionalInterface
public interface CommandRunner {

	record Result(int exitCode, String output) {
	}

	Result run(List<String> command, long timeoutMs) throws IOException;

	static CommandRunner system() {
		return (command, timeoutMs) -> {
			Process process = new ProcessBuilder(command).redirectErrorStream(true).start();
			CompletableFuture<byte[]> output = CompletableFuture.supplyAsync(() -> {
				try (InputStream in = process.getInputStream()) {
					return in.readAllBytes();
				} catch (IOException e) {
					return new byte[0];
				}
			});
			try {
				if (!process.waitFor(timeoutMs, TimeUnit.MILLISECONDS)) {
					process.destroyForcibly();
					return new Result(-1, "timeout");
				}
				return new Result(process.exitValue(), new String(output.get(1, TimeUnit.SECONDS), StandardCharsets.UTF_8));
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
				process.destroyForcibly();
				return new Result(-1, "interrupted");
			} catch (ExecutionException | TimeoutException e) {
				return new Result(process.exitValue(), "");
			}
		};
	}
}
