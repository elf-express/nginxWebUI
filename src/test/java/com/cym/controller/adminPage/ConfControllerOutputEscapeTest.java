package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.ConfExt;
import com.cym.ext.NginxTestResult;
import com.cym.service.ConfService;
import com.cym.service.HaAppliedConf;
import com.cym.service.HaAutoSyncService;
import com.cym.service.NginxTestService;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;

/** E-633：指令與 nginx 輸出在後端先跳脫；成敗判斷看原始輸出，i18n 訊息不跳脫。 */
class ConfControllerOutputEscapeTest {
	static final String EMERG = "nginx: [emerg] unknown directive \"foo\" <img src=x onerror=window.__x=1>\n";

	@TempDir Path tmp;
	final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
	final MessageUtils m = TestMessages.load();
	final ConfController controller = new ConfController();
	ConfControllerCheckTest.StubNginxTest stub;
	String conf;

	@BeforeEach
	void setUp() throws Exception {
		conf = Files.writeString(tmp.resolve("nginx.conf"), "events {}").toString().replace('\\', '/');
		settings.set("nginxExe", "nginx");
		settings.set("nginxDir", "");
		settings.set("nginxPath", conf);
		controller.settingService = settings;
		controller.haAutoSyncService = new HaAutoSyncService() {
			@Override public void trigger() {
			}
		};
		controller.haAppliedConf = new HaAppliedConf() {
			@Override public Map<String, String> beforeReload() {
				return null;
			}
		};
		m.setSettingService(settings);
		ReflectUtil.setFieldValue(controller, "m", m);
		stub = new ConfControllerCheckTest.StubNginxTest();
		controller.nginxTestService = stub;
	}

	private static String json(String main) {
		return "{\"nginxContent\":\"" + Base64.encode(main) + "\",\"subContent\":[],\"subName\":[]}";
	}

