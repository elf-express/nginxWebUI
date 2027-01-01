package com.cym.upgrade;

import java.io.Closeable;
import java.io.IOException;
import java.net.ProtocolException;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import com.cym.config.VersionConfig;
import com.cym.utils.GithubReleaseFetcher;

/** upgrader 容器的入口。不帶參數是服務，只聽 Unix socket；health 給 healthcheck 用。 */
public final class UpgraderMain {
	private static final Duration READ_TIMEOUT = Duration.ofSeconds(5);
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
			try (Server server = new Server(dir, job(dir), READ_TIMEOUT)) {
				log("listening");
				server.serve();
			}
			return 0;
		}
		if (args.length == 1 && args[0].equals("health")) {
			return healthy(dir) ? 0 : 1;
		}
		log("unknown arguments");
		return 2;
	}

	private static UpgradeJob job(Path dir) throws IOException {
		DockerCli docker = DockerCli.system();
		String url = System.getenv("NWU_RELEASE_URL");
		String releaseUrl = url == null || url.isBlank() ? VersionConfig.LATEST_URL : url;
		ExecutorService worker = Executors.newSingleThreadExecutor(daemon("upgrade-job"));
		// 第 17 項檢查由 E-1013 Task 3 接上；接上前一律回不正常
		return new UpgradeJob(dir, docker, new ComposeCommand(docker, System.getenv().getOrDefault("HOSTNAME", ""))::runningVersion,
				() -> GithubReleaseFetcher.fetch(releaseUrl), () -> false, Clock.systemUTC(), worker);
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
