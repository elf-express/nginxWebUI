package com.cym.service;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.TimeUnit;

/**
 * 執行外部指令並以 exit code 判定（E-485）；參數逐一傳給程序、不經 shell，標準錯誤併入輸出。
 * 輸出由一條具名的 daemon 執行緒讀取，最多保留 MAX_OUTPUT_BYTES，超過的部分讀掉不留。
 * 逾時或中斷時強制結束子行程與其後代、關閉輸出串流並等讀取執行緒結束，exitCode 為 -1。
 */
@FunctionalInterface
public interface CommandRunner {
	/** 讀取子行程輸出的執行緒名稱前綴 */
	String READER_THREAD_PREFIX = "command-output-";
	/** 保留的輸出上限（位元組） */
	int MAX_OUTPUT_BYTES = 1024 * 1024;
	/** 子行程結束或被結束後，等讀取執行緒收尾的時間 */
	long READER_JOIN_MS = 1_000L;

	record Result(int exitCode, String output) {
	}

	Result run(List<String> command, long timeoutMs) throws IOException;

	static CommandRunner system() {
		return (command, timeoutMs) -> run(new ProcessBuilder(command), timeoutMs);
	}

	static Result run(ProcessBuilder builder, long timeoutMs) throws IOException {
		Process process = builder.redirectErrorStream(true).start();
		ByteArrayOutputStream buffer = new ByteArrayOutputStream();
		InputStream in = process.getInputStream();
		Thread reader = new Thread(() -> drain(in, buffer), READER_THREAD_PREFIX + process.pid());
		reader.setDaemon(true);
		reader.start();
		try {
			if (!process.waitFor(timeoutMs, TimeUnit.MILLISECONDS)) {
				stop(process, in, reader);
				return new Result(-1, "timeout");
			}
			reader.join(READER_JOIN_MS);
			if (reader.isAlive()) {
				stop(process, in, reader);
			}
			return new Result(process.exitValue(), output(buffer));
		} catch (InterruptedException e) {
			stop(process, in, reader);
			Thread.currentThread().interrupt();
			return new Result(-1, "interrupted");
		}
	}

	/** 讀到串流結束或讀取失敗為止 */
	private static void drain(InputStream in, ByteArrayOutputStream buffer) {
		byte[] chunk = new byte[8192];
		try (in) {
			int n;
			while ((n = in.read(chunk)) >= 0) {
				synchronized (buffer) {
					int keep = Math.min(n, MAX_OUTPUT_BYTES - buffer.size());
					if (keep > 0) {
						buffer.write(chunk, 0, keep);
					}
				}
			}
		} catch (IOException e) {
			return;
		}
	}

	private static String output(ByteArrayOutputStream buffer) {
		synchronized (buffer) {
			return buffer.toString(StandardCharsets.UTF_8);
		}
	}

	/** 強制結束子行程與其後代、關閉輸出串流，再等讀取執行緒結束（不受呼叫端中斷影響） */
	private static void stop(Process process, InputStream in, Thread reader) {
		process.descendants().forEach(ProcessHandle::destroyForcibly);
		process.destroyForcibly();
		try {
			in.close();
		} catch (IOException e) {
			// 關閉失敗時不處理，接著等讀取執行緒
		}
		boolean interrupted = Thread.interrupted();
		try {
			reader.join(READER_JOIN_MS);
		} catch (InterruptedException e) {
			interrupted = true;
		} finally {
			if (interrupted) {
				Thread.currentThread().interrupt();
			}
		}
	}
}
