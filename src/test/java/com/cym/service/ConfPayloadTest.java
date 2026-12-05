package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.ext.ConfPayload;

import cn.hutool.core.codec.Base64;

class ConfPayloadTest {
	@Test
	void decodesUtf8Base64() {
		String json = "{\"nginxPath\":\"/x\",\"nginxContent\":\"" + Base64.encode("# 中文\nhttp {}") + "\",\"subContent\":[\"" + Base64.encode("server {}")
				+ "\"],\"subName\":[\"a.conf\"]}";
		ConfPayload p = ConfPayload.parse(json);
		assertEquals("# 中文\nhttp {}", p.nginxContent());
		assertEquals(List.of("server {}"), p.subContent());
		assertEquals(List.of("a.conf"), p.subName());
	}

	@Test
	void missingFieldsBecomeEmpty() {
		ConfPayload p = ConfPayload.parse("{}");
		assertEquals("", p.nginxContent());
		assertTrue(p.subContent().isEmpty());
		assertTrue(p.subName().isEmpty());
	}
}
