package com.cym.config;

import java.util.Map;
import java.util.Set;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.model.Remote;
import com.cym.service.RemoteService;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.http.HtmlUtil;
import cn.hutool.http.HttpUtil;

/**
 * 轉發後台頁面到遠端節點前的版本比對（E-820）。
 * 判斷規則與切換節點（RemoteController.change）相同：版本字串完全相等才算同版。
 */
@Component
public class NodeVersionGate {
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);

	/** 轉發前要比對版本的頁面（{@link AppFilter#normalizedPath} 之後的樣子）；資料端點不在內 */
	static final Set<String> PAGE_PATHS = Set.of(
			"/adminpage/crowdsecguard",
			"/adminpage/basic", "/adminpage/conf", "/adminpage/export", "/adminpage/http", "/adminpage/log",
			"/adminpage/log/tail", "/adminpage/monitor", "/adminpage/operatelog", "/adminpage/protectioncert",
			"/adminpage/server", "/adminpage/siteresource", "/adminpage/stream", "/adminpage/template",
			"/adminpage/upstream", "/adminpage/www", "/adminpage/password", "/adminpage/cert", "/adminpage/denyallow",
			"/adminpage/bak");

	// 不載入任何外部檔：節點版本不同時，不能依賴前端資源。%1$s 是提示（標題共用），%2$s 是按鈕文字
	private static final String NOTICE_HTML = """
			<!DOCTYPE html>
			<html>
			<head>
			<meta charset="utf-8">
			<meta name="viewport" content="width=device-width, initial-scale=1">
			<title>%1$s</title>
			<style>
			body { margin: 0; padding: 48px 16px; background: #f5f5f5; color: #333; font: 16px/1.5 sans-serif; }
			main { max-width: 420px; margin: 0 auto; padding: 24px; background: #fff; border-radius: 8px; text-align: center; }
			h1 { margin: 0; font-size: 20px; }
			button { padding: 8px 16px; font: inherit; cursor: pointer; }
			button:disabled { cursor: default; }
			</style>
			</head>
			<body>
			<main data-node-outdated>
			<h1>nginxWebUI</h1>
			<p role="alert">%1$s</p>
			<button type="button" data-back-to-local data-change-url="/adminPage/remote/change">%2$s</button>
			</main>
			<script>
			(function () {
				var button = document.querySelector('[data-back-to-local]');
				button.addEventListener('click', async function () {
					button.disabled = true;
					try {
						// token 可能在頁面開啟後換過，送出當下才讀
						var match = document.cookie.match(/(?:^|;\\s*)NWUI_CSRF=([^;]*)/);
						var response = await fetch(button.dataset.changeUrl, {
							method: 'POST',
							body: new URLSearchParams({ id: 'local', _csrf: match ? decodeURIComponent(match[1]) : '' })
						});
						if ((await response.json()).success === true) {
							location.reload();
							return;
						}
					} catch (e) {
						// 連不上或回的不是 JSON：和失敗一樣，讓按鈕恢復可按
					}
					button.disabled = false;
				});
			})();
			</script>
			</body>
			</html>
			""";

	/** 判定結果 */
	public enum Verdict {
		SAME, OUTDATED, UNREACHABLE
	}

	@Inject
	MessageUtils m;
	@Inject
	VersionConfig versionConfig;

	public static boolean isNodePage(String path) {
		return PAGE_PATHS.contains(AppFilter.normalizedPath(path));
	}

	/** 問節點現在的版本；連不上或回應裡沒有版本時回 null */
	String probe(Remote remote) {
		try {
			String body = HttpUtil.post(RemoteService.nodeUrl(remote, "/adminPage/remote/version"),
					Map.of("creditKey", remote.getCreditKey()), 1000);
			var version = JSON.readTree(body).path("version");
			return version.isTextual() && !version.textValue().isBlank() ? version.textValue() : null;
		} catch (Exception e) {
			return null;
		}
	}

	public Verdict check(Remote remote) {
		String version = probe(remote);
		if (version == null) {
			return Verdict.UNREACHABLE;
		}
		return version.equals(versionConfig.currentVersion) ? Verdict.SAME : Verdict.OUTDATED;
	}

	/** 節點版本不同時的提示頁；不含節點的名稱與版本 */
	public String noticeHtml() {
		return NOTICE_HTML.formatted(HtmlUtil.escape(m.get("shellStr.nodeOutdated")), HtmlUtil.escape(m.get("shellStr.backToLocal")));
	}
}
