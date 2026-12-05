package com.cym.service;

import java.util.function.Function;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.HomeConfig;
import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.RuntimeUtil;
import cn.hutool.core.util.StrUtil;

/** 把設定寫到 {home}temp/ 再執行 nginx -t；temp 目錄共用，所以同一時間只跑一個 */
@Component
public class NginxTestService {
	private static final Logger logger = LoggerFactory.getLogger(NginxTestService.class);

	@Inject
	ConfService confService;
	@Inject
	HomeConfig homeConfig;

	/** 執行命令並回傳輸出；測試可替換 */
	Function<String, String> exec = cmd -> RuntimeUtil.execForStr(cmd);

	public synchronized NginxTestResult test(String nginxExe, String nginxDir, ConfPayload payload) {
		FileUtil.del(homeConfig.home + "temp");
		String fileTemp = homeConfig.home + "temp/nginx.conf";
		confService.replace(fileTemp, payload.nginxContent(), payload.subContent(), payload.subName(), false, null);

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
