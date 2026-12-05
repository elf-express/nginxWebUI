package com.cym.service.ai;

/** 內網 AI 服務設定（OpenAI 相容 Chat Completions） */
public record AiSettings(String baseUrl, String model, String apiKey, int timeoutSeconds) {
	public static final int DEFAULT_TIMEOUT = 120;
	public static final int MIN_TIMEOUT = 10;
	public static final int MAX_TIMEOUT = 600;

	/** 網址與模型都有值才算已設定 */
	public boolean configured() {
		return baseUrl != null && !baseUrl.isBlank() && model != null && !model.isBlank();
	}
}
