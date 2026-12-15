package com.cym.ext;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.function.UnaryOperator;

import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonToken;
import com.fasterxml.jackson.core.StreamReadFeature;

/** conf 頁 buildJson() 送來的設定：主檔與 conf.d 子檔（內容為 Base64 UTF-8） */
public record ConfPayload(String nginxContent, List<String> subContent, List<String> subName) {
	private static final JsonFactory JSON = JsonFactory.builder().enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION).build();

	public static final class Invalid extends IllegalArgumentException {
		public Invalid() {
			super("Invalid configuration payload");
		}
	}

	public record Submission(String nginxPath, ConfPayload payload) {}

	public static ConfPayload parse(String json) {
		return parseSubmission(json).payload();
	}

	public static Submission parseSubmission(String json) {
		return parseSubmission(json, false);
	}

	public static Submission parseSubmission(String json, boolean requireMainContent) {
		if (json == null) {
			throw new Invalid();
		}
		try (JsonParser parser = JSON.createParser(json)) {
			if (parser.nextToken() != JsonToken.START_OBJECT) {
				throw new Invalid();
			}
			String path = null;
			String main = requireMainContent ? null : "";
			List<String> names = null;
			List<String> contents = null;
			while (parser.nextToken() == JsonToken.FIELD_NAME) {
				String key = parser.currentName();
				parser.nextToken();
				switch (key) {
					case "nginxPath" -> path = string(parser);
					case "nginxContent" -> main = decode(string(parser));
					case "subName" -> names = readArray(parser, UnaryOperator.identity());
					case "subContent" -> contents = readArray(parser, ConfPayload::decode);
					default -> parser.skipChildren();
				}
			}
			if (main == null || parser.currentToken() != JsonToken.END_OBJECT || parser.nextToken() != null) {
				throw new Invalid();
			}
			if (names == null && contents == null) {
				return new Submission(path, new ConfPayload(main, List.of(), List.of()));
			}
			if (names == null || contents == null || names.size() != contents.size()) {
				throw new Invalid();
			}
			return new Submission(path, new ConfPayload(main, contents, names));
		} catch (IOException e) {
			throw new Invalid();
		}
	}

	private static List<String> readArray(JsonParser parser, UnaryOperator<String> decodeValue) throws IOException {
		if (parser.currentToken() != JsonToken.START_ARRAY) {
			throw new Invalid();
		}
		List<String> values = new ArrayList<>();
		while (parser.nextToken() != JsonToken.END_ARRAY) {
			values.add(decodeValue.apply(string(parser)));
		}
		return values;
	}

	private static String string(JsonParser parser) throws IOException {
		if (parser.currentToken() != JsonToken.VALUE_STRING) {
			throw new Invalid();
		}
		return parser.getText();
	}

	private static String decode(String value) {
		try {
			Base64.Decoder decoder = value.indexOf('-') >= 0 || value.indexOf('_') >= 0
					? Base64.getUrlDecoder() : Base64.getDecoder();
			return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(decoder.decode(value))).toString();
		} catch (IllegalArgumentException | CharacterCodingException e) {
			throw new Invalid();
		}
	}
}
