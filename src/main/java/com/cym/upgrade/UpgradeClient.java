package com.cym.upgrade;

import java.io.EOFException;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.net.ProtocolException;
import java.net.SocketTimeoutException;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.SelectionKey;
import java.nio.channels.Selector;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;

import cn.hutool.json.JSONObject;

/** nginxWebUI 用來和升版服務說話。 */
public class UpgradeClient {
	public static final Path DIR = Path.of("/upgrade");
	static final String SOCKET = "upgrader.sock";
	private static final int MAX_ANSWER = 65536;

	private final Path dir;
	private final Duration timeout;

	public UpgradeClient() {
		this(DIR);
	}

	public UpgradeClient(Path dir) {
		// 準備要等 docker 與 GitHub，所以比一般要求久
		this(dir, Duration.ofSeconds(60));
	}

	UpgradeClient(Path dir, Duration timeout) {
		this.dir = dir;
		this.timeout = timeout;
	}

	/** jobId、version 可為 null；被拒絕時 refused 有代碼，連不到或沒有回應丟 IOException。 */
	public UpgradeProgress call(String op, String jobId, String version, boolean health) throws IOException {
		JSONObject request = new JSONObject().set("v", 1).set("op", op).set("jobId", jobId).set("version", version).set("health", health ? true : null);
		try (SocketChannel channel = SocketChannel.open(StandardProtocolFamily.UNIX)) {
			channel.configureBlocking(false);
			if (!channel.connect(UnixDomainSocketAddress.of(dir.resolve(SOCKET)))) {
				throw new IOException("upgrader is busy");
			}
			writeLine(channel, request.toString());
			return UpgradeProgress.parse(readLine(channel, MAX_ANSWER, timeout));
		}
	}

	/** 一行遠小於 socket 緩衝區；寫不進去就是對方不讀，不等它。 */
	static void writeLine(SocketChannel channel, String line) throws IOException {
		ByteBuffer buffer = ByteBuffer.wrap((line + "\n").getBytes(StandardCharsets.UTF_8));
		while (buffer.hasRemaining()) {
			if (channel.write(buffer) == 0) {
				throw new IOException("peer is not reading");
			}
		}
	}

	/** 在期限內讀完一行（非阻塞的 channel），max 不含換行；太長或一行之後還有資料丟 ProtocolException。 */
	static String readLine(SocketChannel channel, int max, Duration timeout) throws IOException {
		ByteBuffer buffer = ByteBuffer.allocate(max + 1);
		long deadline = System.nanoTime() + timeout.toNanos();
		boolean tooLong = false;
		try (Selector selector = Selector.open()) {
			channel.register(selector, SelectionKey.OP_READ);
			while (true) {
				long left = Duration.ofNanos(deadline - System.nanoTime()).toMillis();
				if (left <= 0) {
					throw new SocketTimeoutException("no complete line in time");
				}
				if (Thread.interrupted()) {
					throw new InterruptedIOException();
				}
				selector.select(left);
				selector.selectedKeys().clear();
				int from = buffer.position();
				int read = channel.read(buffer);
				if (read < 0) {
					throw new EOFException("connection closed");
				}
				for (int i = from; i < buffer.position(); i++) {
					if (buffer.get(i) == '\n') {
						if (tooLong || i + 1 < buffer.position()) {
							throw new ProtocolException("not a single short line");
						}
						return new String(buffer.array(), 0, i, StandardCharsets.UTF_8);
					}
				}
				if (!buffer.hasRemaining()) {
					// 讀完再拒絕；沒讀完就關，對方會收不到回應
					tooLong = true;
					buffer.clear();
				}
			}
		}
	}
}
