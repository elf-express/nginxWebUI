package com.cym.utils;

import java.io.IOException;
import java.util.List;

import com.cym.service.CommandRunner;
import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

@Component
public class TimeExeUtils {
	@Inject
	MessageUtils m;

	public String execCMD(List<String> cmd, String[] envs, long timeout) {
		try {
			CommandRunner.Result result = CommandRunner.run(processBuilder(cmd, envs), timeout);
			if (result.exitCode() == -1 && "timeout".equals(result.output())) return m.get("certStr.timeout");
			if (result.exitCode() == 0) return result.output();
			return "";
		} catch (IOException e) {
			throw new IllegalStateException("Cannot start certificate process");
		}
	}

	static ProcessBuilder processBuilder(List<String> cmd, String[] envs) {
		ProcessBuilder builder = new ProcessBuilder(cmd);
		for (String env : envs) {
			String[] entry = env.split("=", 2);
			builder.environment().put(entry[0], entry[1]);
		}
		return builder;
	}
}
