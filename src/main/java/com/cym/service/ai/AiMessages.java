package com.cym.service.ai;

import com.cym.utils.MessageUtils;

/** 錯誤碼 → 目前語系的訊息 */
public final class AiMessages {
	private AiMessages() {
	}

	public static String key(AiException.Code code) {
		return switch (code) {
		case NOT_CONFIGURED -> "aiStr.errNotConfigured";
		case NGINX_NOT_SET -> "aiStr.errNginxNotSet";
		case NGINX_TIMEOUT -> "aiStr.errNginxTimeout";
		case UNREACHABLE -> "aiStr.errUnreachable";
		case TIMEOUT -> "aiStr.errTimeout";
		case HTTP_STATUS -> "aiStr.errHttp";
		case BAD_RESPONSE -> "aiStr.errBadResponse";
		case BAD_REPLY -> "aiStr.errBadReply";
		case SOURCE_CHANGED -> "aiStr.errSourceChanged";
		case BLOCKED_URL -> "aiStr.blockedUrl";
		case NOT_WRITABLE -> "aiStr.errNotWritable";
		};
	}

	public static String of(MessageUtils m, AiException e) {
		return String.valueOf(m.get(key(e.code()))).replace("{0}", String.valueOf(e.httpStatus()));
	}
}
