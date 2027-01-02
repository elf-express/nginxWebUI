package com.cym.upgrade;

import java.io.IOException;
import java.nio.channels.FileChannel;
import java.nio.file.DirectoryStream;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.LongSupplier;

import com.cym.upgrade.ComposeCommand.ContainerLabels;

import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/**
 * 升版前的備份，一個作業一個資料夾：資料庫、設定，和更換、退回要用的 context.json。
 * 先寫在暫存資料夾，全部成功才改成正式名稱，所以看得到的一定是完整的。
 */
public class BackupStore {
	static final String DATABASE = "database.dump";
	static final String SETTINGS = "settings.tar";
	static final String CONTEXT = "context.json";
	/** 作業編號不會有句點，所以不會撞名。 */
	static final String PARTIAL = ".partial-";
	/** 設定資料夾最上層不備份的：節點授權與主備狀態、日誌、CrowdSec 規則。 */
	static final Set<String> SKIPPED = Set.of("ha", "log", "crowdsec-waf");
	static final long MARGIN = 2L << 30;
	private static final Duration LIMIT = Duration.ofMinutes(30);

	private final Path root;
	private final Path home;
	private final DockerCli docker;
	private final ComposeCommand compose;
	private final LongSupplier freeSpace;
	private final Clock clock;

	/**
	 * @param root      放備份的資料夾，只有升版服務掛得到
	 * @param home      nginxWebUI 的設定資料夾
	 * @param freeSpace root 所在磁碟的可用位元組
	 */
	public BackupStore(Path root, Path home, DockerCli docker, ComposeCommand compose, LongSupplier freeSpace, Clock clock) {
		this.root = root;
		this.home = home;
		this.docker = docker;
		this.compose = compose;
		this.freeSpace = freeSpace;
		this.clock = clock;
	}

	/** 升版前在執行的服務；image 是退回用的舊映像（映像名:舊版號）。 */
	record Service(String image, ContainerLabels labels) {
	}

	/** 升版前的 nginx；dir 沒設定時是 null。 */
	record Nginx(boolean running, String exe, String conf, String dir) {
	}

	/** 更換與退回要用的資料，只信這一份，不信 progress.json。services 含 upgrader，不含 postgres。 */
	record Context(String from, String to, Map<String, Service> services, Nginx nginx) {
	}

	long freeSpace() {
		return freeSpace.getAsLong();
	}

	/** 準備要用的空間：2 GiB 加資料庫與設定大小的兩倍。 */
	long requiredSpace() throws IOException {
		try {
			return MARGIN + 2 * (Long.parseLong(query("SELECT pg_database_size(current_database())").strip()) + settingsSize());
		} catch (NumberFormatException e) {
			throw new IOException("cannot read the database size");
		}
	}

	/** nginxWebUI 啟動 nginx 用的設定；沒有值時與 InitConfig 的預設相同。 */
	Nginx nginx(boolean running) throws IOException {
		Map<String, String> settings = new LinkedHashMap<>();
		query("SELECT key || '=' || value FROM setting WHERE key IN ('nginxPath', 'nginxExe', 'nginxDir')").lines().map(line -> line.split("=", 2))
				.filter(pair -> pair.length == 2 && !pair[1].isBlank()).forEach(pair -> settings.putIfAbsent(pair[0], pair[1].strip()));
		return new Nginx(running, settings.getOrDefault("nginxExe", "nginx"), settings.getOrDefault("nginxPath", "/home/nginxWebUI/nginx.conf"),
				settings.get("nginxDir"));
	}

