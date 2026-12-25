package com.cym.utils;

import cn.hutool.http.HtmlUtil;

/**
 * 指令與 nginx 輸出放進 HTML 回應前的跳脫。無狀態；i18n 固定訊息不要經過這裡。
 */
public final class CmdOutputHtml {

	private CmdOutputHtml() {
	}

	/** null 回空字串，其餘交給 hutool 跳脫。 */
	public static String escape(String text) {
		return text == null ? "" : HtmlUtil.escape(text);
	}

	/** 跳脫後把換行換成 {@code <br>}。 */
	public static String lines(String output) {
		return escape(output).replace("\n", "<br>");
	}

	/** 指令前綴：跳脫後包進藍色 span。 */
	public static String blue(String cmd) {
		return "<span class='blue'>" + escape(cmd) + "</span>";
	}
}
