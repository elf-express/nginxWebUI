package com.cym.utils;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class MessageArgs {
	private static final Pattern PLACEHOLDER = Pattern.compile("\\{([0-9]+)\\}");

	private MessageArgs() {
	}

	/** Replace indexed placeholders once, treating user-provided values as literal text. */
	public static String fillArgs(String pattern, Object... args) {
		if (pattern == null) return "";
		return PLACEHOLDER.matcher(pattern).replaceAll(match -> {
			try {
				int index = Integer.parseInt(match.group(1));
				return index < args.length ? Matcher.quoteReplacement(String.valueOf(args[index])) : match.group();
			} catch (NumberFormatException oversizedIndex) {
				return match.group();
			}
		});
	}
}