	/** 做一份完整的備份並回它的資料夾；失敗就丟例外，不留下任何東西，也不動既有的備份。 */
	public Path create(String jobId, Context context) throws IOException {
		Path backup = folder(jobId);
		if (Files.exists(backup, LinkOption.NOFOLLOW_LINKS)) {
			throw new IOException("there is already a backup for this job");
		}
		// 時鐘倒退時也要比既有的新，否則 prune 會刪到剛做好的這份
		long createdAt = Math.max(clock.millis(), complete().stream().mapToLong(Backup::createdAt).max().orElse(0) + 1);
		Path partial = Files.createTempDirectory(root, PARTIAL, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
		try {
			Path database = partial.resolve(DATABASE);
			save(database, inPostgres("exec pg_dump -Fc -w -U \"${POSTGRES_USER:-postgres}\" -d \"${POSTGRES_DB:-${POSTGRES_USER:-postgres}}\""));
			output(DockerCli.Command.of("docker", "exec", "-i", postgres(), "pg_restore", "-l").withStdin(database).withTimeout(LIMIT));
			List<String> tar = new ArrayList<>(List.of("tar", "-C", home.toString(), "-cf", "-"));
			settings().forEach(file -> tar.add("./" + file.getFileName()));
			save(partial.resolve(SETTINGS), DockerCli.Command.of(tar));
			Path description = create(partial.resolve(CONTEXT));
			Files.writeString(description, json(context).set("jobId", jobId).set("createdAt", createdAt).toString());
			force(description);
			Files.move(partial, backup, StandardCopyOption.ATOMIC_MOVE);
			return backup;
		} finally {
			try {
				delete(partial);
			} catch (IOException | RuntimeException e) {
				// 不能蓋掉備份失敗的原因；下次啟動會再清
				UpgraderMain.log("an unfinished backup was not removed: " + e);
			}
		}
	}

	/** 只留最新的幾份。只算、只刪完整的備份，其他東西不碰。 */
	public void prune(int keep) throws IOException {
		List<Backup> all = complete();
		all.sort(Comparator.comparingLong(Backup::createdAt).reversed());
		for (Backup old : all.subList(Math.min(keep, all.size()), all.size())) {
			// 先改名，刪到一半中斷時才不會被當成完整的備份；上次中斷可能留下同名的，所以每次不同
			Path removed = root.resolve(PARTIAL + old.folder().getFileName() + "-" + UUID.randomUUID());
			Files.move(old.folder(), removed, StandardCopyOption.ATOMIC_MOVE);
			delete(removed);
		}
	}

	/** 某個作業的備份資料夾，由編號算出。 */
	Path folder(String jobId) throws IOException {
		if (jobId == null || !UpgradeRequest.JOB_ID.matcher(jobId).matches()) {
			throw new IOException("unexpected job id");
		}
		return root.resolve(jobId);
	}

	Context context(String jobId) throws IOException {
		JSONObject json = read(folder(jobId));
		try {
			Map<String, Service> services = new LinkedHashMap<>();
			for (Map.Entry<String, Object> entry : json.getJSONObject("services")) {
				JSONObject service = (JSONObject) entry.getValue();
				JSONObject labels = service.getJSONObject("labels");
				services.put(entry.getKey(), new Service(service.getStr("image"), new ContainerLabels(labels.getStr("project"), labels.getStr("workingDir"),
						labels.getJSONArray("configFiles").toList(String.class), labels.getJSONArray("envFiles").toList(String.class))));
			}
			JSONObject nginx = json.getJSONObject("nginx");
			return new Context(json.getStr("from"), json.getStr("to"), services,
					new Nginx(nginx.getBool("running"), nginx.getStr("exe"), nginx.getStr("conf"), nginx.getStr("dir")));
		} catch (RuntimeException e) {
			throw new IOException("invalid backup context", e);
		}
	}

	/** 啟動時清掉上次做到一半的。 */
	void removePartial() throws IOException {
		try (DirectoryStream<Path> leftovers = Files.newDirectoryStream(root, PARTIAL + "*")) {
			for (Path leftover : leftovers) {
				delete(leftover);
			}
		}
	}

	private record Backup(Path folder, long createdAt) {
	}

	private List<Backup> complete() throws IOException {
		List<Backup> found = new ArrayList<>();
		try (DirectoryStream<Path> folders = Files.newDirectoryStream(root)) {
			for (Path folder : folders) {
				String jobId = folder.getFileName().toString();
				if (!UpgradeRequest.JOB_ID.matcher(jobId).matches() || !Files.isDirectory(folder, LinkOption.NOFOLLOW_LINKS)
						|| !Files.isRegularFile(folder.resolve(DATABASE)) || !Files.isRegularFile(folder.resolve(SETTINGS))) {
					continue;
				}
				try {
					JSONObject json = read(folder);
					if (jobId.equals(json.getStr("jobId")) && json.getLong("createdAt") != null) {
						found.add(new Backup(folder, json.getLong("createdAt")));
					}
				} catch (IOException e) {
					UpgraderMain.log("ignored an incomplete backup: " + jobId);
				}
			}
		}
		return found;
	}

	private static JSONObject read(Path folder) throws IOException {
		try {
			return JSONUtil.parseObj(Files.readString(folder.resolve(CONTEXT)));
		} catch (RuntimeException e) {
			throw new IOException("invalid backup context", e);
		}
	}

	private static JSONObject json(Context context) {
		JSONObject services = new JSONObject();
		context.services().forEach((name, service) -> services.set(name, new JSONObject().set("image", service.image()).set("labels",
				new JSONObject().set("project", service.labels().project()).set("workingDir", service.labels().workingDir())
						.set("configFiles", service.labels().configFiles()).set("envFiles", service.labels().envFiles()))));
		Nginx nginx = context.nginx();
		return new JSONObject().set("from", context.from()).set("to", context.to()).set("services", services).set("nginx",
				new JSONObject().set("running", nginx.running()).set("exe", nginx.exe()).set("conf", nginx.conf()).set("dir", nginx.dir()));
	}

	private List<Path> settings() throws IOException {
		List<Path> kept = new ArrayList<>();
		try (DirectoryStream<Path> files = Files.newDirectoryStream(home, file -> !SKIPPED.contains(file.getFileName().toString()))) {
			files.forEach(kept::add);
		}
		return kept;
	}

	private long settingsSize() throws IOException {
		long[] size = { 0 };
		for (Path kept : settings()) {
			Files.walkFileTree(kept, new SimpleFileVisitor<>() {
				@Override
				public FileVisitResult visitFile(Path file, BasicFileAttributes attributes) {
					size[0] += attributes.size();
					return FileVisitResult.CONTINUE;
				}

				@Override
				public FileVisitResult visitFileFailed(Path file, IOException e) throws IOException {
					// nginxWebUI 還在執行，檔案可能剛好被刪掉
					if (e instanceof NoSuchFileException) {
						return FileVisitResult.CONTINUE;
					}
					throw e;
				}
			});
		}
		return size[0];
	}

	private String postgres() throws IOException {
		String container = compose.container(ComposeCommand.POSTGRES);
		if (container == null) {
			throw new IOException("no running " + ComposeCommand.POSTGRES + " container");
		}
		return container;
	}

	/** 在 postgres 容器裡跑；資料庫與帳號由容器自己的環境變數展開，值從位置參數進去。 */
	private DockerCli.Command inPostgres(String script, String... args) throws IOException {
		List<String> command = new ArrayList<>(List.of("docker", "exec", postgres(), "sh", "-c", script, "sh"));
		command.addAll(List.of(args));
		return DockerCli.Command.of(command);
	}

	private String query(String sql) throws IOException {
		return output(inPostgres("exec psql -XAt -w -U \"${POSTGRES_USER:-postgres}\" -d \"${POSTGRES_DB:-${POSTGRES_USER:-postgres}}\" -c \"$1\"", sql));
	}

	private String output(DockerCli.Command command) throws IOException {
		DockerCli.Result result = docker.run(command);
		if (!result.ok()) {
			throw new IOException(command + " failed");
		}
		return result.out();
	}

	private void save(Path file, DockerCli.Command command) throws IOException {
		output(command.withStdout(create(file)).withTimeout(LIMIT));
		if (Files.size(file) == 0) {
			throw new IOException(file.getFileName() + " is empty");
		}
		force(file);
	}

	private static Path create(Path file) throws IOException {
		return Files.createFile(file, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
	}

	private static void force(Path file) throws IOException {
		try (FileChannel channel = FileChannel.open(file, StandardOpenOption.WRITE)) {
			channel.force(true);
		}
	}

	/** 刪掉自己的資料夾，不跟隨符號連結；不存在就算了。 */
	private static void delete(Path folder) throws IOException {
		if (!Files.exists(folder, LinkOption.NOFOLLOW_LINKS)) {
			return;
		}
		Files.walkFileTree(folder, new SimpleFileVisitor<>() {
			@Override
			public FileVisitResult visitFile(Path file, BasicFileAttributes attributes) throws IOException {
				Files.delete(file);
				return FileVisitResult.CONTINUE;
			}

			@Override
			public FileVisitResult postVisitDirectory(Path done, IOException e) throws IOException {
				if (e != null) {
					throw e;
				}
				Files.delete(done);
				return FileVisitResult.CONTINUE;
			}
		});
	}
}
