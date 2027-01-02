package com.cym.upgrade;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.net.ProtocolException;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Properties;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import com.cym.config.VersionConfig;
import com.cym.utils.GithubReleaseFetcher;
import com.cym.utils.NginxPathGuard;

import cn.hutool.core.io.FileUtil;

/** upgrader 容器的入口。不帶參數是服務，只聽 Unix socket；health 給 healthcheck 用；set-env 在一次性容器裡改 .env，check-nginx 在 nginxwebui 容器裡跑。 */
public final class UpgraderMain {
	/** set-env &lt;env 檔&gt;... &lt;版號&gt; */
	static final String SET_ENV = "set-env";
	/** check-nginx &lt;執行檔&gt; &lt;設定檔&gt; &lt;資料夾，沒有是空字串&gt; */
	static final String CHECK_NGINX = "check-nginx";
	static final String UNUSABLE = "unusable";
	private static final Duration READ_TIMEOUT = Duration.ofSeconds(5);
	private static final Duration EXPIRY_CHECK = Duration.ofSeconds(30);
	private static final Path BACKUP = Path.of("/backup");
	private static final Path HOME = Path.of("/home/nginxWebUI");
	private static final Duration HEALTH_TIMEOUT = Duration.ofSeconds(5);

	private UpgraderMain() {
	}

	public static void main(String[] args) throws IOException {
		int exit = run(args, UpgradeClient.DIR);
		if (exit != 0) {
			System.exit(exit);
		}
	}

	static int run(String[] args, Path dir) throws IOException {
		if (args.length == 0) {
			UpgradeJob job = job(dir);
			Executors.newSingleThreadScheduledExecutor(daemon("upgrade-timer")).scheduleWithFixedDelay(() -> expire(job), EXPIRY_CHECK.toSeconds(),
					EXPIRY_CHECK.toSeconds(), TimeUnit.SECONDS);
			try (Server server = new Server(dir, job, READ_TIMEOUT)) {
				log("listening");
				resume(job);
				server.serve();
			}
			return 0;
		}
		if (args.length == 1 && args[0].equals("health")) {
			return healthy(dir) ? 0 : 1;
		}
		if (args.length > 2 && args[0].equals(SET_ENV)) {
			return setEnv(Arrays.asList(args).subList(1, args.length - 1), args[args.length - 1]) ? 0 : 1;
		}
		if (args.length == 4 && args[0].equals(CHECK_NGINX)) {
			System.out.println(nginxUsable(args[1], args[2], args[3]) ? "usable" : UNUSABLE);
			return 0;
		}
		log("unknown arguments");
		return 2;
	}

	private static UpgradeJob job(Path dir) throws IOException {
		DockerCli docker = DockerCli.system();
		String url = System.getenv("NWU_RELEASE_URL");
		String releaseUrl = url == null || url.isBlank() ? VersionConfig.LATEST_URL : url;
		ComposeCommand compose = new ComposeCommand(docker, System.getenv().getOrDefault("HOSTNAME", ""), installedRevision());
		BackupStore backups = new BackupStore(BACKUP, HOME, docker, compose, BACKUP.toFile()::getUsableSpace, Clock.systemUTC());
		try {
			UpgradeProgress.removeTemporary(dir);
			backups.removePartial();
		} catch (IOException | DirectoryIteratorException e) {
			log("leftovers were not removed: " + e);
		}
		ExecutorService worker = Executors.newSingleThreadExecutor(daemon("upgrade-job"));
		HealthCheck health = new HealthCheck(compose, backups, Clock.systemUTC(), time -> Thread.sleep(time.toMillis()));
		return new UpgradeJob(dir, compose, backups, health, compose::runningVersion, UpgraderMain::ownVersion,
				() -> GithubReleaseFetcher.fetch(releaseUrl), Clock.systemUTC(), worker);
	}

	/** Compose 檔寫的版次；沒有或看不懂當成 0，任何新映像都會要求先更新 Compose 檔。 */
	private static int installedRevision() {
		String revision = System.getenv().getOrDefault("NWU_COMPOSE_REVISION", "");
		return revision.matches("[0-9]{1,9}") ? Integer.parseInt(revision) : 0;
	}

	private static boolean setEnv(List<String> files, String version) {
		try {
			EnvFile.setVersion(files.stream().map(Path::of).toList(), version);
			return true;
		} catch (IOException | RuntimeException e) {
			log("the env file was not changed: " + e);
			return false;
		}
	}

