package com.cym.upgrade;

import java.io.IOException;
import java.io.StringReader;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Properties;
import java.util.TreeSet;
import java.util.UUID;

import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** 依 Compose 標籤找自己專案的容器，不用固定容器名；要用到主機上的 Compose 檔時另起一次性容器。 */
public class ComposeCommand {
	static final String WEB = "nginxwebui";
	static final String POSTGRES = "postgres";
	/** 升版服務自己，最後才換。 */
	static final String SELF = "upgrader";
	/** 版本由 NGINX_WEBUI_VERSION 決定的服務。共用同一個映像名時，退回用的標籤以排前面的為準。 */
	static final List<String> VERSIONED = List.of(WEB, "keepalived", "crowdsec", SELF);

	/** jar 裡寫版號的檔。 */
	static final String VERSION_FILE = "META-INF/maven/com.cym/nginxWebUI/pom.properties";

	private static final String PROJECT = "com.docker.compose.project";
	private static final String SERVICE = "com.docker.compose.service";
	private static final String ONE_OFF = "com.docker.compose.oneoff";
	private static final String REVISION = "com.elf-express.nginxwebui.compose-revision";
	private static final String CONTAINER = "{\"id\":{{json .Id}},\"imageId\":{{json .Image}},\"image\":{{json .Config.Image}},\"labels\":{{json .Config.Labels}}}";
	private static final String STATE = "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}";
	private static final Duration PULL_LIMIT = Duration.ofMinutes(30);
	private static final Duration UP_LIMIT = Duration.ofMinutes(5);
	/** 停容器時給它自己結束的秒數。 */
	private static final int STOP_SECONDS = 60;
	private static final int SELF_HEALTHY_SECONDS = 180;
	// 換不成新版就換回舊版；後面的參數是 docker compose 整串
	private static final String REPLACE_SELF = "to=$1; from=$2; shift 2; NGINX_WEBUI_VERSION=\"$to\" \"$@\" || NGINX_WEBUI_VERSION=\"$from\" \"$@\"";

	private final DockerCli docker;
	private final String self;
	private final int revision;

	/**
	 * @param self     升版服務自己的容器（hostname）
	 * @param revision 已安裝的 Compose 檔版次，不明時是 0
	 */
	public ComposeCommand(DockerCli docker, String self, int revision) {
		this.docker = docker;
		this.self = self;
		this.revision = revision;
	}

	/** 容器當初是用哪些檔案起的；路徑都是主機上的絕對路徑。沒有指定 env 檔時 envFiles 是空的。 */
	public record ContainerLabels(String project, String workingDir, List<String> configFiles, List<String> envFiles) {
		static ContainerLabels of(JSONObject labels) throws IOException {
			ContainerLabels found = new ContainerLabels(labels.getStr(PROJECT), labels.getStr(PROJECT + ".working_dir"),
					paths(labels.getStr(PROJECT + ".config_files")), paths(labels.getStr(PROJECT + ".environment_file")));
			if (found.project == null || found.workingDir == null || found.configFiles.isEmpty()
					|| !found.folders().stream().allMatch(folder -> folder.startsWith("/"))) {
				throw new IOException("the container has no usable compose labels");
			}
			return found;
		}

		// 標籤用逗號分隔；絕對路徑一定以 / 開頭，所以路徑裡的逗號不會被切開
		private static List<String> paths(String label) {
			return label == null || label.isEmpty() ? List.of() : List.of(label.split(",(?=/)"));
		}

		/** 一次性容器要掛的資料夾；已在另一個資料夾底下的不重複掛。 */
		List<String> folders() {
			TreeSet<Path> all = new TreeSet<>();
			all.add(Path.of(workingDir));
			for (List<String> files : List.of(configFiles, envFiles)) {
				files.forEach(file -> all.add(Objects.requireNonNullElse(Path.of(file).getParent(), Path.of(""))));
			}
			return all.stream().filter(folder -> all.stream().noneMatch(other -> !other.equals(folder) && folder.startsWith(other))).map(Path::toString)
					.toList();
		}

		/** 手動 docker compose 時會讀的 env 檔。 */
		List<String> envTargets() {
			return envFiles.isEmpty() ? List.of(Path.of(workingDir, ".env").toString()) : envFiles;
		}
	}

	/** 執行中的容器；image 是 Compose 檔寫的映像，imageId 是實際在跑的那一個。 */
	record Running(String id, String imageId, String image, ContainerLabels labels) {
	}

	/** 自己所在的 Compose 專案，查不到回 null。 */
	public String project() {
		return line(docker.run("docker", "inspect", "--format", "{{index .Config.Labels \"" + PROJECT + "\"}}", self));
	}

	/** 專案裡正在執行的某個服務的容器 ID，沒有回 null。 */
	public String container(String service) {
		String project = project();
		return project == null ? null : container(project, service);
	}

