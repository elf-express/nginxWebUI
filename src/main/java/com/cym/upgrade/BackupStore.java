package com.cym.upgrade;

import java.io.IOException;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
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
import java.nio.file.attribute.FileAttribute;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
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
	/** 退回時放在設定資料夾裡的自己的資料夾；要在同一個資料卷才能改名。 */
	static final String OWN = ".nwui-upgrade-";
	private static final String RESTORED_DATABASE = "nwui_restored_";
	private static final String FAILED_DATABASE = "nwui_failed_";
	/** 資料庫與設定都還原好之後才有的檔。 */
	static final String RESTORED = "restored";
	static final long MARGIN = 2L << 30;
	private static final int SWAP_ATTEMPTS = 3;

	/** 在維護用的資料庫裡跑 SQL：$1 是 SQL，$2、$3 是還原用與失敗的資料庫名稱；名稱都由 psql 加引號（:"live"、:'live'）。 */
	static final String MAINTAIN = "live=\"${POSTGRES_DB:-${POSTGRES_USER:-postgres}}\"; other=postgres; [ \"$live\" != postgres ] || other=template1; "
			+ "printf '%s\\n' \"$1\" | psql -XAtq -w -v ON_ERROR_STOP=1 -v live=\"$live\" -v restored=\"$2\" -v failed=\"$3\" "
			+ "-U \"${POSTGRES_USER:-postgres}\" -d \"$other\"";
	/** 正式的、失敗的資料庫各有幾個。 */
	static final String DATABASES = "SELECT count(*) FILTER (WHERE datname = :'live') || ' ' || count(*) FILTER (WHERE datname = :'failed') FROM pg_database;";
	static final String DROP_RESTORED = "DROP DATABASE IF EXISTS :\"restored\" WITH (FORCE);";
	// 擁有者、編碼、locale 照原庫。locale 的欄位名稱各版不同，所以從 to_jsonb 取
	static final String CREATE_RESTORED = DROP_RESTORED + """

			SELECT format('CREATE DATABASE %I OWNER %I TEMPLATE template0 ENCODING %L LC_COLLATE %L LC_CTYPE %L TABLESPACE %I CONNECTION LIMIT %s',
				:'restored', pg_get_userbyid(d.datdba), pg_encoding_to_char(d.encoding), d.datcollate, d.datctype, t.spcname, d.datconnlimit)
				|| CASE j->>'datlocprovider'
					WHEN 'c' THEN ' LOCALE_PROVIDER libc'
					WHEN 'i' THEN format(' LOCALE_PROVIDER icu ICU_LOCALE %L', coalesce(j->>'datlocale', j->>'daticulocale'))
						|| coalesce(' ICU_RULES ' || quote_literal(nullif(j->>'daticurules', '')), '')
					WHEN 'b' THEN format(' LOCALE_PROVIDER builtin BUILTIN_LOCALE %L', j->>'datlocale')
					ELSE '' END
			FROM pg_database d JOIN pg_tablespace t ON t.oid = d.dattablespace, to_jsonb(d) j WHERE d.datname = :'live' \\gexec""";
	/** 兩個改名在同一個交易，任何時候都有正式的資料庫。 */
	static final String SWAP = """
			SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN (:'live', :'restored') AND pid <> pg_backend_pid();
			BEGIN;
			ALTER DATABASE :"live" RENAME TO :"failed";
			ALTER DATABASE :"restored" RENAME TO :"live";
			COMMIT;""";
	/** 還原到 $1。失敗時只印每個錯誤到第一個引號為止：後面可能是資料列的內容，不可寫進日誌。 */
	static final String RESTORE = "errors=$(pg_restore --exit-on-error -w -U \"${POSTGRES_USER:-postgres}\" -d \"$1\" 2>&1 >/dev/null) && exit 0; code=$?; "
			+ "printf '%s\\n' \"$errors\" | sed -n 's/^\\(pg_restore: error: [^\"]*\\).*/\\1/p' >&2; exit $code";
	static final String DROP_FAILED = "DROP DATABASE IF EXISTS :\"failed\" WITH (FORCE);";
	private static final Duration LIMIT = Duration.ofMinutes(30);
	private static final FileAttribute<Set<PosixFilePermission>> PRIVATE = PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------"));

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
				.filter(pair -> pair.length == 2 && !pair[1].isEmpty()).forEach(pair -> settings.putIfAbsent(pair[0], pair[1]));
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
		Path partial = Files.createTempDirectory(root, PARTIAL, PRIVATE);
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

	/**
	 * 解開設定 → 還原並互換資料庫 → 互換設定，所以任何一份備份壞掉時兩邊都沒動。每一步都可以中斷後重做：
	 * 做到哪裡看資料庫與資料夾的現況。換下來的都留著，由 {@link #removeReplaced} 刪。呼叫前用到它們的容器都要先停。
	 */
	void restore(String jobId) throws IOException {
		String key = key(jobId);
		unpackSettings(jobId, key);
		try {
			restoreDatabase(jobId, key);
		} catch (IOException e) {
			try {
				discardUnpacked(key);
			} catch (IOException left) {
				UpgraderMain.log("the unpacked settings were not removed: " + left);
			}
			throw e;
		}
		swapSettings(key);
		Path marker = folder(jobId).resolve(RESTORED);
		if (!Files.exists(marker)) {
			force(create(marker));
		}
	}

	/** 已經還原好；之後重做時不可再還原一次，否則會把舊版新寫的資料換掉。 */
	boolean restored(String jobId) throws IOException {
		return Files.exists(folder(jobId).resolve(RESTORED));
	}

	/** 先還原到另一個名稱，成功才和正式的互換；失敗時正式的資料庫完全沒動。 */
	private void restoreDatabase(String jobId, String key) throws IOException {
		if (databaseReplaced(key)) {
			return;
		}
		maintain(CREATE_RESTORED, key);
		try {
			output(DockerCli.Command.of("docker", "exec", "-i", postgres(), "sh", "-c", RESTORE, "sh", RESTORED_DATABASE + key)
					.withStdin(folder(jobId).resolve(DATABASE)).withTimeout(LIMIT));
		} catch (IOException e) {
			try {
				maintain(DROP_RESTORED, key);
			} catch (IOException left) {
				UpgraderMain.log("the unfinished database was not removed: " + left.getMessage());
			}
			throw e;
		}
		for (int attempt = 1;; attempt++) {
			try {
				maintain(SWAP, key);
				return;
			} catch (IOException e) {
				// 剛踢掉的連線可能又連回來；也可能已經換好，只是沒收到回應
				if (databaseReplaced(key)) {
					return;
				}
				if (attempt == SWAP_ATTEMPTS) {
					throw e;
				}
			}
		}
	}

	/** 失敗名已存在就是互換過了。正式的不見時什麼都不做，留給人處理。 */
	private boolean databaseReplaced(String key) throws IOException {
		return switch (maintain(DATABASES, key).strip()) {
			case "1 0" -> false;
			case "1 1" -> true;
			default -> throw new IOException("the database is missing");
		};
	}

	/** unpack（解壓中）→ new（完整的備份）。有 old 就表示 new 已經開始移進來，不可再解一次。 */
	private void unpackSettings(String jobId, String key) throws IOException {
		Path restored = own("new", key);
		if (exists(own("old", key)) || exists(restored)) {
			return;
		}
		Path unpacking = own("unpack", key);
		delete(unpacking);
		Files.createDirectory(unpacking, PRIVATE);
		try {
			output(DockerCli.Command.of("tar", "--numeric-owner", "-C", unpacking.toString(), "-xpf", folder(jobId).resolve(SETTINGS).toString())
					.withTimeout(LIMIT));
			// 改名後就當成完整的，內容要先寫到磁碟
			output(DockerCli.Command.of("sync", "-f", unpacking.toString()).withTimeout(LIMIT));
		} catch (IOException e) {
			delete(unpacking);
			throw e;
		}
		move(unpacking, restored);
	}

	/** 資料庫沒有還原成功，解開的設定用不到了。已經開始互換設定就不能刪；先改名，刪到一半中斷時才不會被當成完整的。 */
	private void discardUnpacked(String key) throws IOException {
		Path restored = own("new", key);
		if (!exists(restored) || exists(own("move", key)) || exists(own("old", key))) {
			return;
		}
		Path unpacking = own("unpack", key);
		move(restored, unpacking);
		delete(unpacking);
	}

	/**
	 * 最上層逐項改名：現有的全移到 move → 改名成 old → new 的全移進來。
	 * 有 old 就表示留在原處的已經是還原的，不會再移走。
	 */
	private void swapSettings(String key) throws IOException {
		Path restored = own("new", key);
		Path old = own("old", key);
		if (!exists(old)) {
			Path moving = own("move", key);
			if (!exists(moving)) {
				Files.createDirectory(moving, PRIVATE);
			}
			for (Path file : settings()) {
				moveAside(file, moving);
			}
			move(moving, old);
		}
		if (exists(restored)) {
			for (Path file : children(restored)) {
				Path target = home.resolve(file.getFileName());
				if (exists(target)) {
					moveAside(target, old);
				}
				move(file, target);
			}
			Files.delete(restored);
		}
	}

	/** 中斷期間有人起了容器時，同名的可能又被建出來。 */
	private void moveAside(Path file, Path folder) throws IOException {
		Path target = folder.resolve(file.getFileName());
		move(file, exists(target) ? folder.resolve(OWN + UUID.randomUUID()) : target);
	}

	/** 退回後確認正常才呼叫：刪掉換下來的資料庫與設定。一個刪不掉不影響另一個，只寫日誌。 */
	void removeReplaced(String jobId) throws IOException {
		String key = key(jobId);
		try {
			maintain(DROP_FAILED, key);
		} catch (IOException | RuntimeException e) {
			UpgraderMain.log("the replaced database was not removed: " + FAILED_DATABASE + key + ": " + e);
		}
		Path old = own("old", key);
		try {
			delete(old);
		} catch (IOException | RuntimeException e) {
			UpgraderMain.log("the replaced settings were not removed: " + old + ": " + e);
		}
	}

	private Path own(String step, String key) {
		return home.resolve(OWN + step + "-" + key);
	}

	/**
	 * 還原時用的資料庫與資料夾名稱的結尾。同一份備份每次都一樣，重做時才找得到；編號可能重用，
	 * 所以加上備份的時間，才不會把別次留下的當成自己的。雜湊後長度固定，不超過 PostgreSQL 的 63 位元組。
	 */
	private String key(String jobId) throws IOException {
		Long createdAt = read(folder(jobId)).getLong("createdAt");
		if (createdAt == null) {
			throw new IOException("invalid backup context");
		}
		try {
			byte[] hash = MessageDigest.getInstance("SHA-256").digest((jobId + " " + createdAt).getBytes(StandardCharsets.UTF_8));
			return HexFormat.of().formatHex(hash, 0, 16);
		} catch (NoSuchAlgorithmException e) {
			throw new IllegalStateException(e);
		}
	}

	private String maintain(String sql, String key) throws IOException {
		// 建立與刪除資料庫可能要等 checkpoint
		return output(inPostgres(MAINTAIN, sql, RESTORED_DATABASE + key, FAILED_DATABASE + key).withTimeout(LIMIT));
	}

	private static boolean exists(Path file) {
		return Files.exists(file, LinkOption.NOFOLLOW_LINKS);
	}

	private static List<Path> children(Path folder) throws IOException {
		List<Path> found = new ArrayList<>();
		try (DirectoryStream<Path> files = Files.newDirectoryStream(folder)) {
			files.forEach(found::add);
		}
		return found;
	}

	/** 同一個資料卷裡改名。 */
	void move(Path from, Path to) throws IOException {
		Files.move(from, to, StandardCopyOption.ATOMIC_MOVE);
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
		return children(home).stream().filter(file -> {
			String name = file.getFileName().toString();
			return !SKIPPED.contains(name) && !name.startsWith(OWN);
		}).toList();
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
	void delete(Path folder) throws IOException {
		if (!exists(folder)) {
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
