package com.cym.controller.adminPage;

import java.net.MalformedURLException;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.LinkedHashMap;
import java.util.Map;

import cn.hutool.core.lang.UUID;
import cn.hutool.core.net.url.UrlBuilder;
import cn.hutool.core.util.StrUtil;
import cn.hutool.http.HttpRequest;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import cn.hutool.json.JSONUtil;
import com.cym.config.AdminCsrfGuard;
import com.cym.config.SameSiteCookies;
import com.cym.config.SsoReconfirmMigration;
import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.GroupService;
import com.cym.service.SettingService;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.utils.*;
import com.jayway.jsonpath.JsonPath;
import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.Cookie;
import org.noear.solon.core.handle.ModelAndView;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

@Controller
@Mapping("/adminPage/sso")
public class SSOController extends BaseController {
	static final String STATE_COOKIE = SameSiteCookies.SSO_STATE_COOKIE;
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	AdminService adminService;
	@Inject
	SettingService settingService;
	@Inject
	SendMailUtils sendCloudUtils;
	@Inject
	AuthUtils authUtils;
	@Inject
	GroupService groupService;
	@Inject
	RemoteController remoteController;

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, String legacy) {
		if (!"1".equals(legacy)) {
			modelAndView.view("/adminPage/sso/spa.html");
			return modelAndView;
		}

		modelAndView.put("codeUrl", settingService.get("sso_codeUrl"));
		modelAndView.put("tokenUrl", settingService.get("sso_tokenUrl"));
		modelAndView.put("userinfoUrl", settingService.get("sso_userinfoUrl"));
		modelAndView.put("jsonpath", settingService.get("sso_jsonpath"));
		modelAndView.put("clientID", settingService.get("sso_clientID"));
		modelAndView.put("clientSecret", settingService.get("sso_clientSecret"));
		modelAndView.view("/adminPage/sso/index.html");
		return modelAndView;
	}

	@Mapping("pageData")
	public JsonResult pageData() {
		return renderSuccess(Map.of(
				"codeUrl", StrUtil.nullToEmpty(settingService.get("sso_codeUrl")),
				"tokenUrl", StrUtil.nullToEmpty(settingService.get("sso_tokenUrl")),
				"userinfoUrl", StrUtil.nullToEmpty(settingService.get("sso_userinfoUrl")),
				"jsonpath", StrUtil.nullToEmpty(settingService.get("sso_jsonpath")),
				"clientID", StrUtil.nullToEmpty(settingService.get("sso_clientID")),
				"needsResave", "1".equals(settingService.get(SsoReconfirmMigration.NEEDS_RESAVE)),
				"clientSecretSet", StrUtil.isNotEmpty(settingService.get("sso_clientSecret"))));
	}

	@Mapping("save")
	public JsonResult save(String codeUrl, String tokenUrl, String userinfoUrl, String jsonpath, String clientID, String clientSecret, String callbackUrl) {

		if (!validUrl(codeUrl, false)) return renderError(urlError("ssoStr.codeAddr"));
		if (!validUrl(tokenUrl, true)) return renderError(urlError("ssoStr.tokenAddr"));
		if (!validUrl(userinfoUrl, true)) return renderError(urlError("ssoStr.userinfoAddr"));
		if (!validUrl(callbackUrl, false)) return renderError(urlError("ssoStr.callbackAddr"));

		settingService.set("sso_codeUrl", codeUrl);
		settingService.set("sso_tokenUrl", tokenUrl);
		settingService.set("sso_userinfoUrl", userinfoUrl);
		settingService.set("sso_jsonpath", jsonpath);
		settingService.set("sso_clientID", clientID);
		if (StrUtil.isNotEmpty(clientSecret)) {
			settingService.set("sso_clientSecret", clientSecret);
		}
		settingService.set("sso_callbackUrl", callbackUrl);
		settingService.set(SsoReconfirmMigration.NEEDS_RESAVE, "");

		return renderSuccess();
	}

	private boolean validUrl(String value, boolean serverRequest) {
		if (StrUtil.isBlank(value)) return true;
		String url = value.trim();
		var verdict = serverRequest ? OutboundUrlGuard.check(url, OutboundUrlGuard.Parser.URL)
				: OutboundUrlGuard.checkSyntax(url, OutboundUrlGuard.Parser.URL);
		return verdict == OutboundUrlGuard.Verdict.OK || verdict == OutboundUrlGuard.Verdict.UNRESOLVABLE;
	}

	private String urlError(String labelKey) {
		return m.get("ssoStr.urlInvalid").replace("{0}", m.get(labelKey));
	}

	static boolean configured(SettingService settingService) {
		return !"1".equals(settingService.get(SsoReconfirmMigration.NEEDS_RESAVE))
				&& StrUtil.isNotBlank(settingService.get("sso_codeUrl"))
				&& StrUtil.isNotBlank(settingService.get("sso_tokenUrl"))
				&& StrUtil.isNotBlank(settingService.get("sso_userinfoUrl"))
				&& StrUtil.isNotBlank(settingService.get("sso_jsonpath"))
				&& StrUtil.isNotBlank(settingService.get("sso_clientID"))
				&& StrUtil.isNotBlank(settingService.get("sso_callbackUrl"));
	}

	private void outputError(Context ctx, String msg) {
		ctx.outputAsJson(JSONUtil.toJsonPrettyStr(renderError(msg)));
	}

	private static String enc(String value) {
		return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
	}

	private static boolean sameHost(String hostHeader, URL callback) {
		if (StrUtil.isEmpty(hostHeader)) return false;
		String defaultPort = ":" + callback.getDefaultPort();
		return StrUtil.removeSuffix(hostHeader, defaultPort)
				.equalsIgnoreCase(StrUtil.removeSuffix(callback.getAuthority(), defaultPort));
	}

	@Mapping("redirect")
	public void redirect(Context ctx) {
		if (!configured(settingService)) {
			outputError(ctx, m.get("ssoStr.notConfigured"));
			return;
		}

		String codeUrl = StrUtil.nullToEmpty(settingService.get("sso_codeUrl")).trim();
		String clientID = settingService.get("sso_clientID");
		String callbackUrl = StrUtil.nullToEmpty(settingService.get("sso_callbackUrl")).trim();

		if (OutboundUrlGuard.checkSyntax(codeUrl, OutboundUrlGuard.Parser.URL) != OutboundUrlGuard.Verdict.OK
				|| OutboundUrlGuard.checkSyntax(callbackUrl, OutboundUrlGuard.Parser.URL) != OutboundUrlGuard.Verdict.OK) {
			outputError(ctx, m.get("ssoStr.notConfigured"));
			return;
		}
		try {
			URL callback = new URL(callbackUrl);
			if (!sameHost(ctx.header("Host"), callback) && !"1".equals(ctx.param("hop"))) {
				ctx.redirect(callback.getProtocol() + "://" + callback.getAuthority() + "/adminPage/sso/redirect?hop=1");
				return;
			}
		} catch (MalformedURLException e) {
			outputError(ctx, m.get("ssoStr.notConfigured"));
			return;
		}

		String state = AdminCsrfGuard.newToken();
		ctx.cookieSet(new Cookie(STATE_COOKIE, state).path("/").httpOnly(true).maxAge(600));
		ctx.redirect(codeUrl + "?client_id=" + enc(clientID) + "&response_type=code&redirect_uri=" + enc(callbackUrl)
				+ "&oauth_timestamp=" + System.currentTimeMillis() + "&state=" + enc(state));
	}
	
	@Mapping("code")
	public void code(String code, Context ctx) {
		ctx.cookieSet(new Cookie(STATE_COOKIE, "").path("/").httpOnly(true).maxAge(0));
		if (!configured(settingService)) {
			outputError(ctx, m.get("ssoStr.notConfigured"));
			return;
		}

		String cookie = ctx.cookie(STATE_COOKIE);
		String state = ctx.param("state");
		if (StrUtil.isEmpty(cookie) || StrUtil.isEmpty(state)
				|| !MessageDigest.isEqual(cookie.getBytes(StandardCharsets.UTF_8), state.getBytes(StandardCharsets.UTF_8))) {
			outputError(ctx, m.get("ssoStr.stateInvalid"));
			return;
		}

		String tokenUrl = StrUtil.nullToEmpty(settingService.get("sso_tokenUrl")).trim();
		String userinfoUrl = StrUtil.nullToEmpty(settingService.get("sso_userinfoUrl")).trim();
		String jsonpath = settingService.get("sso_jsonpath");
		String clientID = settingService.get("sso_clientID");
		String clientSecret = settingService.get("sso_clientSecret");
		String callbackUrl = StrUtil.nullToEmpty(settingService.get("sso_callbackUrl")).trim();

		if (OutboundUrlGuard.check(tokenUrl, OutboundUrlGuard.Parser.URL) != OutboundUrlGuard.Verdict.OK) {
			outputError(ctx, urlError("ssoStr.tokenAddr"));
			return;
		}

		Map<String, Object> form = new LinkedHashMap<>();
		form.put("grant_type", "authorization_code");
		form.put("client_id", clientID);
		form.put("code", code);
		form.put("redirect_uri", callbackUrl);
		form.put("oauth_timestamp", System.currentTimeMillis());
		if (StrUtil.isNotEmpty(clientSecret)) form.put("client_secret", clientSecret);

		String stage = "token";
		String read;
		try {
			String accessToken;
			try (var response = HttpRequest.post(tokenUrl).form(form).setFollowRedirects(false).timeout(10000).execute()) {
				var token = response.isOk() ? JSON.readTree(response.body()).path("access_token") : null;
				if (token == null || !token.isTextual() || token.textValue().isEmpty()) {
					loginFailed(ctx, stage, null);
					return;
				}
				accessToken = token.textValue();
			}

			if (OutboundUrlGuard.check(userinfoUrl, OutboundUrlGuard.Parser.URL) != OutboundUrlGuard.Verdict.OK) {
				outputError(ctx, urlError("ssoStr.userinfoAddr"));
				return;
			}
			stage = "userinfo";
			String body;
			// Hutool GET form fields leave '+' literal, which form decoders read as a space.
			String querySeparator = userinfoUrl.contains("?") ? "&" : "?";
			var userUrl = UrlBuilder.ofHttpWithoutEncode(userinfoUrl + querySeparator + "access_token=" + enc(accessToken));
			try (var response = HttpRequest.of(userUrl)
					.setFollowRedirects(false).timeout(10000).execute()) {
				if (!response.isOk()) {
					loginFailed(ctx, stage, null);
					return;
				}
				body = response.body();
			}

			stage = "jsonpath";
			Object user = JsonPath.read(body, jsonpath);
			if (!(user instanceof String name) || name.isEmpty()) {
				loginFailed(ctx, stage, null);
				return;
			}
			read = name;
		} catch (Exception e) {
			loginFailed(ctx, stage, e);
			return;
		}

		Admin admin = sqlHelper.findOneByQuery(new ConditionAndWrapper().eq(Admin::getName, read), Admin.class);
		if (admin == null || !read.equals(admin.getName())) {
			outputError(ctx, m.get("ssoStr.userNotExist"));
			return;
		}

		admin.setAutoKey(UUID.randomUUID().toString()); // 生成自动登录code
		sqlHelper.updateById(admin);

		Context.current().sessionSet("localType", "local");
		Context.current().sessionSet("isLogin", true);
		Context.current().sessionSet("admin", admin);
		Context.current().sessionRemove("imgCode"); // 立刻销毁验证码

		ctx.contentType("text/html;charset=utf-8");
		ctx.output(SSO_LANDING_HTML);
	}

	private void loginFailed(Context ctx, String stage, Exception e) {
		logger.warn("sso login failed at {}: {}", stage, e == null ? "bad-response" : e.getClass().getSimpleName());
		outputError(ctx, m.get("ssoStr.loginFailed"));
	}

	/**
	 * SSO 回呼後的跳轉頁：由本站頁面導向後台首頁。
	 * session cookie 是 SameSite=Strict，從 SSO 提供者轉址過來的整條 302 鏈都算跨站、不會帶 cookie，
	 * 直接 302 到首頁會被當成未登入。
	 */
	static final String SSO_LANDING_HTML = "<!DOCTYPE html><html><head><meta charset=\"utf-8\">"
			+ "<meta http-equiv=\"refresh\" content=\"0;url=/adminPage/monitor\"></head>"
			+ "<body><script>location.replace('/adminPage/monitor')</script>"
			+ "<a href=\"/adminPage/monitor\">/adminPage/monitor</a></body></html>";
}
