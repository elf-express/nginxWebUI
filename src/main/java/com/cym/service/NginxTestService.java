package com.cym.service;

import java.io.IOException;
import java.io.InputStreamReader;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Function;
import java.util.function.Supplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.HomeConfig;
import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;

import cn.hutool.core.io.IoUtil;
import cn.hutool.core.util.RuntimeUtil;
import cn.hutool.core.util.StrUtil;

/**
 * 把設定寫到 {home}temp/ 再執行 nginx -t；temp 目錄共用，所以同一時間只跑一個。
 * E-538：所有寫 temp 再跑 nginx -t 的入口（本類別、ConfService.precheckConf、ConfController.checkBase）
 * 都要包在 {@link #withTempLock}，鎖住「寫入＋執行」整段。
 * 鎖的順序：先做完 buildConf（ConfService 的 synchronized），才取這把鎖；鎖內不得呼叫 buildConf。
 */
@Component
public class NginxTestService {
	private static final Logger logger = LoggerFactory.getLogger(NginxTestService.class);

	@Inject
	ConfService confService;
	@Inject
	HomeConfig homeConfig;

	private static final ReentrantLock TEMP_LOCK = new ReentrantLock();

	/** 在共用的 temp 鎖內執行：寫 temp/ 與執行 nginx -t 要一起放進來 */
	public static <T> T withTempLock(Supplier<T> action) {
		TEMP_LOCK.lock();
		try {
			return action.get();
		} finally {
			TEMP_LOCK.unlock();
		}
	}

	/** 同 {@link #withTempLock}，但最多等 timeoutSeconds 秒；等不到就回 onTimeout 的結果，不動 temp */
	public static <T> T tryWithTempLock(long timeoutSeconds, Supplier<T> action, Supplier<T> onTimeout) {
		try {
			if (!TEMP_LOCK.tryLock(timeoutSeconds, TimeUnit.SECONDS)) {
				return onTimeout.get();
			}
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			return onTimeout.get();
		}
		try {
			return action.get();
		} finally {
			TEMP_LOCK.unlock();
		}
	}

	/** check／checkBase 的 nginx -t 預設時限（秒）：DNS 不通時 nginx -t 解析 upstream 可能要幾十秒 */
	public static final long DEFAULT_TIMEOUT_SECONDS = 60;
	/** 存檔預檢的時限（秒）：預檢逾時只是 SKIPPED，不擋存檔，所以短一點 */
	public static final long PRECHECK_TIMEOUT_SECONDS = 15;
	/** 系統屬性：覆寫 nginx -t 時限（秒），預檢取它與 15 秒較小者；E2E 用它縮短 */
	public static final String TIMEOUT_PROPERTY = "nginxwebui.nginxTestTimeoutSeconds";

	public static long checkTimeoutSeconds() {
		String v = System.getProperty(TIMEOUT_PROPERTY);
		if (StrUtil.isNotBlank(v)) {
			try {
				long n = Long.parseLong(v.trim());
				if (n > 0) {
					return n;
				}
			} catch (NumberFormatException ignored) {
			}
			logger.warn("{}={} 不是正整數，改用預設 {}s", TIMEOUT_PROPERTY, v, DEFAULT_TIMEOUT_SECONDS);
		}
		return DEFAULT_TIMEOUT_SECONDS;
	}

	public static long precheckTimeoutSeconds() {
		return Math.min(PRECHECK_TIMEOUT_SECONDS, checkTimeoutSeconds());
	}

	/** nginx -t 沒在時限內跑完（逾時或被中斷），設定沒有被驗證；partialOutput 是停掉前已讀到的輸出 */
	public static class NginxTimeoutException extends RuntimeException {
		private final String partialOutput;

		public NginxTimeoutException(String cmd, long timeoutSeconds, String partialOutput) {
			this("nginx -t timed out after " + timeoutSeconds + "s: " + cmd, partialOutput);
		}

		public NginxTimeoutException(String message, String partialOutput) {
			super(message);
			this.partialOutput = partialOutput == null ? "" : partialOutput;
		}

