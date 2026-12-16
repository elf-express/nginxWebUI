package com.cym.model;

public final class Version {
	private final String version;
	private final String url;

	public Version(String version, String url) {
		this.version = version;
		this.url = url;
	}

	public String getVersion() {
		return version;
	}

	public String getUrl() {
		return url;
	}
}
