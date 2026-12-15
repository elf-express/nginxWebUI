package com.cym.service.ai;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpConnectTimeoutException;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;

import org.noear.solon.annotation.Component;

import com.cym.utils.OutboundUrlGuard;
import com.cym.utils.OutboundUrlGuard.Parser;

import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** OpenAI 相容 Chat Completions 客戶端：POST {baseUrl}/chat/completions，回第一個 choice 的文字 */
@Component
public class OpenAiCompatClient {
	public record ChatMessage(String role, String content) {
	}

	private final HttpClient http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(10))
			.followRedirects(HttpClient.Redirect.NEVER).build();

	public String chat(AiSettings s, List<ChatMessage> messages, Integer maxTokens) throws AiException {
		if (s == null || !s.configured()) {
			throw new AiException(AiException.Code.NOT_CONFIGURED);
		}
		String endpoint = s.baseUrl() + "/chat/completions";
		switch (OutboundUrlGuard.check(endpoint, Parser.URI)) {
		case INVALID_SYNTAX -> throw new AiException(AiException.Code.UNREACHABLE);
		case BLOCKED_ADDRESS, UNRESOLVABLE -> throw new AiException(AiException.Code.BLOCKED_URL);
		case OK -> { }
		}
		JSONArray list = new JSONArray();
		for (ChatMessage msg : messages) {
			list.add(new JSONObject().set("role", msg.role()).set("content", msg.content()));
		}
		JSONObject body = new JSONObject().set("model", s.model()).set("messages", list).set("temperature", 0).set("stream", false);
		if (maxTokens != null) {
			body.set("max_tokens", maxTokens);
		}

		HttpRequest.Builder req;
		try {
			req = HttpRequest.newBuilder(URI.create(endpoint)).timeout(Duration.ofSeconds(s.timeoutSeconds()))
					.header("Content-Type", "application/json")
					.POST(HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8));
		} catch (IllegalArgumentException e) {
			throw new AiException(AiException.Code.UNREACHABLE);
		}
		if (s.apiKey() != null && !s.apiKey().isBlank()) {
			try {
				req.header("Authorization", "Bearer " + s.apiKey());
			} catch (IllegalArgumentException e) {
				// 金鑰含非法字元（如換行）：不可把它放進訊息
				throw new AiException(AiException.Code.NOT_CONFIGURED);
			}
		}

		HttpResponse<String> resp;
		try {
			resp = http.send(req.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
		} catch (HttpConnectTimeoutException e) {
			throw new AiException(AiException.Code.UNREACHABLE);
		} catch (HttpTimeoutException e) {
			throw new AiException(AiException.Code.TIMEOUT);
		} catch (IOException e) {
			throw new AiException(AiException.Code.UNREACHABLE);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new AiException(AiException.Code.UNREACHABLE);
		}
		if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
			throw new AiException(AiException.Code.HTTP_STATUS, resp.statusCode(), "");
		}
		String content;
		try {
			content = JSONUtil.parseObj(resp.body()).getJSONArray("choices").getJSONObject(0).getJSONObject("message").getStr("content");
		} catch (RuntimeException e) {
			throw new AiException(AiException.Code.BAD_RESPONSE);
		}
		if (content == null) {
			throw new AiException(AiException.Code.BAD_RESPONSE);
		}
		return content;
	}
}
