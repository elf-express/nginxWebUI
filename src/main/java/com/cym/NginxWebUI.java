package com.cym;

import java.io.File;
import java.lang.management.ManagementFactory;
import java.lang.management.RuntimeMXBean;
import java.util.ArrayList;
import java.util.List;

import org.noear.solon.Solon;
import org.noear.solon.SolonApp;
import org.noear.solon.annotation.SolonMain;
import org.noear.solon.scheduling.annotation.EnableScheduling;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.SerializedSessionStateFactory;
import com.cym.utils.JarUtil;
import com.cym.utils.SystemTool;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.thread.ThreadUtil;
import cn.hutool.core.util.RuntimeUtil;

@EnableScheduling
@SolonMain
public class NginxWebUI {
	static Logger logger = LoggerFactory.getLogger(NginxWebUI.class);

	public static void main(String[] args) {
		try {
			if (replacesOldVersion(args)) {
				// 尝试杀掉旧版本
				killSelf(args);

				// 删掉多余的jar
				removeJar();
			}
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
		}

		Solon.start(NginxWebUI.class, args, NginxWebUI::configure);
	}

	/** 要不要停掉執行中的舊版本、刪掉舊 jar：做完就結束的參數，以及與另一個實例並存時(E2E 另起的第二個 server)都不可以 */
	static boolean replacesOldVersion(String[] args) {
		if (args != null) {
			for (String arg : args) {
				if (arg.equals("--project.findPass=true") || arg.equals("--project.haRelease=true")
						|| arg.equals("--project.skipKillSelf=true")) {
					return false;
				}
			}
		}
		return true;
	}

	/** 外掛啟動前的初始化；測試也呼叫這裡，確認註冊有效 */
	public static void configure(SolonApp app) {
		app.chains().setSessionStateFactory(new SerializedSessionStateFactory());
	}

	public static void killSelf(String[] args) {
		RuntimeMXBean runtimeMXBean = ManagementFactory.getRuntimeMXBean();
		String myPid = runtimeMXBean.getName().split("@")[0];

		List<String> pids = getProcessId();
		for (String pid : pids) {
			if (!pid.equals(myPid)) {
				logger.info("杀掉旧进程:" + pid);
				if (SystemTool.isWindows()) {
					RuntimeUtil.exec("taskkill /F /PID " + pid);
					ThreadUtil.safeSleep(1000); // win下等待1秒,否则文件不会被释放
				} else if (SystemTool.isLinux()) {
					RuntimeUtil.exec("kill -9 " + pid);
				}
			}
		}

	}

	private static List<String> getProcessId() {
		List<String> pids = new ArrayList<>();

		if (SystemTool.isWindows()) {
			List<String> list;
			try {
				// Windows 7 ~ 10:wmic 內建可用
				list = RuntimeUtil.execForLines("wmic process where \"CommandLine like '%nginxWebUI%'\" get ProcessId,CommandLine");
			} catch (Exception e) {
				// Windows 11 22H2+ / LTSC 2024 起 wmic 已 deprecate,fallback 到 PowerShell Get-CimInstance
				logger.debug("wmic unavailable, fallback to PowerShell Get-CimInstance: {}", e.getMessage());
				list = RuntimeUtil.execForLines("powershell.exe", "-NoProfile", "-Command",
						"Get-CimInstance Win32_Process -Filter \"CommandLine LIKE '%nginxWebUI%'\" | ForEach-Object { \"$($_.CommandLine) $($_.ProcessId)\" }");
			}

			for (String line : list) {
				if (line.contains(".jar")) {
					String[] lines = line.split("\\s+");
					pids.add(lines[lines.length - 1]);
				}
			}
		} else {
			List<String> list = RuntimeUtil.execForLines("/bin/sh", "-c", "ps -ef | grep nginxWebUI");

			for (String line : list) {
				if (line.contains(".jar") && !line.contains("nginxWebUI-Website")) {
					String[] lines = line.split("\\s+");
					pids.add(lines[1]);
				}
			}
		}

		return pids;
	}

	private static void removeJar() {
		File[] list = new File(JarUtil.getCurrentFilePath()).getParentFile().listFiles();
		for (File file : list) {
			if (file.getName().startsWith("nginxWebUI") && file.getName().endsWith(".jar") && !file.getPath().equals(JarUtil.getCurrentFilePath())) {
				FileUtil.del(file);
				logger.info("删除旧文件:" + file);
			}
		}
	}

}
