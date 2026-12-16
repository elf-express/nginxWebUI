package com.cym.utils;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

import com.cym.model.Version;

import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

public final class ReleaseVersion {
	private static final String SEGMENTS = "(\\d{1,9})\\.(\\d{1,9})\\.(\\d{1,9})";
	private static final Pattern TAG = Pattern.compile("v?" + SEGMENTS);
	private static final Pattern CURRENT = Pattern.compile(SEGMENTS);
	private static final Pattern RELEASE_URL = Pattern.compile("https://github\\.com/elf-express/nginxWebUI/releases/[A-Za-z0-9._/-]+");

	private ReleaseVersion() {
	}

	public record Release(String tagName, String htmlUrl) {
	}

	public static Release parse(String body) {
		if (body == null || !JSONUtil.isTypeJSONObject(body)) {
			return null;
		}
		try {
			JSONObject object = JSONUtil.parseObj(body);
			if (object.get("tag_name") instanceof String tag && object.get("html_url") instanceof String url) {
				return new Release(tag, url);
			}
		} catch (RuntimeException e) {
			return null;
		}
		return null;
	}

	public static boolean isNewer(String tagName, String currentVersion) {
		if (tagName == null || currentVersion == null) {
			return false;
		}
		Matcher tag = TAG.matcher(tagName);
		Matcher current = CURRENT.matcher(currentVersion);
		if (!tag.matches() || !current.matches()) {
			return false;
		}
		for (int i = 1; i <= 3; i++) {
			long next = Long.parseLong(tag.group(i));
			long installed = Long.parseLong(current.group(i));
			if (next != installed) {
				return next > installed;
			}
		}
		return false;
	}

	public static boolean isReleaseUrl(String url) {
		if (url == null || !RELEASE_URL.matcher(url).matches()) {
			return false;
		}
		for (String part : url.split("/")) {
			if (part.equals(".") || part.equals("..")) {
				return false;
			}
		}
		return true;
	}

	public static Version toNewVersion(Release release, String currentVersion) {
		if (release == null || !isNewer(release.tagName(), currentVersion) || !isReleaseUrl(release.htmlUrl())) {
			return null;
		}
		String tag = release.tagName();
		return new Version(tag.startsWith("v") ? tag.substring(1) : tag, release.htmlUrl());
	}
}
