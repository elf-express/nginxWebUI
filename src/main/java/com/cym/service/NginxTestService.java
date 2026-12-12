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

	/** 執行命令並回傳輸出；測試可替換 */
	Function<String, String> exec = cmd -> RuntimeUtil.execForStr(cmd);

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
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			output = String.valueOf(e.getMessage());
		}
		output = output == null ? "" : output;
		return new NginxTestResult(output.contains("test is successful"), cmd, output);
	}
}
