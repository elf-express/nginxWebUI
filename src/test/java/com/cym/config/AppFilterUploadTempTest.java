package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.UploadedFile;

import com.cym.ext.GeoipDbInfo;
import com.cym.model.Remote;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.GeoipService;
import com.cym.service.HaPeerService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.ReflectUtil;

/** E-666：遠端模式轉發 main/upload 時，主控端的暫存檔（可能是私鑰）不留下、不共用路徑、不穿越暫存目錄。 */
class AppFilterUploadTempTest {
	private static final String TEMP_PREFIX = "remote-upload-";
	/** 假的私鑰標記，不是真的金鑰 */
	private static final byte[] FAKE_KEY = "-----BEGIN RSA PRIVATE KEY-----\nFAKE\n-----END RSA PRIVATE KEY-----\n"
			.getBytes(StandardCharsets.UTF_8);

	private final File tmpDir = FileUtil.getTmpDir();
	private AppFilter filter;
	private NodeStub node;
	private Remote remote;
	private Set<String> tempDirsBefore;

	@BeforeEach
	void setUp() throws IOException {
		InMemorySqlHelper sqlHelper = new InMemorySqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		MessageUtils m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		AdminService adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sqlHelper);
		CreditService creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sqlHelper);
		VersionConfig versionConfig = new VersionConfig();
		versionConfig.currentVersion = "0.0.0";

		filter = new AppFilter();
		filter.haPeerService = new HaPeerService();
		filter.adminService = adminService;
		filter.m = m;
		filter.creditService = creditService;
		filter.projectName = "nginxWebUI";
		filter.versionConfig = versionConfig;
		filter.settingService = settingService;
		filter.sqlHelper = sqlHelper;
		filter.geoipService = new GeoipService() {
			@Override
			public List<GeoipDbInfo> getDbInfos() {
				return List.of();
			}
		};

		node = new NodeStub();
		remote = new Remote();
		remote.setProtocol("http");
		remote.setIp("127.0.0.1");
		remote.setPort(node.port());
		remote.setCreditKey("k");
		sqlHelper.insertOrUpdate(remote);
		tempDirsBefore = tempDirs();
	}

	@AfterEach
	void tearDown() throws IOException {
		node.close();
	}

	private Set<String> tempDirs() {
		String[] names = tmpDir.list((dir, name) -> name.startsWith(TEMP_PREFIX));
		return new TreeSet<>(Arrays.asList(names));
	}

	private static String uniqueName() {
		return "e666-" + UUID.randomUUID() + ".pem";
	}

	/** 內容在記憶體的上傳檔；name 是用戶端送來的原始檔名 */
	private static UploadedFile uploaded(String name, byte[] content) {
		return new UploadedFile("application/octet-stream", content.length, new ByteArrayInputStream(content), name, "pem");
	}

	private FakeContext forward(UploadedFile file) throws Throwable {
		return forward(file, remote);
	}

	private FakeContext forward(UploadedFile file, Remote sessionRemote) throws Throwable {
		FakeContext ctx = new FakeContext("/adminPage/main/upload") {
			@Override
			public UploadedFile file(String name) {
				return "file".equals(name) ? file : null;
			}
		};
		ctx.method("POST").session("isLogin", true).session("csrfToken", "tok").header("X-CSRF-Token", "tok")
				.session("localType", "remote").session("remote", sessionRemote);
		filter.doFilter(ctx, c -> {
		});
		return ctx;
	}

	private void assertNothingLeft(String name) {
		assertFalse(new File(tmpDir, name).exists(), "私鑰留在暫存根目錄");
		assertEquals(tempDirsBefore, tempDirs(), "本次請求的暫存目錄沒有刪除");
	}

	@Test
	void forwardedUploadLeavesNoTempFile() throws Throwable {
		String name = uniqueName();

		FakeContext ctx = forward(uploaded(name, FAKE_KEY));

		assertArrayEquals(FAKE_KEY, node.contentOf(name));
		assertTrue(ctx.outputText().contains("/stub/x"), "節點的回應要原樣輸出");
		assertNothingLeft(name);
	}

	/** E-767：切換節點後 key 換新，session 還是舊的 k1，上傳要帶資料庫裡的 k2 */
	@Test
	void uploadForwardUsesDatabaseCreditKey() throws Throwable {
		Remote sessionCopy = new Remote();
		sessionCopy.setId(remote.getId());
		sessionCopy.setProtocol("http");
		sessionCopy.setIp("127.0.0.1");
		sessionCopy.setPort(node.port());
		sessionCopy.setCreditKey("k1");
		remote.setCreditKey("k2");
		String name = uniqueName();

		FakeContext ctx = forward(uploaded(name, FAKE_KEY), sessionCopy);

		assertNull(ctx.redirectUrl());
		assertArrayEquals(FAKE_KEY, node.contentOf(name));
		assertEquals(1, node.bodies.size());
		String form = node.bodies.get(0);
		int field = form.indexOf("name=\"creditKey\"");
		assertTrue(field >= 0, "表單沒有 creditKey");
		int start = form.indexOf("\r\n\r\n", field) + 4;
		assertEquals("k2", form.substring(start, form.indexOf("\r\n", start)));
	}

	@Test
	void nodeErrorLeavesNoTempFile() throws Throwable {
		node.status = "500 Internal Server Error";
		String name = uniqueName();

		forward(uploaded(name, FAKE_KEY));

		assertArrayEquals(FAKE_KEY, node.contentOf(name));
		assertNothingLeft(name);
	}

	@Test
	void unreachableNodeLeavesNoTempFile() throws Throwable {
		node.close();
		String name = uniqueName();

		FakeContext ctx = forward(uploaded(name, FAKE_KEY));

		assertEquals("/adminPage/login/noServer", ctx.redirectUrl());
		assertNothingLeft(name);
	}

	@Test
	void failedTransferLeavesNoTempFile() throws Throwable {
		String name = uniqueName();
		InputStream broken = new InputStream() {
			private int sent;

			@Override
			public int read() throws IOException {
				if (sent < FAKE_KEY.length) {
					return FAKE_KEY[sent++];
				}
				throw new IOException("client disconnected");
			}
		};

		FakeContext ctx = forward(new UploadedFile("application/octet-stream", 4096, broken, name, "pem"));

		assertEquals("/adminPage/login/noServer", ctx.redirectUrl());
		assertTrue(node.received.isEmpty());
		assertNothingLeft(name);
	}

	@Test
	void parentSegmentsCannotEscapeTempDir() throws Throwable {
		String name = uniqueName();
		File escaped = new File(tmpDir, "../" + name);
		try {
			forward(uploaded("../" + name, FAKE_KEY));

			assertFalse(escaped.exists(), "寫到暫存根目錄之外");
			assertArrayEquals(FAKE_KEY, node.contentOf(name));
			assertNothingLeft(name);
		} finally {
			Files.deleteIfExists(escaped.toPath());
		}
	}

	@Test
	void onlyLastSegmentIsForwarded() throws Throwable {
		String name = uniqueName();
		forward(uploaded("sub/" + name, FAKE_KEY));
		assertArrayEquals(FAKE_KEY, node.contentOf(name));

		node.received.clear();
		forward(uploaded("..\\" + name, FAKE_KEY));
		assertArrayEquals(FAKE_KEY, node.contentOf(name));
		assertNothingLeft(name);
	}

	@Test
	void nameWithoutUsableSegmentFallsBackToUpload() throws Throwable {
		for (String name : new String[] { "", " ", ".", "..", "a/.." }) {
			node.received.clear();
			FakeContext ctx = forward(uploaded(name, FAKE_KEY));
			assertNull(ctx.redirectUrl(), "「" + name + "」");
			assertArrayEquals(FAKE_KEY, node.contentOf("upload"), "「" + name + "」");
		}
		assertEquals(tempDirsBefore, tempDirs());
	}

	/** 兩個請求都把上傳內容讀完後才開始轉發；共用路徑時，先送的會拿到後寫的內容。 */
	@Test
	void concurrentSameNameUploadsKeepTheirOwnContent() throws Throwable {
		String name = uniqueName();
		byte[] a = new byte[256 * 1024];
		byte[] b = new byte[64 * 1024];
		Arrays.fill(a, (byte) 'A');
		Arrays.fill(b, (byte) 'B');
		CountDownLatch bothRead = new CountDownLatch(2);

		ExecutorService pool = Executors.newFixedThreadPool(2);
		try {
			Future<?> first = pool.submit(() -> forwardUnchecked(barrierFile(name, a, bothRead)));
			Future<?> second = pool.submit(() -> forwardUnchecked(barrierFile(name, b, bothRead)));
			first.get(30, TimeUnit.SECONDS);
			second.get(30, TimeUnit.SECONDS);
		} finally {
			pool.shutdownNow();
		}

		List<byte[]> contents = node.received.get(name);
		assertEquals(2, contents.size());
		assertTrue(contents.stream().anyMatch(c -> Arrays.equals(a, c)), "A 的內容不完整");
		assertTrue(contents.stream().anyMatch(c -> Arrays.equals(b, c)), "B 的內容不完整");
		assertNothingLeft(name);
	}

	private Object forwardUnchecked(UploadedFile file) throws Exception {
		try {
			return forward(file);
		} catch (Throwable e) {
			throw new IllegalStateException(e);
		}
	}

	/** 讀到結尾時等另一個請求也讀到結尾 */
	private static UploadedFile barrierFile(String name, byte[] content, CountDownLatch bothRead) {
		InputStream in = new ByteArrayInputStream(content) {
			private boolean waited;

			@Override
			public synchronized int read(byte[] buf, int off, int len) {
				int n = super.read(buf, off, len);
				if (n < 0 && !waited) {
					waited = true;
					bothRead.countDown();
					try {
						bothRead.await(10, TimeUnit.SECONDS);
					} catch (InterruptedException e) {
						Thread.currentThread().interrupt();
					}
				}
				return n;
			}
		};
		return new UploadedFile("application/octet-stream", content.length, in, name, "pem");
	}

	/** 節點替身：收下 multipart 上傳並記住檔名與內容。JDK 的 HttpServer 會拒絕 AppFilter 轉發的「//adminPage/...」路徑，所以直接用 socket。 */
	private static final class NodeStub {
		private final ServerSocket server = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
		private final Map<String, List<byte[]>> received = new ConcurrentHashMap<>();
		private final List<String> bodies = new CopyOnWriteArrayList<>();
		private volatile String status = "200 OK";

		NodeStub() throws IOException {
			Thread accept = new Thread(() -> {
				while (!server.isClosed()) {
					try {
						Socket socket = server.accept();
						Thread worker = new Thread(() -> handle(socket));
						worker.setDaemon(true);
						worker.start();
					} catch (IOException e) {
						return;
					}
				}
			});
			accept.setDaemon(true);
			accept.start();
		}

		int port() {
			return server.getLocalPort();
		}

		void close() throws IOException {
			server.close();
		}

		byte[] contentOf(String name) {
			List<byte[]> contents = received.get(name);
			assertEquals(1, contents == null ? 0 : contents.size(), "節點收到的檔名：" + received.keySet());
			return contents.get(0);
		}

		private void handle(Socket socket) {
			try (socket) {
				InputStream in = socket.getInputStream();
				String head = readHead(in);
				byte[] body = readBody(in, head);
				record(body);
				byte[] reply = "{\"success\":true,\"obj\":\"/stub/x\"}".getBytes(StandardCharsets.UTF_8);
				socket.getOutputStream().write(("HTTP/1.1 " + status + "\r\nContent-Type: application/json\r\nContent-Length: "
						+ reply.length + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
				socket.getOutputStream().write(reply);
				socket.getOutputStream().flush();
			} catch (IOException e) {
				// 沒有記到內容，由測試的斷言回報
			}
		}

		private static String readHead(InputStream in) throws IOException {
			ByteArrayOutputStream head = new ByteArrayOutputStream();
			int b;
			while ((b = in.read()) != -1) {
				head.write(b);
				if (b == '\n' && head.toString(StandardCharsets.ISO_8859_1).endsWith("\r\n\r\n")) {
					break;
				}
			}
			return head.toString(StandardCharsets.ISO_8859_1);
		}

		private static byte[] readBody(InputStream in, String head) throws IOException {
			for (String line : head.split("\r\n")) {
				if (line.toLowerCase().startsWith("content-length:")) {
					return in.readNBytes(Integer.parseInt(line.substring(line.indexOf(':') + 1).trim()));
				}
			}
			// chunked
			ByteArrayOutputStream body = new ByteArrayOutputStream();
			while (true) {
				StringBuilder size = new StringBuilder();
				int c;
				while ((c = in.read()) != '\n') {
					if (c < 0) {
						throw new IOException("unexpected end");
					}
					size.append((char) c);
				}
				int length = Integer.parseInt(size.toString().trim(), 16);
				body.write(in.readNBytes(length));
				in.readNBytes(2);
				if (length == 0) {
					return body.toByteArray();
				}
			}
		}

		/** ISO_8859_1 一個字元對應一個位元組，可以直接用字串切 multipart */
		private void record(byte[] body) {
			String text = new String(body, StandardCharsets.ISO_8859_1);
			bodies.add(text);
			int nameStart = text.indexOf("filename=\"") + "filename=\"".length();
			String name = text.substring(nameStart, text.indexOf('"', nameStart));
			int start = text.indexOf("\r\n\r\n", nameStart) + 4;
			int end = text.indexOf("\r\n--", start);
			byte[] content = text.substring(start, end).getBytes(StandardCharsets.ISO_8859_1);
			received.computeIfAbsent(name, k -> new CopyOnWriteArrayList<>()).add(content);
		}
	}
}
