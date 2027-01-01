package com.cym.upgrade;

import java.io.IOException;
import java.io.StringReader;
import java.util.Properties;

/** 依 Compose 標籤找自己專案的容器，不用固定容器名。 */
public class ComposeCommand {
	private static final String PROJECT = "com.docker.compose.project";
	private static final String SERVICE = "com.docker.compose.service";
	private static final String ONE_OFF = "com.docker.compose.oneoff";

	private final DockerCli docker;
	private final String self;

	/** @param self 升版服務自己的容器（hostname） */
	public ComposeCommand(DockerCli docker, String self) {
		this.docker = docker;
		this.self = self;
	}

	/** 自己所在的 Compose 專案，查不到回 null。 */
	public String project() {
		return line(docker.run("docker", "inspect", "--format", "{{index .Config.Labels \"" + PROJECT + "\"}}", self));
	}

	/** 專案裡正在執行的某個服務的容器 ID，沒有回 null。 */
	public String container(String service) {
		String project = project();
		return project == null ? null
				: line(docker.run("docker", "ps", "-q", "--no-trunc", "--filter", "label=" + PROJECT + "=" + project, "--filter",
						"label=" + SERVICE + "=" + service, "--filter", "label=" + ONE_OFF + "=False"));
	}

	/** 執行中的 nginxwebui 容器內 jar 的版號；升版服務自己可能較舊，不能看自己的。查不到回 null。 */
	public String runningVersion() {
		String container = container("nginxwebui");
		if (container == null) {
			return null;
		}
		DockerCli.Result result = docker.run("docker", "exec", container, "unzip", "-p", "/home/nginxWebUI.jar",
				"META-INF/maven/com.cym/nginxWebUI/pom.properties");
		Properties properties = new Properties();
		try {
			properties.load(new StringReader(result.ok() ? result.out() : ""));
		} catch (IOException | IllegalArgumentException e) {
			return null;
		}
		return properties.getProperty("version");
	}

	private static String line(DockerCli.Result result) {
		return result.ok() ? result.out().lines().map(String::strip).filter(text -> !text.isEmpty()).findFirst().orElse(null) : null;
	}
}
