package com.cym.utils;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import org.junit.jupiter.api.Test;

import com.github.odiszapc.nginxparser.NgxBlock;
import com.github.odiszapc.nginxparser.NgxConfig;
import com.github.odiszapc.nginxparser.NgxDumper;
import com.github.odiszapc.nginxparser.NgxParam;

class ToolUtilsTest {

	@Test
	void handleConfRemovesSemicolonAfterOpeningBraceAtLineEnd() {
		assertEquals("if ($a = 1) {\n    return 401;", ToolUtils.handleConf("if ($a = 1) {;\n    return 401;"));
		assertEquals("if ($a = 1) {", ToolUtils.handleConf("if ($a = 1) {;  "));
	}

	@Test
	void handleConfKeepsBraceSemicolonInsideLine() {
		// 不在行尾的 "{;" （例如引號裡的正則）不動
		assertEquals("set $x \"a{;b\";", ToolUtils.handleConf("set $x \"a{;b\";"));
	}

	@Test
	void handleConfKeepsExistingClosingBraceRule() {
		assertEquals("    return 401;\n  }", ToolUtils.handleConf("    return 401;\n};"));
	}

	@Test
	void formatConfIndentsNestedBlocks() {
		assertEquals("location / {\n    if ($a) {\n        return 401;\n    }\n}",
				ToolUtils.formatConf("location / {\nif ($a) {\nreturn 401;\n}\n}"));
	}

	/** E-535 截圖情境：批量輸入把 if 區塊拆成三筆參數，產生的 conf 不能有 "{;"、"} ;"、"};" */
	@Test
	void lineByLineIfBlockParamsRenderValidConf() {
		NgxConfig config = new NgxConfig();
		NgxBlock location = new NgxBlock();
		location.addValue("location");
		location.addValue("/");
		addParam(location, ConfValueUtils.buildParamLine("if", "($http_authorization !~ \"^Bearer (xxx|yyy)$\") {"));
		addParam(location, ConfValueUtils.buildParamLine("return", "401"));
		addParam(location, ConfValueUtils.buildParamLine("}", ""));
		config.addEntry(location);

		String conf = ToolUtils.formatConf(ToolUtils.handleConf(new NgxDumper(config).dump()));

		assertFalse(conf.contains("{;"), conf);
		assertFalse(conf.contains("} ;"), conf);
		assertFalse(conf.contains("};"), conf);
		assertEquals("location / {\n"
				+ "    if ($http_authorization !~ \"^Bearer (xxx|yyy)$\") {\n"
				+ "        return 401;\n"
				+ "    }\n"
				+ "}", conf);
	}

	/** 整段 if 區塊放在同一筆參數的值裡（手動輸入的形狀）維持正確 */
	@Test
	void singleParamIfBlockRendersValidConf() {
		NgxConfig config = new NgxConfig();
		NgxBlock location = new NgxBlock();
		location.addValue("location");
		location.addValue("/");
		addParam(location, ConfValueUtils.buildParamLine("if", "($a = 1) {\n    return 401;\n}"));
		config.addEntry(location);

		String conf = ToolUtils.formatConf(ToolUtils.handleConf(new NgxDumper(config).dump()));

		assertEquals("location / {\n    if ($a = 1) {\n        return 401;\n    }\n}", conf);
	}

	private static void addParam(NgxBlock block, String line) {
		NgxParam param = new NgxParam();
		param.addValue(line);
		block.addEntry(param);
	}
}
