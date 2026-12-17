package com.cym.service;

/** A failed package write may have already replaced data in earlier segments. */
public class AsycPackWriteException extends RuntimeException {
	private static final long serialVersionUID = 1L;

	private final String segment;

	public AsycPackWriteException(String segment, Throwable cause) {
		super(segment, cause);
		this.segment = segment;
	}

	public String getSegment() {
		return segment;
	}
}
