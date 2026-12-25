package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

import javax.xml.parsers.DocumentBuilderFactory;

import org.junit.jupiter.api.Test;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

/** E-556：教學圖的三份本機 SVG */
class HelpImageSvgTest {

	private static final List<String> LANGS = List.of("zh", "zh_TW", "en_US");
	private static final Pattern CJK = Pattern.compile("[\\u3400-\\u9fff\\uff00-\\uffef]");

	private static String read(String lang) throws Exception {
		try (InputStream in = HelpImageSvgTest.class.getResourceAsStream("/static/img/help/" + lang + ".svg")) {
			assertNotNull(in, lang);
			return new String(in.readAllBytes(), StandardCharsets.UTF_8);
		}
	}

	private static Element parse(String lang) throws Exception {
		return DocumentBuilderFactory.newInstance().newDocumentBuilder()
				.parse(new ByteArrayInputStream(read(lang).getBytes(StandardCharsets.UTF_8))).getDocumentElement();
	}

	@Test
	void threeFilesShareViewBox() throws Exception {
		for (String lang : LANGS) {
			Element root = parse(lang);
			assertEquals("svg", root.getTagName(), lang);
			assertEquals("0 0 3402 1302", root.getAttribute("viewBox"), lang);
		}
	}

	@Test
	void noExternalOrScriptContent() throws Exception {
		for (String lang : LANGS) {
			String svg = read(lang);
			for (String banned : List.of("<image", "<script", "@import", "url(", "href=")) {
				assertFalse(svg.contains(banned), lang + " " + banned);
			}
		}
	}

	@Test
	void englishHasNoCjk() throws Exception {
		assertFalse(CJK.matcher(read("en_US")).find());
	}

	@Test
	void eachHasCentralTitleAndFourBranches() throws Exception {
		for (String lang : LANGS) {
			NodeList nodes = parse(lang).getElementsByTagName("text");
			List<String> texts = new ArrayList<>();
			for (int i = 0; i < nodes.getLength(); i++) {
				texts.add(nodes.item(i).getTextContent());
			}
			assertTrue(texts.contains("nginxWebUI"), lang);
			for (int branch = 1; branch <= 4; branch++) {
				String prefix = branch + (lang.equals("en_US") ? ". " : "、");
				assertEquals(1, texts.stream().filter(text -> text.startsWith(prefix)).count(), lang + " " + prefix);
			}
		}
	}
}
