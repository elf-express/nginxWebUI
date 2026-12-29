package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Set;
import java.util.regex.Pattern;

import org.junit.jupiter.api.Test;

import com.cym.config.NodeVersionGate.Verdict;
import com.cym.model.Remote;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** 轉發後台頁面前的節點版本比對，以及版本不同時的提示頁（E-820） */
class NodeVersionGateTest {
	private static final Pattern EXTERNAL_LOAD = Pattern.compile("\\b(src|href)\\s*=|url\\(", Pattern.CASE_INSENSITIVE);

	@Test
	void pagePathsAreTheNineteenPages() {
		assertEquals(Set.of(
				"/adminpage/crowdsecguard",
				"/adminpage/basic", "/adminpage/conf", "/adminpage/export", "/adminpage/http", "/adminpage/log",
				"/adminpage/log/tail", "/adminpage/monitor", "/adminpage/operatelog", "/adminpage/protectioncert",
				"/adminpage/server", "/adminpage/siteresource", "/adminpage/stream", "/adminpage/template",
				"/adminpage/upstream", "/adminpage/www", "/adminpage/password", "/adminpage/cert", "/adminpage/denyallow",
				"/adminpage/bak"), NodeVersionGate.PAGE_PATHS);
		assertTrue(NodeVersionGate.isNodePage("/adminPage/log/tail"));
		assertFalse(NodeVersionGate.isNodePage("/adminPage/server/pageData"));
		assertTrue(NodeVersionGate.isNodePage("/adminPage/crowdsecGuard"));
		assertFalse(NodeVersionGate.isNodePage("/adminPage/crowdsecGuard/servers"));
		assertFalse(NodeVersionGate.isNodePage(null));
	}

	@Test
	void verdictFollowsChangeRule() {
		assertEquals(Verdict.SAME, verdictOf("5.8.9"));
		assertEquals(Verdict.OUTDATED, verdictOf("5.8.10"));
		assertEquals(Verdict.OUTDATED, verdictOf("v5.8.9"));
		assertEquals(Verdict.UNREACHABLE, verdictOf(null));
	}

	@Test
	void noticeEscapesValuesAndLoadsNothing() {
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", new InMemorySqlHelper());
		MessageUtils messages = TestMessages.load();
		messages.setSettingService(settingService);
		NodeVersionGate gate = new NodeVersionGate();
		gate.m = messages;

		String html = gate.noticeHtml();
		assertTrue(html.contains("节点版本过旧，请先升级"), html);
		assertFalse(EXTERNAL_LOAD.matcher(html).find(), html);
		assertTrue(html.contains("data-change-url=\"/adminPage/remote/change\""), html);

		gate.m = new MessageUtils() {
			@Override
			public String get(String msgKey) {
				return "<b>\"&";
			}
		};
		String escaped = gate.noticeHtml();
		assertTrue(escaped.contains("&lt;b&gt;&quot;&amp;"), escaped);
		assertFalse(escaped.contains("<b>"), escaped);
	}

	/** 節點回報這個版本時的判定；主控是 5.8.9 */
	private static Verdict verdictOf(String nodeVersion) {
		NodeVersionGate gate = new NodeVersionGate() {
			@Override
			String probe(Remote remote) {
				return nodeVersion;
			}
		};
		gate.versionConfig = new VersionConfig();
		gate.versionConfig.currentVersion = "5.8.9";
		return gate.check(new Remote());
	}
}
