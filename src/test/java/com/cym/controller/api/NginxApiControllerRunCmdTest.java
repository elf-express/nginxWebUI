package com.cym.controller.api;

import static org.junit.jupiter.api.Assertions.*;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import com.cym.controller.adminPage.ConfController;
import com.cym.service.SettingService;
import com.cym.utils.JsonResult;

/** E-633：API 的指令輸出維持純文字（去標籤後只還原一層實體）。 */
class NginxApiControllerRunCmdTest {
	private NginxApiController apiReturning(String inner) {
		NginxApiController api = new NginxApiController();
		api.confController = new ConfController() {
			@Override public JsonResult runCmd(String cmd, String type) {
				return renderSuccess(inner);
			}
		};
		return api;
	}

	@Test
	void runNginxCmdStripsTagsThenDecodesOneLayer() {
		String obj = apiReturning("<span class='blue'>x</span><br>a &lt;b&gt; &quot;c&quot;").runNginxCmd("pkill nginx").getObj().toString();
		assertTrue(obj.contains("a <b> \"c\""));
		assertFalse(obj.contains("&lt;"));
		assertFalse(obj.contains("<span"));
		assertEquals("a &lt; b", apiReturning("a &amp;lt; b").runNginxCmd("pkill nginx").getObj());
	}

	@Test
	void startCmdMenuIsUnchanged() {
		Map<String, String> values = new HashMap<>(Map.of("nginxExe", "nginx", "nginxPath", "/etc/nginx/nginx.conf", "nginxDir", ""));
		NginxApiController api = new NginxApiController();
		api.settingService = new SettingService() {
			@Override public String get(String key) { return values.get(key); }
		};
		assertEquals(List.of("nginx -c /etc/nginx/nginx.conf", "systemctl start nginx", "service nginx start"), api.getNginxStartCmd().getObj());
	}
}