	private String container(String project, String service) {
		return line(docker.run("docker", "ps", "-q", "--no-trunc", "--filter", "label=" + PROJECT + "=" + project, "--filter",
				"label=" + SERVICE + "=" + service, "--filter", "label=" + ONE_OFF + "=False"));
	}

	/** 正在執行、而且要跟著版號換的服務，照 {@link #VERSIONED} 的順序。 */
	Map<String, Running> running() throws IOException {
		String project = project();
		if (project == null) {
			throw new IOException("the upgrader has no compose project");
		}
		Map<String, Running> found = new LinkedHashMap<>();
		for (String service : VERSIONED) {
			String id = container(project, service);
			if (id == null) {
				continue;
			}
			try {
				JSONObject container = JSONUtil.parseObj(output("docker", "inspect", "--format", CONTAINER, id));
				found.put(service, new Running(container.getStr("id"), container.getStr("imageId"), container.getStr("image"),
						ContainerLabels.of(container.getJSONObject("labels"))));
			} catch (RuntimeException e) {
				throw new IOException("cannot read the container of " + service);
			}
		}
		if (!found.containsKey(WEB)) {
			throw new IOException("no running " + WEB + " container");
		}
		return found;
	}

	/** 執行中的 nginxwebui 容器內 jar 的版號；升版服務自己可能較舊，不能看自己的。查不到回 null。 */
	public String runningVersion() {
		String container = container(WEB);
		if (container == null) {
			UpgraderMain.log("no running " + WEB + " container in the compose project of this upgrader");
			return null;
		}
		DockerCli.Result result = docker.run("docker", "exec", container, "unzip", "-p", "/home/nginxWebUI.jar", VERSION_FILE);
		Properties properties = new Properties();
		try {
			properties.load(new StringReader(result.ok() ? result.out() : ""));
		} catch (IOException | IllegalArgumentException e) {
			return null;
		}
		return properties.getProperty("version");
	}

	/** 與 NginxUtils.isRun 相同的判斷，只是看容器裡的行程。 */
	boolean nginxRunning(String container) throws IOException {
		String processes = output("docker", "exec", container, "ps", "-o", "args");
		return processes.contains("nginx: master process") || processes.contains("nginx: worker process");
	}

	/** 容器的狀態，有 healthcheck 時後面接它的結果，例如 running healthy。 */
	String state(String container) throws IOException {
		return output("docker", "inspect", "--format", STATE, container).strip();
	}

	/** 在容器裡跑 nginx -t，參數與 nginxWebUI 啟動 nginx 時相同。 */
	boolean nginxAccepts(String container, BackupStore.Nginx nginx) {
		List<String> command = new ArrayList<>(List.of("docker", "exec", container, nginx.exe(), "-t", "-c", nginx.conf()));
		if (nginx.dir() != null) {
			command.addAll(List.of("-p", nginx.dir()));
		}
		return docker.run(DockerCli.Command.of(command)).ok();
	}

	/** 這個 nginxwebui 啟動時會不會重啟 nginx。在容器裡用它自己的 jar 與檔案判斷；問不到就當成會。 */
	boolean nginxRestarts(String container, BackupStore.Nginx nginx) {
		return !UpgraderMain.UNUSABLE.equals(line(docker.run("docker", "exec", container, "java", "-Xmx64m", "-cp", "/home/nginxWebUI.jar",
				UpgraderMain.class.getName(), UpgraderMain.CHECK_NGINX, nginx.exe(), nginx.conf(), Objects.requireNonNullElse(nginx.dir(), ""))));
	}

	/** postgres 還不能連線的原因，可以連線回 null。 */
	String databaseProblem() {
		String container = container(POSTGRES);
		if (container == null) {
			return POSTGRES + " is not running";
		}
		return docker.run("docker", "exec", container, "pg_isready", "-q").ok() ? null : POSTGRES + " does not accept connections";
	}

	/** 去掉版號與 digest 的映像名稱；registry 的連接埠要留著。 */
	static String repository(String image) throws IOException {
		if (image == null || image.isEmpty() || image.startsWith("sha256:")) {
			throw new IOException("the container was not started from a named image");
		}
		String name = image.split("@", 2)[0];
		int tag = name.lastIndexOf(':');
		return tag > name.lastIndexOf('/') ? name.substring(0, tag) : name;
	}

	void pull(String image) throws IOException {
		output(DockerCli.Command.of("docker", "pull", "--quiet", image).withTimeout(PULL_LIMIT));
	}

	void tag(String imageId, String image) throws IOException {
		output("docker", "tag", imageId, image);
	}