		public String partialOutput() {
			return partialOutput;
		}
	}

	/**
	 * 執行命令，回傳 stdout 與 stderr 合併的輸出；超過 timeoutSeconds 就停掉程序與子程序，丟 {@link NginxTimeoutException}。
	 * 輸出用背景執行緒邊跑邊讀：waitFor 後才讀，輸出超過 pipe buffer 時會互相卡死。
	 * 程序結束後最多再等剩下的時限（至少 2 秒）讀完輸出；還讀不完（子程序握著 pipe）或讀取出錯也算未驗證。
	 * 限制：主程序已結束時，留下的孤兒子程序不在 descendants() 裡，殺不到；真實 nginx -t 不會留背景程序。
	 */
	public static String execWithTimeout(String cmd, long timeoutSeconds) throws InterruptedException {
		long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(timeoutSeconds);
		Process process = RuntimeUtil.exec(cmd);
		StringBuffer out = new StringBuffer();
		AtomicReference<IOException> readError = new AtomicReference<>();
		Thread reader = new Thread(() -> {
			try (Reader in = new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8)) {
				char[] buf = new char[4096];
				int n;
				while ((n = in.read(buf)) != -1) {
					out.append(buf, 0, n);
				}
			} catch (IOException e) {
				readError.set(e);
			}
		}, "nginx-test-output");
		reader.setDaemon(true);
		reader.start();
		try {
			if (!process.waitFor(timeoutSeconds, TimeUnit.SECONDS)) {
				destroyTree(process);
				reader.join(1000);
				throw new NginxTimeoutException(cmd, timeoutSeconds, out.toString());
			}
			long remainingMs = Math.max(2000, TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime()));
			reader.join(remainingMs);
			if (reader.isAlive()) {
				throw new NginxTimeoutException(cmd, timeoutSeconds, out.toString());
			}
			if (readError.get() != null) {
				// 讀不到輸出＝沒驗證完，和逾時一樣回「未驗證」，不當成語法錯誤
				throw new NginxTimeoutException("nginx -t output read failed: " + readError.get().getMessage() + ": " + cmd, out.toString());
			}
			return out.toString();
		} finally {
			destroyTree(process);
			IoUtil.close(process.getOutputStream());
			IoUtil.close(process.getErrorStream());
		}
	}

	/** 先停子程序再停本身；程序已結束時什麼都不做 */
	private static void destroyTree(Process process) {
		try {
			process.descendants().forEach(ProcessHandle::destroyForcibly);
		} catch (Exception ignored) {
		}
		process.destroyForcibly();
	}

	/** nginx -t 的時限（秒）；測試可調短 */
	long timeoutSeconds = checkTimeoutSeconds();

	/** 執行命令並回傳輸出；測試可替換 */
	Function<String, String> exec = cmd -> {
		try {
			return execWithTimeout(cmd, timeoutSeconds);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new NginxTimeoutException("nginx -t interrupted: " + cmd, "");
		}
	};

	public NginxTestResult test(String nginxExe, String nginxDir, ConfPayload payload) {
		return withTempLock(() -> testLocked(nginxExe, nginxDir, payload));
	}

	private NginxTestResult testLocked(String nginxExe, String nginxDir, ConfPayload payload) {
		String fileTemp = confService.writeTempConf(homeConfig.home, payload.nginxContent(), payload.subContent(), payload.subName());

		String cmd = nginxExe + " -t -c " + fileTemp;
		if (StrUtil.isNotEmpty(nginxDir)) {
			cmd += " -p " + nginxDir;
		}
		String output;
		try {
			output = exec.apply(cmd);
		} catch (NginxTimeoutException e) {
			logger.warn(e.getMessage());
			return new NginxTestResult(false, cmd, e.partialOutput(), true);
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			output = String.valueOf(e.getMessage());
		}
		output = output == null ? "" : output;
		return new NginxTestResult(output.contains("test is successful"), cmd, output);
	}
}
