package com.cym.service.ai;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ProxySelector;
import java.net.ServerSocket;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.ai.OpenAiCompatClient.ChatMessage;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

class OpenAiCompatClientTest {
	private static final String KEY = "sk-test-key";
	private HttpServer server;
	private final List<String> paths = new CopyOnWriteArrayList<>();
	private final List<String> auths = new CopyOnWriteArrayList<>();
	private final List<String> bodies = new CopyOnWriteArrayList<>();
	private volatile int status = 200;
	private volatile String response = "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"OK\"}}]}";
	private volatile long delayMs = 0;
	private final OpenAiCompatClient client = new OpenAiCompatClient();

	@BeforeEach
	void start() throws IOException {
		server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/", ex -> {
			paths.add(ex.getRequestURI().getPath());
			auths.add(String.valueOf(ex.getRequestHeaders().getFirst("Authorization")));
			bodies.add(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
			try {
				Thread.sleep(delayMs);
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			}
			byte[] out = response.getBytes(StandardCharsets.UTF_8);
			ex.sendResponseHeaders(status, out.length);
			try (OutputStream os = ex.getResponseBody()) {
				os.write(out);
			}
		});
		server.setExecutor(Executors.newCachedThreadPool());
		server.start();
	}

	@AfterEach
	void stop() {
		server.stop(0);
	}

	private AiSettings settings(String key, int timeout) {
		return new AiSettings("http://127.0.0.1:" + server.getAddress().getPort() + "/v1", "qwen2.5-coder:7b", key, timeout);
	}

	private static List<ChatMessage> hello() {
		return List.of(new ChatMessage("user", "hi"));
	}

	private AiException fails(AiException.Code code, AiSettings s) {
		AiException e = assertThrows(AiException.class, () -> client.chat(s, hello(), null));
		assertEquals(code, e.code());
		assertFalse(String.valueOf(e.getMessage()).contains(KEY));
		assertFalse(e.detail().contains(KEY));
		return e;
	}

	@Test
	void postsChatCompletionsWithModelAndBearer() throws Exception {
		assertEquals("OK", client.chat(settings(KEY, 10), hello(), 16));
		assertEquals(List.of("/v1/chat/completions"), paths);
		assertEquals("Bearer " + KEY, auths.get(0));
		JSONObject body = JSONUtil.parseObj(bodies.get(0));
		assertEquals("qwen2.5-coder:7b", body.getStr("model"));
		assertEquals("hi", body.getJSONArray("messages").getJSONObject(0).getStr("content"));
		assertEquals(16, body.getInt("max_tokens"));
		assertEquals(Boolean.FALSE, body.getBool("stream"));
	}

	@Test
	void omitsAuthorizationWithoutKey() throws Exception {
		client.chat(settings("", 10), hello(), null);
		assertEquals("null", auths.get(0));
		assertNull(JSONUtil.parseObj(bodies.get(0)).get("max_tokens"));
	}

	@Test
	void notConfiguredSendsNothing() {
		fails(AiException.Code.NOT_CONFIGURED, new AiSettings("", "", KEY, 10));
		assertTrue(paths.isEmpty());
	}

	@Test
	void unreachable() throws IOException {
		int port;
		try (ServerSocket s = new ServerSocket(0)) {
			port = s.getLocalPort();
		}
		fails(AiException.Code.UNREACHABLE, new AiSettings("http://127.0.0.1:" + port + "/v1", "m", KEY, 10));
	}

	@Test
	void timeout() {
		delayMs = 3000;
		fails(AiException.Code.TIMEOUT, settings(KEY, 1));
	}

	@Test
	void non2xxKeepsOnlyTheStatus() {
		status = 500;
		response = "{\"error\":\"" + KEY + "\"}";
		AiException e = fails(AiException.Code.HTTP_STATUS, settings(KEY, 10));
		assertEquals(500, e.httpStatus());
		assertEquals("", e.detail());
	}

	@Test
	void malformedResponses() {
		response = "<html>";
		fails(AiException.Code.BAD_RESPONSE, settings(KEY, 10));
		response = "{\"choices\":[]}";
		fails(AiException.Code.BAD_RESPONSE, settings(KEY, 10));
	}

	@Test
	void invalidKeyHeaderIsClassifiedWithoutLeakingTheKey() {
		fails(AiException.Code.NOT_CONFIGURED, settings(KEY + "\r\nX-Evil: 1", 10));
		assertTrue(paths.isEmpty());
	}

	// 所有目的地都經過 loopback stub，檢查失效時仍不會連到外部主機。
	private void assertNotSent(String url, AiException.Code code) {
		HttpClient localProxy = HttpClient.newBuilder().proxy(ProxySelector.of(server.getAddress())).build();
		ReflectUtil.setFieldValue(client, "http", localProxy);
		AiException e = fails(code, new AiSettings(url, "m", KEY, 10));
		assertEquals(code.name(), e.getMessage());
		assertTrue(paths.isEmpty());
	}

	@Test
	void chatBlockedUrlNotSent() {
		for (String host : List.of("169.254.169.254", "100.100.100.200")) {
			assertNotSent("http://" + host + "/v1", AiException.Code.BLOCKED_URL);
		}
	}

	@Test
	void chatUnresolvableNotSent() {
		assertNotSent("http://e573-no-such-host.invalid/v1", AiException.Code.BLOCKED_URL);
	}

	@Test
	void chatInvalidSyntaxStaysUnreachable() {
		assertNotSent("http://ollama_svc:11434/v1", AiException.Code.UNREACHABLE);
	}
}
