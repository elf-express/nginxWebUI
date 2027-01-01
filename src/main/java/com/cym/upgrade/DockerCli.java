package com.cym.upgrade;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.regex.Pattern;

/** 執行外部指令（docker、tar）的唯一入口；測試換成假的。不經過 shell。 */
@FunctionalInterface
public interface DockerCli {
	/** 保留在記憶體的輸出上限；大量資料用 withStdout 寫到檔案。 */
	int MAX_OUTPUT = 1 << 20;
	int TIMED_OUT = 124;
	int NOT_STARTED = 127;

	/** 失敗、逾時、程式不存在都用結束碼表示，不丟例外。 */
	Result run(Command command);

	default Result run(String... args) {
		return run(Command.of(args));
	}

	static DockerCli system() {
		return new SystemCli();
	}

	/** 密碼放 env，不放 args。 */
	record Command(List<String> args, Map<String, String> env, Path stdin, Path stdout, Duration timeout) {
		public static Command of(String... args) {
			return of(List.of(args));
		}

		public static Command of(List<String> args) {
			return new Command(List.copyOf(args), Map.of(), null, null, Duration.ofMinutes(1));
		}

		public Command withEnv(String name, String value) {
			Map<String, String> more = new HashMap<>(env);
			more.put(name, value);
			return new Command(args, Map.copyOf(more), stdin, stdout, timeout);
		}

		public Command withStdin(Path file) {
			return new Command(args, env, file, stdout, timeout);
		}

		public Command withStdout(Path file) {
			return new Command(args, env, stdin, file, timeout);
		}

		public Command withTimeout(Duration limit) {
			return new Command(args, env, stdin, stdout, limit);
		}

		/** 寫日誌用，只有程式與子指令。 */
		@Override
		public String toString() {
			return String.join(" ", args.subList(0, Math.min(2, args.size())));
		}
	}

	/** err 已遮掉密碼；out 是原文，不可直接寫進日誌。 */
	record Result(int exit, String out, String err) {
		public boolean ok() {
			return exit == 0;
		}
	}

	/** 遮掉「名稱=值」與網址裡的密碼。 */
	static String mask(String text) {
		return SystemCli.URL_PASSWORD.matcher(SystemCli.NAMED_SECRET.matcher(text).replaceAll("$1***")).replaceAll("$1***@");
	}

	final class SystemCli implements DockerCli {
		private static final Pattern NAMED_SECRET = Pattern
				.compile("(?i)([\\w.-]*(?:pass|secret|token|key)[\\w.-]*[\"']?\\s*[=:]\\s*)(?:\"[^\"]*\"|'[^']*'|\\S+)");
		private static final Pattern URL_PASSWORD = Pattern.compile("(://[^:/\\s]*:)[^@\\s]+@");

		private SystemCli() {
		}

		@Override
		public Result run(Command command) {
			ProcessBuilder builder = new ProcessBuilder(command.args());
			builder.environment().putAll(command.env());
			builder.redirectInput(command.stdin() == null ? new File("/dev/null") : command.stdin().toFile());
			if (command.stdout() != null) {
				builder.redirectOutput(command.stdout().toFile());
			}
			Result result;
			try {
				result = wait(builder.start(), command);
			} catch (IOException e) {
				result = new Result(NOT_STARTED, "", hide(String.valueOf(e.getMessage()), command));
			}
			if (!result.ok()) {
				UpgraderMain.log(command + " failed (" + result.exit() + "): " + result.err().strip());
			}
			return result;
		}

		private static Result wait(Process process, Command command) {
			CompletableFuture<String> out = read(process.getInputStream());
			CompletableFuture<String> err = read(process.getErrorStream());
			int exit;
			try {
				if (process.waitFor(command.timeout().toMillis(), TimeUnit.MILLISECONDS)) {
					exit = process.exitValue();
				} else {
					kill(process);
					exit = TIMED_OUT;
				}
			} catch (InterruptedException e) {
				kill(process);
				Thread.currentThread().interrupt();
				exit = TIMED_OUT;
			}
			return new Result(exit, text(out), hide(text(err), command));
		}

		// docker 會另開外掛程式（compose），只停 docker 的話外掛會繼續跑
		private static void kill(Process process) {
			process.descendants().forEach(ProcessHandle::destroyForcibly);
			process.destroyForcibly();
		}

		private static CompletableFuture<String> read(InputStream stream) {
			CompletableFuture<String> text = new CompletableFuture<>();
			Thread thread = new Thread(() -> {
				try (stream) {
					byte[] kept = stream.readNBytes(MAX_OUTPUT);
					stream.transferTo(OutputStream.nullOutputStream());
					text.complete(new String(kept, StandardCharsets.UTF_8));
				} catch (IOException | UncheckedIOException e) {
					text.complete("");
				}
			}, "docker-cli-output");
			thread.setDaemon(true);
			thread.start();
			return text;
		}

		private static String text(CompletableFuture<String> output) {
			try {
				return output.get(5, TimeUnit.SECONDS);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
				return "";
			} catch (ExecutionException | TimeoutException e) {
				return "";
			}
		}

		private static String hide(String text, Command command) {
			for (String value : command.env().values()) {
				if (!value.isEmpty()) {
					text = text.replace(value, "***");
				}
			}
			return mask(text);
		}
	}
}