	/** 與 InitConfig.restartNginx 相同的判斷：有一項過不了，nginxWebUI 啟動時就不會重啟 nginx。 */
	private static boolean nginxUsable(String exe, String conf, String dir) {
		Path temp = FileUtil.getTmpDir().toPath();
		NginxPathGuard.configure(HOME.resolve("temp"), List.of(temp, HOME.resolve("cert")));
		return NginxPathGuard.check(NginxPathGuard.Kind.EXE, exe).isPresent() && NginxPathGuard.check(NginxPathGuard.Kind.CONF, conf).isPresent()
				&& NginxPathGuard.check(NginxPathGuard.Kind.DIR, dir).isPresent();
	}

	/** 自己這個 jar 的版號，讀不到回 null。 */
	private static String ownVersion() {
		try (InputStream input = UpgraderMain.class.getResourceAsStream("/" + ComposeCommand.VERSION_FILE)) {
			Properties properties = new Properties();
			if (input != null) {
				properties.load(input);
			}
			return properties.getProperty("version");
		} catch (IOException | IllegalArgumentException e) {
			return null;
		}
	}

	private static void resume(UpgradeJob job) {
		try {
			job.resume();
		} catch (IOException | RuntimeException e) {
			log("the last job was not resumed: " + e);
		}
	}

	private static void expire(UpgradeJob job) {
		try {
			job.expire();
		} catch (IOException | RuntimeException e) {
			log("the expiry check failed: " + e);
		}
	}

	private static boolean healthy(Path dir) {
		try {
			return new UpgradeClient(dir, HEALTH_TIMEOUT).call("status", null, null, false).refused == null;
		} catch (IOException e) {
			log("no answer: " + e.getMessage());
			return false;
		}
	}

	/** 寫容器日誌（stderr），先遮掉密碼。 */
	static void log(String message) {
		System.err.println(Instant.now() + " " + DockerCli.mask(message));
	}

	private static ThreadFactory daemon(String name) {
		return task -> {
			Thread thread = new Thread(task, name);
			thread.setDaemon(true);
			return thread;
		};
	}

	/** 一條連線一行要求、一行回應；每條連線各用一個執行緒，卡住的到期就關。 */
	static final class Server implements Closeable {
		private static final int MAX_CONNECTIONS = 16;
		private final Path socket;
		private final UpgradeJob job;
		private final Duration readTimeout;
		private final ServerSocketChannel channel;
		private final ExecutorService connections = new ThreadPoolExecutor(0, MAX_CONNECTIONS, 30, TimeUnit.SECONDS, new SynchronousQueue<>(),
				daemon("upgrade-connection"));

		Server(Path dir, UpgradeJob job, Duration readTimeout) throws IOException {
			this.socket = dir.resolve(UpgradeClient.SOCKET);
			this.job = job;
			this.readTimeout = readTimeout;
			// 權限設好才改成正式名稱，也順便換掉上次留下的檔案
			Path temp = UpgradeProgress.temporary(dir, UpgradeClient.SOCKET);
			channel = ServerSocketChannel.open(StandardProtocolFamily.UNIX);
			try {
				channel.bind(UnixDomainSocketAddress.of(temp));
				Files.setPosixFilePermissions(temp, PosixFilePermissions.fromString("rw-------"));
				Files.move(temp, socket, StandardCopyOption.ATOMIC_MOVE);
			} catch (IOException e) {
				channel.close();
				Files.deleteIfExists(temp);
				throw e;
			}
		}

		void serve() {
			while (channel.isOpen()) {
				try {
					SocketChannel connection = channel.accept();
					try {
						connections.execute(() -> answer(connection));
					} catch (RejectedExecutionException e) {
						connection.close();
					}
				} catch (IOException e) {
					if (channel.isOpen()) {
						log("accept failed: " + e);
						pause();
					}
				}
			}
		}

		private void answer(SocketChannel connection) {
			try (connection) {
				connection.configureBlocking(false);
				UpgradeClient.writeLine(connection, reply(connection).toJson());
			} catch (IOException | RuntimeException e) {
				log("request dropped: " + e);
			}
		}

		private UpgradeProgress reply(SocketChannel connection) throws IOException {
			try {
				return job.handle(UpgradeRequest.parse(UpgradeClient.readLine(connection, UpgradeRequest.MAX_BYTES, readTimeout)));
			} catch (UpgradeRequest.Refused e) {
				return job.refuse(e.code);
			} catch (ProtocolException e) {
				return job.refuse("request");
			}
		}

		private static void pause() {
			try {
				Thread.sleep(200);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			}
		}

		@Override
		public void close() throws IOException {
			channel.close();
			connections.shutdownNow();
			Files.deleteIfExists(socket);
		}
	}
}