	private void prepareCheckBase() {
		controller.confService = new ConfService() {
			@Override public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
				ConfExt ext = new ConfExt();
				ext.setConf("events {}");
				ext.setFileList(List.of());
				return ext;
			}
		};
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = tmp.toString().replace('\\', '/') + "/";
		ReflectUtil.setFieldValue(controller, "homeConfig", homeConfig);
	}

	@Test
	void checkDetailAndCheckEscapeOutput() {
		stub.next = new NginxTestResult(false, "nginx -t -c /h/temp/nginx.conf", EMERG);
		Map<?, ?> obj = (Map<?, ?>) controller.checkDetail(null, "nginx", "", json("x")).getObj();
		assertEquals(Boolean.FALSE, obj.get("passed"));
		assertEquals(Boolean.FALSE, obj.get("timedOut"));
		String html = (String) obj.get("html");
		assertTrue(html.startsWith("<span class='blue'>"));
		assertTrue(html.contains("&lt;img"));
		assertTrue(html.contains("&quot;foo&quot;"));
		assertFalse(html.contains("<img"));
		assertEquals(html, controller.check(null, "nginx", "", json("x")).getObj());
	}

	@Test
	void checkDetailEscapesTimedOutPartialOutput() {
		stub.next = new NginxTestResult(false, "nginx -t", "<u>part</u>", true);
		Map<?, ?> obj = (Map<?, ?>) controller.checkDetail(null, "nginx", "", json("x")).getObj();
		assertEquals(Boolean.TRUE, obj.get("timedOut"));
		String html = (String) obj.get("html");
		assertTrue(html.contains(m.get("confStr.verifyTimeout")));
		assertTrue(html.contains("&lt;u&gt;part&lt;/u&gt;"));
		assertFalse(html.contains("<u>"));
	}

	@Test
	void checkHtmlEscapesCommand() {
		String html = controller.checkHtml(new NginxTestResult(true, "nginx -t -c /h/<b>/nginx.conf", "ok"));
		assertTrue(html.startsWith("<span class='blue'>nginx -t -c /h/&lt;b&gt;/nginx.conf</span><br>"));
	}

	@Test
	void checkBaseEscapesOutput() {
		prepareCheckBase();
		controller.checkBaseExec = cmd -> "nginx: [emerg] <b>x</b> \"q\"\nline2";
		JsonResult result = controller.checkBase();
		assertFalse(result.isSuccess());
		assertTrue(result.getMsg().contains("&lt;b&gt;x&lt;/b&gt; &quot;q&quot;<br>line2"));
		assertFalse(result.getMsg().contains("<b>"));
	}

	@Test
	void checkBaseEscapesExceptionText() {
		prepareCheckBase();
		controller.checkBaseExec = cmd -> { throw new IllegalStateException("<i>boom</i>\nsecond"); };
		JsonResult result = controller.checkBase();
		assertFalse(result.isSuccess());
		assertTrue(result.getMsg().contains("&lt;i&gt;boom&lt;/i&gt;<br>second"));
		assertFalse(result.getMsg().contains("<i>"));
	}

	@Test
	void checkBaseTimeoutKeepsStructure() {
		prepareCheckBase();
		List<String> cmds = new ArrayList<>();
		controller.checkBaseExec = cmd -> {
			cmds.add(cmd);
			throw new NginxTestService.NginxTimeoutException("t", "<u>part</u>");
		};
		JsonResult result = controller.checkBase();
		assertFalse(result.isSuccess());
		assertEquals(1, cmds.size());
		assertEquals("<span class='blue'>" + cmds.get(0) + "</span><br>" + m.get("confStr.verifyTimeout"), result.getMsg());
		assertFalse(result.getMsg().contains("part"));
	}

	@Test
	void reloadEscapesOutput() {
		controller.reloadExec = cmd -> "nginx: [emerg] <b>bad</b> in \"x\"\n";
		JsonResult failed = controller.reload(null, null, null);
		assertTrue(failed.isSuccess());
		String obj = (String) failed.getObj();
		assertTrue(obj.startsWith("<span class='blue'>nginx -s reload -c "));
		assertTrue(obj.contains(m.get("confStr.reloadFail")));
		assertTrue(obj.contains("&lt;b&gt;bad&lt;/b&gt; in &quot;x&quot;<br>"));
		assertFalse(obj.contains("<b>"));

		controller.reloadExec = cmd -> "signal <ok>";
		obj = (String) controller.reload(null, null, null).getObj();
		assertTrue(obj.contains(m.get("confStr.reloadSuccess")));
		assertTrue(obj.contains("signal &lt;ok&gt;"));
		assertTrue(controller.reload(null, null, null).isSuccess());
	}

	@Test
	void reloadKeepsMayNotRunLiteralAfterEscapedOutput() {
		settings.set("lang", "en_US");
		controller.reloadExec = cmd -> "nginx: [error] open() \"/run/nginx.pid\" failed <x>\n";
		String obj = (String) controller.reload(null, null, null).getObj();
		String mayNotRun = m.get("confStr.mayNotRun");
		assertTrue(mayNotRun.contains("'"));
		assertTrue(obj.contains("&quot;/run/nginx.pid&quot; failed &lt;x&gt;<br>"));
		assertTrue(obj.endsWith(mayNotRun));
	}

	@Test
	void reloadEscapesExceptionText() {
		controller.reloadExec = cmd -> { throw new IllegalStateException("<i>boom</i>\nsecond"); };
		JsonResult result = controller.reload(null, null, null);
		assertTrue(result.isSuccess());
		assertEquals(m.get("confStr.reloadFail") + "<br>&lt;i&gt;boom&lt;/i&gt;<br>second", result.getObj());
	}

	@Test
	void reloadExceptionWithoutMessageStillAnswers() {
		controller.reloadExec = cmd -> { throw new IllegalStateException(); };
		JsonResult result = controller.reload(null, null, null);
		assertTrue(result.isSuccess());
		assertEquals(m.get("confStr.reloadFail") + "<br>", result.getObj());
	}

	@Test
	void runCmdEscapesOutput() {
		controller.cmdExec = cmd -> "<b>out</b>\nstarting";
		JsonResult ok = controller.runCmd("pkill nginx", null);
		assertTrue(ok.isSuccess());
		assertEquals("<span class='blue'>pkill nginx</span><br>" + m.get("confStr.runSuccess") + "<br>&lt;b&gt;out&lt;/b&gt;<br>starting", ok.getObj());
		controller.cmdExec = cmd -> "<b>bad</b>";
		JsonResult bad = controller.runCmd("pkill nginx", null);
		assertTrue(bad.isSuccess());
		String obj = (String) bad.getObj();
		assertTrue(obj.contains(m.get("confStr.runFail")));
		assertTrue(obj.contains("&lt;b&gt;bad&lt;/b&gt;"));
		assertFalse(obj.contains("<b>"));
	}

	@Test
	void runCmdEscapesExceptionText() {
		controller.cmdExec = cmd -> { throw new IllegalStateException("<i>boom</i>\nsecond"); };
		JsonResult result = controller.runCmd("pkill nginx", null);
		assertTrue(result.isSuccess());
		assertEquals(m.get("confStr.runFail") + "<br>&lt;i&gt;boom&lt;/i&gt;<br>second", result.getObj());
	}

	@Test
	void replaceUnexpectedExceptionOnlyReturnsError3() {
		controller.confService = new ConfService() {
			@Override public void replace(String nginxPath, String nginxContent, List<String> subContent, List<String> subName, Boolean isReplace, String adminName) {
				throw new IllegalStateException("<b>x</b>");
			}
		};
		JsonResult result = controller.replace(json("x"), "tester");
		assertFalse(result.isSuccess());
		assertEquals(m.get("confStr.error3"), result.getMsg());
	}
}
