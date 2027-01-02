package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.stream.Stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.UploadedFile;

import com.cym.ext.GeoipDbInfo;
import com.cym.model.Admin;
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

import cn.hutool.core.util.HexUtil;
import cn.hutool.core.util.ReflectUtil;

/**
 * E-726 B5：遠端模式轉發後，主控端把節點回應的內容位元組原樣帶回；節點狀態碼 400 以上時用同一個狀態碼回應，
 * 小於 400 的照舊回 200。每一例都在輸出印一行 {@code [e726-b5]} 證據：節點替身對這一次請求實際送出的狀態、
 * 兩個標頭、內容長度與十六進位，以及主控端 Context 收到的同樣四項。
 */
class AppFilterForwardResponseTest {
	private static final String CSRF = "tok-e726";

	private AppFilter filter;
	private ForwardNode node;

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

		node = new ForwardNode();
	}

	@AfterEach
	void tearDown() throws IOException {
		ContextHolder.currentRemove();
		node.close();
	}

	// ───────────── 測試控制的節點七例（B5-2、B5-4 到 B5-9） ─────────────

	/** B5-2：固定位元組（含 0xFF 0xFE 0x00 0x80）逐位元組帶回 */
	@Test
	void binaryBodyIsForwardedByteForByte() throws Throwable {
		node.status = 200;
		node.contentType = "application/octet-stream";
		node.body = new byte[] { 0x50, 0x4B, (byte) 0xFF, (byte) 0xFE, 0x00, (byte) 0x80, 0x0A };

		CapturingContext ctx = forward("B5-2 binaryBodyIsForwardedByteForByte", node, "/adminPage/cert/download");

		assertEquals(200, ctx.status());
		assertArrayEquals(node.sent().body, ctx.bodyBytes());
		assertEquals(7, ctx.bodyBytes().length);
	}

	/** B5-4：節點回 500，主控端也回 500，內容相同 */
	@Test
	void status500IsForwarded() throws Throwable {
		node.status = 500;
		node.contentType = "application/json";
		node.body = utf8("{\"success\":false,\"msg\":\"node-500\"}");

		CapturingContext ctx = forward("B5-4 status500IsForwarded", node, "/adminPage/server/pageData");

		assertEquals(500, ctx.status());
		assertArrayEquals(node.sent().body, ctx.bodyBytes());
	}

	/** B5-5：邊界 400 */
	@Test
	void status400IsForwarded() throws Throwable {
		node.status = 400;
		node.contentType = "application/json";
		node.body = utf8("{\"success\":false,\"msg\":\"node-400\"}");

		CapturingContext ctx = forward("B5-5 status400IsForwarded", node, "/adminPage/server/pageData");

		assertEquals(400, ctx.status());
		assertArrayEquals(node.sent().body, ctx.bodyBytes());
	}

	/** B5-6：200 以外的成功狀態不帶回，仍是 200 */
	@Test
	void status201StaysOk() throws Throwable {
		node.status = 201;
		node.contentType = "application/json;charset=utf-8";
		node.body = utf8("{\"success\":true,\"obj\":\"created\"}");

		CapturingContext ctx = forward("B5-6 status201StaysOk", node, "/adminPage/server/pageData");

		assertEquals(200, ctx.status());
		assertArrayEquals(node.sent().body, ctx.bodyBytes());
	}

	/** B5-7：上傳的錯誤狀態也帶回 */
	@Test
	void uploadErrorStatusIsForwarded() throws Throwable {
		node.status = 500;
		node.contentType = "application/json";
		node.body = utf8("{\"success\":false,\"msg\":\"upload-500\"}");
		byte[] content = utf8("e726");
		UploadedFile file = new UploadedFile("text/plain", content.length, new ByteArrayInputStream(content), "e726.txt", "txt");

		CapturingContext ctx = forward("B5-7 uploadErrorStatusIsForwarded", node, "/adminPage/main/upload", file);

		assertEquals(500, ctx.status());
		assertArrayEquals(node.sent().body, ctx.bodyBytes());
		String requestLine = node.lastRequestLine();
		assertTrue(requestLine.startsWith("POST "), requestLine);
		assertTrue(requestLine.contains("main/upload"), requestLine);
	}

	/** B5-8（位元組那一半）：中文 JSON 原樣帶回，UTF-8 解開後字串相同 */
	@Test
	void chineseJsonIsForwardedUnchanged() throws Throwable {
		String json = "{\"success\":true,\"msg\":\"憑證已更新，請重新載入\"}";
		node.status = 200;
		node.contentType = "application/json;charset=utf-8";
		node.body = utf8(json);

		CapturingContext ctx = forward("B5-8 chineseJsonIsForwardedUnchanged", node, "/adminPage/server/pageData");

		assertEquals(200, ctx.status());
		assertArrayEquals(node.sent().body, ctx.bodyBytes());
		assertEquals(json, new String(ctx.bodyBytes(), StandardCharsets.UTF_8));
	}

	/** B5-9：Content-Type 與 content-disposition 照節點送出的值帶回 */
	@Test
	void contentHeadersAreForwarded() throws Throwable {
		node.status = 200;
		node.contentType = "application/octet-stream";
		node.contentDisposition = "attachment; filename=\"cert.zip\"";
		node.body = new byte[] { 0x50, 0x4B, 0x05, 0x06 };

		CapturingContext ctx = forward("B5-9 contentHeadersAreForwarded", node, "/adminPage/cert/download");

		assertEquals(node.sent().contentType, ctx.responseHeader("Content-Type"));
		assertEquals(node.sent().contentDisposition, ctx.responseHeader("content-disposition"));
	}

	// ───────────── 檢查重點第 2–4 項 ─────────────

	/** 節點明確送 Content-Length: 0：不輸出 hutool 自己補的「Error request」文字，也不導向 noServer */
	@Test
	void emptyErrorBodyKeepsStatusWithoutRedirect() throws Throwable {
		node.status = 404;
		node.contentType = "text/plain";
		node.body = new byte[0];
		node.framing = Framing.LENGTH;

		CapturingContext ctx = forward("emptyErrorBodyKeepsStatusWithoutRedirect", node, "/adminPage/cert/download");

		assertNull(ctx.redirectUrl());
		assertEquals(404, ctx.status());
		assertEquals(0, ctx.bodyBytes().length);
	}

	static Stream<Arguments> noLengthBodies() {
		return Stream.of( //
				Arguments.of(Framing.CLOSE, ""), //
				Arguments.of(Framing.CLOSE, "{\"msg\":\"no-length\"}"), //
				Arguments.of(Framing.CHUNKED, ""), //
				Arguments.of(Framing.CHUNKED, "{\"msg\":\"no-length\"}"));
	}

	/** 節點沒有給長度：空的就是 0 個位元組、不多字；非空的照樣逐位元組帶回，不被吞掉 */
	@ParameterizedTest
	@MethodSource("noLengthBodies")
	void errorBodyWithoutLengthIsForwardedExactly(Framing framing, String body) throws Throwable {
		node.status = 404;
		node.contentType = "application/json";
		node.body = utf8(body);
		node.framing = framing;

		CapturingContext ctx = forward("errorBodyWithoutLengthIsForwardedExactly " + framing + " len=" + body.length(), node, "/adminPage/cert/download");

		assertNull(ctx.redirectUrl());
		assertEquals(404, ctx.status());
		assertArrayEquals(node.sent().body, ctx.bodyBytes());
	}

	/** 真的伺服器開始寫內容之後再設狀態碼不會生效，所以 status 要在第一個 output 之前 */
	@Test
	void errorStatusIsSetBeforeBody() throws Throwable {
		node.status = 500;
		node.contentType = "application/json";
		node.body = utf8("{\"success\":false,\"msg\":\"order\"}");

		CapturingContext ctx = forward("errorStatusIsSetBeforeBody", node, "/adminPage/server/pageData");

		int status = ctx.events().indexOf("status");
		int output = ctx.events().indexOf("output");
		assertTrue(status >= 0, "沒有 status 事件：" + ctx.events());
		assertTrue(output >= 0, "沒有 output 事件：" + ctx.events());
		assertTrue(status < output, "status 要在第一個 output 之前：" + ctx.events());
	}

	/** 302、399 也是「小於 400」，不帶回 */
	@ParameterizedTest
	@ValueSource(ints = { 302, 399 })
	void statusBelow400IsNotForwarded(int status) throws Throwable {
		node.status = status;
		node.contentType = "application/json";
		node.body = utf8("{}");

		CapturingContext ctx = forward("statusBelow400IsNotForwarded " + status, node, "/adminPage/server/pageData");

		assertEquals(200, ctx.status());
		assertArrayEquals(node.sent().body, ctx.bodyBytes());
	}

	// ───────────── helpers ─────────────

	private CapturingContext forward(String label, ForwardNode target, String path) throws Throwable {
		return forward(label, target, path, null);
	}

	/** 已登入的超管 session、POST、帶 CSRF、遠端模式指向 target；跑一次 filter.doFilter，先印證據再斷言沒有被導向 */
	private CapturingContext forward(String label, ForwardNode target, String path, UploadedFile upload) throws Throwable {
		Admin admin = new Admin();
		admin.setId("e726-root");
		admin.setName("e726-root");
		admin.setType(0);
		Remote remote = target.remote();
		filter.sqlHelper.insertOrUpdate(remote);
		CapturingContext ctx = new CapturingContext(path, upload);
		ctx.method("POST").session("isLogin", true).session("admin", admin).session("csrfToken", CSRF)
				.header("X-CSRF-Token", CSRF).session("localType", "remote").session("remote", remote);
		ContextHolder.currentSet(ctx);
		try {
			filter.doFilter(ctx, c -> {
			});
		} finally {
			ContextHolder.currentRemove();
		}
		evidence(label, target, ctx);
		assertNull(ctx.redirectUrl(), "不應導向 noServer");
		assertNotNull(target.sent(), "節點沒有收到請求");
		return ctx;
	}

	private static void evidence(String label, ForwardNode target, CapturingContext ctx) {
		Sent sent = target.sent();
		String nodeSide = sent == null ? "無回應"
				: "status=" + sent.status + " Content-Type=" + sent.contentType + " content-disposition=" + sent.contentDisposition
						+ " framing=" + sent.framing + " len=" + sent.body.length + " hex=" + HexUtil.encodeHexStr(sent.body);
		System.out.println("[e726-b5] " + label + " | request=" + target.lastRequestLine() + " | node " + nodeSide //
				+ " | hub status=" + ctx.status() + " Content-Type=" + ctx.responseHeader("Content-Type")
				+ " content-disposition=" + ctx.responseHeader("content-disposition") + " len=" + ctx.bodyBytes().length
				+ " hex=" + HexUtil.encodeHexStr(ctx.bodyBytes()) + " redirect=" + ctx.redirectUrl() + " events=" + ctx.events());
	}

	private static byte[] utf8(String text) {
		return text.getBytes(StandardCharsets.UTF_8);
	}

	// ───────────── 測試替身 ─────────────

	enum Framing {
		/** 送 Content-Length（預設） */
		LENGTH,
		/** 不送長度，送 Connection: close，寫完就關連線 */
		CLOSE,
		/** Transfer-Encoding: chunked */
		CHUNKED
	}

	/** 節點對一次請求實際送出的內容 */
	static final class Sent {
		final int status;
		final String contentType;
		final String contentDisposition;
		final Framing framing;
		final Map<String, String> headers;
		final byte[] body;

		Sent(int status, String contentType, String contentDisposition, Framing framing, Map<String, String> headers, byte[] body) {
			this.status = status;
			this.contentType = contentType;
			this.contentDisposition = contentDisposition;
			this.framing = framing;
			this.headers = headers;
			this.body = body;
		}
	}

	/** 主控端的 Context：記下輸出的位元組、設定的回應標頭與 status／output 事件的順序 */
	static final class CapturingContext extends FakeContext {
		private final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
		private final Map<String, String> responseHeaders = new HashMap<>();
		private final List<String> events = new ArrayList<>();
		private final UploadedFile upload;

		CapturingContext(String path, UploadedFile upload) {
			super(path);
			this.upload = upload;
		}

		@Override
		public void output(byte[] data) {
			events.add("output");
			bytes.writeBytes(data);
			super.output(data);
		}

		@Override
		public void headerSet(String name, String value) {
			responseHeaders.put(name, value);
		}

		@Override
		protected void statusDoSet(int status) {
			events.add("status");
			super.statusDoSet(status);
		}

		@Override
		public UploadedFile file(String name) {
			return "file".equals(name) ? upload : null;
		}

		byte[] bodyBytes() {
			return bytes.toByteArray();
		}

		String responseHeader(String name) {
			return responseHeaders.get(name);
		}

		List<String> events() {
			return events;
		}
	}

	/**
	 * 節點替身。轉發網址的路徑開頭是兩個斜線（//adminPage/...），JDK 的 HttpServer 會直接回 400、不進 handler，
	 * 所以用 ServerSocket 自己讀寫 HTTP。先把請求內文讀完再回應，每個連線只處理一個請求。
	 */
	static final class ForwardNode implements AutoCloseable {
		private final ServerSocket server = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
		private final List<String> requestLines = new CopyOnWriteArrayList<>();
		private final List<Sent> sent = new CopyOnWriteArrayList<>();
		volatile int status = 200;
		volatile String contentType = "application/json";
		/** null 表示不送這個標頭 */
		volatile String contentDisposition;
		volatile byte[] body = new byte[0];
		volatile Framing framing = Framing.LENGTH;

		ForwardNode() throws IOException {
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

		Remote remote() {
			Remote remote = new Remote();
			remote.setProtocol("http");
			remote.setIp("127.0.0.1");
			remote.setPort(server.getLocalPort());
			remote.setCreditKey("k");
			return remote;
		}

		/** 最近一次送出的回應；還沒有請求時為 null */
		Sent sent() {
			return sent.isEmpty() ? null : sent.get(sent.size() - 1);
		}

		String lastRequestLine() {
			return requestLines.isEmpty() ? null : requestLines.get(requestLines.size() - 1);
		}

		@Override
		public void close() throws IOException {
			server.close();
		}

		private void handle(Socket socket) {
			try (socket) {
				InputStream in = socket.getInputStream();
				String head = readHead(in);
				readBody(in, head);
				requestLines.add(head.split("\r\n", 2)[0]);

				int code = status;
				String type = contentType;
				String disposition = contentDisposition;
				Framing mode = framing;
				byte[] content = body.clone();

				Map<String, String> headers = new LinkedHashMap<>();
				if (type != null) {
					headers.put("Content-Type", type);
				}
				if (disposition != null) {
					headers.put("content-disposition", disposition);
				}
				if (mode == Framing.LENGTH) {
					headers.put("Content-Length", String.valueOf(content.length));
				} else if (mode == Framing.CHUNKED) {
					headers.put("Transfer-Encoding", "chunked");
				}
				headers.put("Connection", "close");

				StringBuilder response = new StringBuilder("HTTP/1.1 " + code + " " + reason(code) + "\r\n");
				headers.forEach((k, v) -> response.append(k).append(": ").append(v).append("\r\n"));
				response.append("\r\n");

				// 先記下再寫出：轉發端可能在這個執行緒記錄之前就讀完回應
				sent.add(new Sent(code, type, disposition, mode, headers, content));
				OutputStream out = socket.getOutputStream();
				out.write(response.toString().getBytes(StandardCharsets.UTF_8));
				if (mode == Framing.CHUNKED) {
					if (content.length > 0) {
						out.write((Integer.toHexString(content.length) + "\r\n").getBytes(StandardCharsets.ISO_8859_1));
						out.write(content);
						out.write("\r\n".getBytes(StandardCharsets.ISO_8859_1));
					}
					out.write("0\r\n\r\n".getBytes(StandardCharsets.ISO_8859_1));
				} else {
					out.write(content);
				}
				out.flush();
			} catch (IOException e) {
				// 沒有記到回應，由測試的斷言回報
			}
		}

		private static String reason(int code) {
			switch (code) {
			case 200:
				return "OK";
			case 201:
				return "Created";
			case 302:
				return "Found";
			case 400:
				return "Bad Request";
			case 404:
				return "Not Found";
			case 500:
				return "Internal Server Error";
			default:
				return "Status";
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
			boolean chunked = false;
			for (String line : head.split("\r\n")) {
				String lower = line.toLowerCase();
				if (lower.startsWith("content-length:")) {
					return in.readNBytes(Integer.parseInt(line.substring(line.indexOf(':') + 1).trim()));
				}
				if (lower.startsWith("transfer-encoding:") && lower.contains("chunked")) {
					chunked = true;
				}
			}
			if (!chunked) {
				return new byte[0];
			}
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
	}
}