	/** 映像需要的 Compose 檔版次比已安裝的新，或讀不出來，就丟例外。 */
	void requireRevision(String image) throws IOException {
		String needed = output("docker", "image", "inspect", "--format", "{{index .Config.Labels \"" + REVISION + "\"}}", image).strip();
		if (!needed.matches("[0-9]{1,9}") || Integer.parseInt(needed) > revision) {
			throw new IOException("the new image needs compose file revision " + (needed.isEmpty() ? "(none)" : needed) + ", installed is " + revision);
		}
	}

	/** 確認換成這個版號後，該服務用的真的是這個映像，而不是 Compose 檔寫死的。點名服務才會算進未啟用的 profile。 */
	void requireImage(ContainerLabels labels, String service, String version, String image) throws IOException {
		DockerCli.Result result = run(labels, version, Duration.ofMinutes(2), "config", "--images", service);
		if (!result.ok() || result.out().lines().map(String::strip).noneMatch(image::equals)) {
			throw new IOException("the compose files do not use " + image + " for " + service);
		}
	}

	/** 停掉這些服務（升版服務與 postgres 除外）的每一個容器；已經停的不算錯。 */
	void stop(Collection<String> services) throws IOException {
		String project = project();
		if (project == null) {
			throw new IOException("the upgrader has no compose project");
		}
		List<String> command = new ArrayList<>(List.of("docker", "stop", "-t", String.valueOf(STOP_SECONDS)));
		int fixed = command.size();
		for (String service : services) {
			if (replaceable(service)) {
				output("docker", "ps", "-a", "-q", "--no-trunc", "--filter", "label=" + PROJECT + "=" + project, "--filter",
						"label=" + SERVICE + "=" + service, "--filter", "label=" + ONE_OFF + "=False").lines().map(String::strip)
						.filter(id -> !id.isEmpty()).forEach(command::add);
			}
		}
		int containers = command.size() - fixed;
		if (containers > 0) {
			output(DockerCli.Command.of(command).withTimeout(Duration.ofSeconds((2L + containers) * STOP_SECONDS)));
		}
	}

	/** 升版服務重啟時，之前起的一次性容器可能還在換容器；等它做完再接手。換自己的那個不能等，它在等的就是自己。 */
	void finishThrowaways() throws IOException {
		String project = project();
		if (project == null) {
			throw new IOException("the upgrader has no compose project");
		}
		for (String id : output("docker", "ps", "-q", "--no-trunc", "--filter", "name=^" + project + "-upgrade-[0-9a-f]{32}$").lines().toList()) {
			waitFor(id, UP_LIMIT);
		}
	}

	private static boolean replaceable(String service) {
		return !service.equals(SELF) && !service.equals(POSTGRES);
	}

	/** 換掉這些服務（升版服務與 postgres 除外）；由不同檔案起的容器各用自己的那一組，同一組一次換完。 */
	void replace(Map<String, ContainerLabels> services, String version) throws IOException {
		Map<ContainerLabels, List<String>> groups = new LinkedHashMap<>();
		services.forEach((service, labels) -> {
			if (replaceable(service)) {
				groups.computeIfAbsent(labels, key -> new ArrayList<>()).add(service);
			}
		});
		for (Map.Entry<ContainerLabels, List<String>> group : groups.entrySet()) {
			up(group.getKey(), group.getValue(), version);
		}
	}

	/** 只用本機已有的映像，不動沒點名的服務。 */
	public void up(ContainerLabels labels, List<String> services, String version) throws IOException {
		List<String> args = new ArrayList<>(List.of("up", "-d", "--no-deps", "--pull", "never"));
		args.addAll(services);
		if (!run(labels, version, UP_LIMIT, args.toArray(String[]::new)).ok()) {
			throw new IOException("docker compose up failed for " + String.join(", ", services));
		}
	}

	/**
	 * 在一次性容器裡改主機上的 env 檔，只有這時資料夾掛成可寫。容器的根目錄唯讀：
	 * env 檔是符號連結而且指到沒有掛進來的地方時會失敗，不會改到容器自己的檔案。
	 */
	void setVersion(ContainerLabels labels, String version) throws IOException {
		String name = throwawayName(labels);
		List<String> command = new ArrayList<>(List.of("docker", "run", "--rm", "--name", name, "--pull", "never", "--network", "none", "--read-only"));
		labels.folders().forEach(folder -> command.addAll(List.of("--mount", mount(folder))));
		command.addAll(List.of("--entrypoint", "java", ownImage(), "-Xmx64m", "-cp", "/home/nginxWebUI.jar", UpgraderMain.class.getName(),
				UpgraderMain.SET_ENV));
		command.addAll(labels.envTargets());
		command.add(version);
		if (!runThrowaway(name, command, Duration.ofMinutes(1)).ok()) {
			throw new IOException("the env file was not changed");
		}
	}

