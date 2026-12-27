package com.cym.ext;

/** 日誌清單的一筆。source 是 auto 或 manual，role 是 access 或 error。 */
public class LogEntry {
	private final String id;
	private final String path;
	private final String source;
	private final String role;

	public LogEntry(String id, String path, String source, String role) {
		this.id = id;
		this.path = path;
		this.source = source;
		this.role = role;
	}

	public String getId() {
		return id;
	}

	public String getPath() {
		return path;
	}

	public String getSource() {
		return source;
	}

	public String getRole() {
		return role;
	}
}
