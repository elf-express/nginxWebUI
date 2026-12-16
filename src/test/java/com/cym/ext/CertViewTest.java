package com.cym.ext;

import static org.junit.jupiter.api.Assertions.*;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import org.junit.jupiter.api.Test;

import com.cym.model.Cert;

import cn.hutool.core.util.ReflectUtil;

class CertViewTest {
	private static final List<String> SECRETS = List.of(
			"aliKey", "aliSecret", "dpId", "dpKey", "tencentSecretId", "tencentSecretKey",
			"cfEmail", "cfKey", "cfToken", "gdKey", "gdSecret", "hwUsername", "hwPassword",
			"hwDomainName", "awsAccessKeyId", "awsSecretAccessKey", "ipv64Token");

	private static final List<String> PLAIN = List.of(
			"id", "createTime", "updateTime", "domain", "pem", "key", "type", "encryption",
			"makeTime", "endTime", "autoRenew", "dnsType", "cfAccountId", "cfZoneId");

	private static String cap(String name) {
		return Character.toUpperCase(name.charAt(0)) + name.substring(1);
	}

	private static boolean flag(CertView view, String secret) {
		return (Boolean) ReflectUtil.invoke(view, "get" + cap(secret) + "Set");
	}

	@Test
	void hasNoSecretFieldOrGetter() {
		for (Field field : CertView.class.getDeclaredFields()) {
			assertFalse(SECRETS.contains(field.getName()), "field " + field.getName());
		}
		for (Method method : CertView.class.getDeclaredMethods()) {
			for (String secret : SECRETS) {
				assertNotEquals("get" + cap(secret), method.getName(), "getter " + method.getName());
			}
		}
	}

	@Test
	void fieldSetIsExact() {
		Set<String> expected = new HashSet<>(PLAIN);
		for (String secret : SECRETS) {
			expected.add(secret + "Set");
		}
		Set<String> actual = Arrays.stream(CertView.class.getDeclaredFields())
				.filter(field -> !Modifier.isStatic(field.getModifiers()))
				.map(Field::getName)
				.collect(Collectors.toSet());
		assertEquals(expected, actual);
	}

	@Test
	void flagsReflectValues() {
		Cert cert = new Cert();
		cert.setAliKey("k");
		cert.setAliSecret("s");
		cert.setCfToken("");
		CertView view = CertView.of(cert);
		assertTrue(view.getAliKeySet());
		assertTrue(view.getAliSecretSet());
		for (String secret : SECRETS) {
			if ("aliKey".equals(secret) || "aliSecret".equals(secret)) continue;
			assertFalse(flag(view, secret), secret);
			assertNotNull(flag(view, secret), secret);
		}
	}

	@Test
	void whitespaceOnlySecretIsNotSet() {
		Cert cert = new Cert();
		cert.setCfToken("   ");
		assertFalse(CertView.of(cert).getCfTokenSet());
	}

	@Test
	void copiesPlainFields() {
		Cert cert = new Cert();
		cert.setId("id-1");
		cert.setDomain("a.example.com");
		cert.setPem("pem-path");
		cert.setKey("key-path");
		cert.setCfAccountId("acc");
		cert.setCfZoneId("zone");
		cert.setMakeTime(1700000000000L);
		CertView view = CertView.of(cert);
		assertEquals("id-1", view.getId());
		assertEquals("a.example.com", view.getDomain());
		assertEquals("pem-path", view.getPem());
		assertEquals("key-path", view.getKey());
		assertEquals("acc", view.getCfAccountId());
		assertEquals("zone", view.getCfZoneId());
		assertEquals(1700000000000L, view.getMakeTime());
	}

	@Test
	void ofNullIsNull() {
		assertNull(CertView.of(null));
	}

	@Test
	void secretFieldsMatchCert() throws Exception {
		assertEquals(17, SECRETS.size());
		assertEquals(CertView.SECRET_FIELDS, SECRETS);
		for (String secret : SECRETS) {
			assertNotNull(Cert.class.getDeclaredField(secret), secret);
		}
		assertFalse(SECRETS.contains("cfAccountId"));
		assertFalse(SECRETS.contains("cfZoneId"));
	}
}