	/**
	 * 換掉升版服務自己：由獨立的一次性容器做，換不成新版就換回舊版。正常情況下等到一半自己就被停掉；
	 * 回得來表示自己沒有被換掉。
	 */
	void replaceSelf(ContainerLabels labels, String to, String from) throws IOException {
		String name = throwawayName(labels);
		List<String> command = new ArrayList<>(List.of("docker", "run", "--detach", "--rm", "--name", name));
		command.addAll(composeContainer(labels));
		command.addAll(List.of("sh", "-c", REPLACE_SELF, "sh", to, from));
		command.addAll(composeCli(labels));
		command.addAll(List.of("up", "-d", "--no-deps", "--pull", "never", "--wait", "--wait-timeout", String.valueOf(SELF_HEALTHY_SECONDS), SELF));
		if (!runThrowaway(name, command, Duration.ofMinutes(1)).ok()) {
			throw new IOException("the container that replaces the upgrader did not start");
		}
		waitFor(name, Duration.ofSeconds(4L * SELF_HEALTHY_SECONDS));
	}

	/** 等一次性容器結束；太久就刪掉。 */
	private void waitFor(String container, Duration limit) {
		DockerCli.Result result = docker.run(DockerCli.Command.of("docker", "wait", container).withTimeout(limit));
		if (result.exit() == DockerCli.TIMED_OUT) {
			remove(container);
		} else if (result.ok() && !"0".equals(line(result))) {
			UpgraderMain.log("the one-off container ended with " + line(result));
		}
	}

	private void remove(String container) {
		docker.run("docker", "rm", "--force", "--volumes", container);
	}

	/**
	 * 在一次性容器裡跑 docker compose。Compose 檔所在的資料夾唯讀掛在相同路徑；環境變數清空後只給版號（蓋過 env 檔），
	 * 否則映像內建的 TZ、LANG、JVM_XMX 會蓋掉使用者 env 檔裡的同名設定。
	 */
	DockerCli.Result run(ContainerLabels labels, String version, Duration limit, String... args) throws IOException {
		String name = throwawayName(labels);
		List<String> command = new ArrayList<>(List.of("docker", "run", "--rm", "--name", name));
		command.addAll(composeContainer(labels));
		command.add("NGINX_WEBUI_VERSION=" + version);
		command.addAll(composeCli(labels));
		command.addAll(List.of(args));
		return runThrowaway(name, command, limit);
	}

	/** docker run 從映像設定到清空環境變數為止，後面接要跑的指令。 */
	private List<String> composeContainer(ContainerLabels labels) throws IOException {
		List<String> command = new ArrayList<>(List.of("--pull", "never", "--network", "none", "-v", "/var/run/docker.sock:/var/run/docker.sock"));
		labels.folders().forEach(folder -> command.addAll(List.of("--mount", mount(folder) + ",readonly")));
		command.addAll(List.of("--workdir", labels.workingDir(), "--entrypoint", "env", ownImage(), "-i",
				"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "HOME=/root"));
		return command;
	}

	private static List<String> composeCli(ContainerLabels labels) {
		List<String> command = new ArrayList<>(
				List.of("docker", "compose", "--project-name", labels.project(), "--project-directory", labels.workingDir()));
		labels.envFiles().forEach(file -> command.addAll(List.of("--env-file", file)));
		labels.configFiles().forEach(file -> command.addAll(List.of("--file", file)));
		return command;
	}

	/** 逾時只停得掉本機的 docker 指令，容器還在跑，要另外刪。 */
	private DockerCli.Result runThrowaway(String name, List<String> command, Duration limit) {
		DockerCli.Result result = docker.run(DockerCli.Command.of(command).withTimeout(limit));
		if (result.exit() == DockerCli.TIMED_OUT) {
			remove(name);
		}
		return result;
	}

	private static String throwawayName(ContainerLabels labels) {
		return labels.project() + "-upgrade-" + UUID.randomUUID().toString().replace("-", "");
	}

	private String ownImage() throws IOException {
		return output("docker", "inspect", "--format", "{{.Image}}", self).strip();
	}

	private static String mount(String folder) {
		return "type=bind," + csv("source=" + folder) + "," + csv("target=" + folder);
	}

	// --mount 的值是 CSV
	private static String csv(String field) {
		return field.contains(",") || field.contains("\"") ? "\"" + field.replace("\"", "\"\"") + "\"" : field;
	}

	private String output(String... args) throws IOException {
		return output(DockerCli.Command.of(args));
	}

	/** 指令失敗就丟例外；原始錯誤已由 DockerCli 寫進日誌。 */
	private String output(DockerCli.Command command) throws IOException {
		DockerCli.Result result = docker.run(command);
		if (!result.ok()) {
			throw new IOException(command + " failed");
		}
		return result.out();
	}

	private static String line(DockerCli.Result result) {
		return result.ok() ? result.out().lines().map(String::strip).filter(text -> !text.isEmpty()).findFirst().orElse(null) : null;
	}
}
