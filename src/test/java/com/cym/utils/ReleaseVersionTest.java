package com.cym.utils;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.utils.ReleaseVersion.Release;

class ReleaseVersionTest {
	private static final String ROOT = "https://github.com/elf-express/nginxWebUI/releases/";
	private static final String URL = ROOT + "tag/v9.9.9";

	@Test
	void newerByNumericSegments() {
		for (String tag : List.of("v5.8.10", "v5.10.0", "v6.0.0", "5.8.10")) {
			assertTrue(ReleaseVersion.isNewer(tag, "5.8.9"), tag);
		}
	}

	@Test
	void notNewer() {
		for (String tag : List.of("v5.8.9", "5.8.9", "v5.8.8", "v4.10.0")) {
			assertFalse(ReleaseVersion.isNewer(tag, "5.8.9"), tag);
		}
	}

	@Test
	void badTagIsNotNewer() {
		for (String tag : new String[]{"latest", "v5.9", "v5.9.0-rc1", "v5.9.0 ", "V5.9.0", "v1234567890.0.0", null}) {
			assertFalse(ReleaseVersion.isNewer(tag, "5.8.9"), tag);
		}
	}

	@Test
	void badCurrentIsNotNewer() {
		for (String version : new String[]{"5.9.0-SNAPSHOT", "v5.8.9", "", null}) {
			assertFalse(ReleaseVersion.isNewer("v9.9.9", version), version);
		}
	}

	@Test
	void leadingZerosCompareNumerically() {
		assertTrue(ReleaseVersion.isNewer("v05.08.010", "5.8.9"));
		assertEquals("05.08.010", ReleaseVersion.toNewVersion(new Release("v05.08.010", URL), "5.8.9").getVersion());
	}

	@Test
	void nineDigitSegmentsDoNotOverflow() {
		assertTrue(ReleaseVersion.isNewer("v999999999.0.0", "5.8.9"));
	}

	@Test
	void releaseUrlAccepted() {
		assertTrue(ReleaseVersion.isReleaseUrl(URL));
	}

	@Test
	void releaseUrlRejected() {
		for (String url : new String[]{URL.replace("https", "http"), URL.replace("elf-express", "cym1102"),
				URL + "?x=1", URL + "\"", URL + " ", URL + "#", URL.replace("releases/", "releasesX/"),
				URL.replace("github.com", "github.com.evil.test"), ROOT + "../../other/x", ROOT + "./tag/v1", ROOT, null}) {
			assertFalse(ReleaseVersion.isReleaseUrl(url), url);
		}
	}

	@Test
	void parseRequiresStringFields() {
		for (String value : List.of("590", "null", "true", "{}")) {
			assertNull(ReleaseVersion.parse("{\"tag_name\":" + value + ",\"html_url\":\"link\"}"));
		}
		assertNull(ReleaseVersion.parse("{\"tag_name\":\"v9.9.9\",\"html_url\":42}"));
		assertEquals(new Release("tag", "link"), ReleaseVersion.parse("{\"tag_name\":\"tag\",\"html_url\":\"link\",\"extra\":1}"));
	}

	@Test
	void parseRejectsNonObject() {
		for (String body : new String[]{"<html>login</html>", "[]", "", null, "{", "{}"}) {
			assertNull(ReleaseVersion.parse(body));
		}
	}

	@Test
	void toNewVersionDropsVAndKeepsUrl() {
		var version = ReleaseVersion.toNewVersion(new Release("v9.9.9", URL), "5.8.9");
		assertEquals("9.9.9", version.getVersion());
		assertEquals(URL, version.getUrl());
		assertNull(ReleaseVersion.toNewVersion(new Release("v9.9.9", "bad"), "5.8.9"));
		assertNull(ReleaseVersion.toNewVersion(null, "5.8.9"));
	}
}
