package com.cym.service.ai;

/** AI 修正流程的錯誤。message 只含錯誤碼與 HTTP 狀態，不含金鑰與設定內容 */
public class AiException extends Exception {
	public enum Code {
		NOT_CONFIGURED, NGINX_NOT_SET, NGINX_TIMEOUT, UNREACHABLE, TIMEOUT, HTTP_STATUS, BAD_RESPONSE, BAD_REPLY, SOURCE_CHANGED, NOT_WRITABLE, BLOCKED_URL
	}

	private final Code code;
	private final int httpStatus;
	private final String detail;

	public AiException(Code code) {
		this(code, 0, "");
	}

	public AiException(Code code, int httpStatus, String detail) {
		super(httpStatus > 0 ? code.name() + " " + httpStatus : code.name());
		this.code = code;
		this.httpStatus = httpStatus;
		this.detail = detail == null ? "" : detail;
	}

	public Code code() {
		return code;
	}

	public int httpStatus() {
		return httpStatus;
	}

	/** 給使用者看的補充說明（模型的 explanation 或截短的原始回覆）；不含金鑰 */
	public String detail() {
		return detail;
	}
}
