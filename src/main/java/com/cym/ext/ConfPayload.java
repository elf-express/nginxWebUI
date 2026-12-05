package com.cym.ext;

import java.util.ArrayList;
import java.util.List;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.CharsetUtil;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** conf 頁 buildJson() 送來的設定：主檔與 conf.d 子檔（內容為 Base64 UTF-8） */
public record ConfPayload(String nginxContent, List<String> subContent, List<String> subName) {
	public static ConfPayload parse(String json) {
		JSONObject o = JSONUtil.parseObj(json);
		String main = Base64.decodeStr(o.getStr("nginxContent", ""), CharsetUtil.CHARSET_UTF_8);
		List<String> contents = new ArrayList<>();
		JSONArray sc = o.getJSONArray("subContent");
		if (sc != null) {
			for (String s : sc.toList(String.class)) {
				contents.add(Base64.decodeStr(s, CharsetUtil.CHARSET_UTF_8));
			}
		}
		JSONArray sn = o.getJSONArray("subName");
		List<String> names = sn == null ? new ArrayList<>() : new ArrayList<>(sn.toList(String.class));
		return new ConfPayload(main == null ? "" : main, contents, names);
	}
}
