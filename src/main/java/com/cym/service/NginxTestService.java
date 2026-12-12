package com.cym.service;

import java.util.concurrent.TimeUnit;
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

	/** nginx -t 的預設時限（秒）；三個校驗入口一致 */
	public static final long DEFAULT_TIMEOUT_SECONDS = 15;

	/** nginx -t 超過時限被停掉 */
	public static class NginxTimeoutException extends RuntimeException {
		public NginxTimeoutException(String cmd, long timeoutSeconds) {
			super("nginx -t timed out after " + timeoutSeconds + "s: " + cmd);
		}
	}

	/**
	 * 執行命令，回傳 stdout 與 stderr 合併的輸出；超過 timeoutSeconds 就強制停掉並丟 {@link NginxTimeoutException}。
	 * 輸出用背景執行緒邊跑邊讀：waitFor 後才讀，輸出超過 pipe buffer 時會互相卡死。
	 */
	public static String execWithTimeout(String cmd, long timeoutSeconds) throws InterruptedException {
		Process process = RuntimeUtil.exec(cmd);
		StringBuilder out = new StringBuilder();
		Thread reader = new Thread(() -> {
			try {
				out.append(IoUtil.readUtf8(process.getInputStream()));
			} catch (Exception ignored) {
			}
		});
		reader.setDaemon(true);
		reader.start();
		if (!process.waitFor(timeoutSeconds, TimeUnit.SECONDS)) {
			process.destroyForcibly();
			throw new NginxTimeoutException(cmd, timeoutSeconds);
		}
		reader.join(2000);
		return out.toString();
	}

	/** nginx -t 的時限（秒）；測試可調短 */
	long timeoutSeconds = DEFAULT_TIMEOUT_SECONDS;

	/** 執行命令並回傳輸出；測試可替換 */
	Function<String, String> exec = cmd -> {
		try {
			return execWithTimeout(cmd, timeoutSeconds);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new IllegalStateException("nginx -t interrupted", e);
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
			return new NginxTestResult(false, cmd, "", true);
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			output = String.valueOf(e.getMessage());
		}
		output = output == null ? "" : output;
		return new NginxTestResult(output.contains("test is successful"), cmd, output);
	}
}
