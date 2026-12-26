package com.cym.controller.adminPage;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.LongSupplier;
import java.util.stream.Stream;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ModelAndView;
import org.noear.solon.server.handle.SessionProps;

import com.cym.config.AppFilter;
import com.cym.config.VersionConfig;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.LoginAttemptLimiter;
import com.cym.service.RemoteCodeStore;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.service.TotpReplayGuard;
import com.cym.utils.AuthUtils;
import com.cym.utils.BaseController;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.JsonResult;
import com.cym.utils.PwdCheckUtil;
import com.cym.utils.SystemTool;
import com.wf.captcha.SpecCaptcha;
import com.wf.captcha.base.Captcha;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.lang.UUID;
import cn.hutool.core.util.StrUtil;
import io.undertow.server.HttpServerExchange;
import io.undertow.server.handlers.Cookie;
import io.undertow.servlet.spec.HttpServletRequestImpl;

/**
 * 登录页
 * 
 * @author Administrator
 *
 */
@Mapping("/adminPage/login")
@Controller
public class LoginController extends BaseController {
	/** 記住我的期限：距最後核發或使用 7 天（含） */
	private static final long AUTO_KEY_MAX_AGE = 604_800_000L;

	/** 目前時間（毫秒）；測試會換掉 */
	private LongSupplier clock = System::currentTimeMillis;

	final LoginAttemptLimiter attempts = new LoginAttemptLimiter(() -> clock.getAsLong());
	final TotpReplayGuard totpGuard = new TotpReplayGuard();

	/** 分段鎖，數量固定才不會被大量不同名稱撐大 */
	private final Object[] loginLocks = Stream.generate(Object::new).limit(64).toArray();

	/** 帳密檢查的結果：通過時 error 為 null，沒過時 admin 為 null */
	private record LoginCheck(Admin admin, String error) {
	}

	@Inject
	AdminService adminService;
	@Inject
	CreditService creditService;
	@Inject
	VersionConfig versionConfig;
	@Inject
	AuthUtils authUtils;
	@Inject
	SettingService settingService;
	@Inject
	RemoteCodeStore remoteCodeStore;

	@Mapping("")
	public ModelAndView admin(ModelAndView modelAndView, String legacy) {
		// 切換語言要帶 token，還沒登入（含初始化）時由這一頁發
		AppFilter.ensureCsrfToken(Context.current());
		// 預設回 Vue 版，內容由 /adminPage/login/pageData 提供；?legacy=1 回舊版 Freemarker 頁
		if (!"1".equals(legacy)) {
			modelAndView.view("/adminPage/login/spa.html");
			return modelAndView;
		}
		modelAndView.put("adminCount", sqlHelper.findAllCount(Admin.class));
		modelAndView.view("/adminPage/login/index.html");
		return modelAndView;
	}

	/** 登入頁要的公開資料，未登入可讀：不放版號與節點資訊 */
	@Mapping("pageData")
	public JsonResult pageData() {
		AppFilter.ensureCsrfToken(Context.current());
		String lang = I18nController.resolveLang(settingService.get("lang"));
		return renderSuccess(Map.of(
				"initialized", sqlHelper.findAllCount(Admin.class) > 0,
				"lang", lang,
				"ssoConfigured", SSOController.configured(settingService),
				"messages", loginMessages(lang)));
	}

	/** 登入頁用得到的字典：只取四個前綴，不把整份後台文案給未登入的人 */
	private Map<String, String> loginMessages(String lang) {
		Properties properties = switch (lang) {
		case "en_US" -> m.getPropertiesEN();
		case "zh_TW" -> m.getPropertiesTW();
		default -> m.getProperties();
		};
		Map<String, String> messages = new TreeMap<>();
		for (String key : properties.stringPropertyNames()) {
			if (StrUtil.startWithAny(key, "loginStr.", "commonStr.", "spaStr.", "shellStr.")) {
				messages.put(key, properties.getProperty(key));
			}
		}
		return messages;
	}

	private static boolean isLoggedIn() {
		return Boolean.TRUE.equals(Context.current().session("isLogin"));
	}

	@Mapping("loginOut")
	public void loginOut(Context ctx) {
		Admin sessionAdmin = (Admin) ctx.session("admin");
		if (sessionAdmin != null) {
			// 将自动登录key设为空
			Admin admin = sqlHelper.findById(sessionAdmin.getId(), Admin.class);
			if (admin != null) {
				admin.setAutoKey(null);
				admin.setAutoKeyTime(null);
				sqlHelper.updateAllColumnById(admin);
			}
			ctx.sessionClear();
		}
		ctx.redirect("/adminPage/login");
	}

	@Mapping("noServer")
	public ModelAndView noServer(ModelAndView modelAndView, String legacy) {
		if (!isLoggedIn()) {
			Context.current().redirect("/adminPage/login");
			return null;
		}
		modelAndView.view("1".equals(legacy) ? "/adminPage/login/noServer.html" : "/adminPage/login/noServerSpa.html");
		return modelAndView;
	}

	/**
	 * 判断参数长度是否大于1000
	 * 
	 * @param param
	 * @return
	 */
	private boolean testLenth(String param) {
		if (StrUtil.isNotEmpty(param) && param.length() > 1000) {
			return true;
		}
		return false;
	}

	/** 登入成功後開新的 session：清掉舊識別碼的資料、換識別碼與 CSRF token，再寫入登入資訊；順序不能換 */
	static void startSession(Context ctx, Admin admin) {
		// Solon 換識別碼時不會清掉舊識別碼的資料，先清空，舊識別碼才真的失效
		ctx.sessionClear();
		ctx.sessionState().sessionChangeId();
		AppFilter.renewCsrfToken(ctx);
		ctx.sessionSet("localType", "local");
		ctx.sessionSet("isLogin", true);
		ctx.sessionSet("admin", admin);
	}

	/**
	 * 不重發請求帶來的 session 識別碼。Solon 在 handler 之前就把它放進每個回應；舊登入頁同時送 autoLogin、getCode、getLocalType，
	 * 後兩個較晚回來時會把剛換掉的識別碼蓋回去，使用者又變成未登入。第一次進來由 Solon 新發的識別碼照舊送出。
	 */
	private static void keepSessionCookie(Context ctx) {
		if (!(ctx.request() instanceof HttpServletRequestImpl request)) {
			return;
		}
		HttpServerExchange exchange = request.getExchange();
		// 要看原始請求：Solon 新發識別碼時會一併改寫 ctx.cookie 的值
		Cookie sent = exchange.getRequestCookie(SessionProps.session_cookieName);
		Cookie resent = exchange.getResponseCookies().get(SessionProps.session_cookieName);
		if (sent != null && resent != null && sent.getValue().equals(resent.getValue())) {
			exchange.getResponseCookies().remove(SessionProps.session_cookieName);
		}
	}

	/** 自動登入 key 還在期限內；沒有時間紀錄視為過期 */
	private static boolean autoKeyValid(Admin admin, long now) {
		return StrUtil.isNotBlank(admin.getAutoKey()) && admin.getAutoKeyTime() != null
				&& now - admin.getAutoKeyTime() <= AUTO_KEY_MAX_AGE;
	}

	/**
	 * 驗證碼通過後的檢查：鎖定、密碼、兩步驗證碼，失敗計數。getAuth 只問要不要兩步驗證，checkTotp 為 false 時不驗也不歸零。
	 * 同一名稱要排隊：密碼比對很慢，並行請求若都先看到「未鎖」，一次就能試超過上限的密碼。
	 */
	private LoginCheck checkLogin(String name, String pass, String authCode, boolean checkTotp) {
		int hash = name == null ? 0 : name.strip().toLowerCase(Locale.ROOT).hashCode();
		synchronized (loginLocks[Math.floorMod(hash, loginLocks.length)]) {
			long minutes = attempts.lockedMinutesLeft(name);
			if (minutes > 0) {
				return new LoginCheck(null, m.get("loginStr.locked").replace("{0}", String.valueOf(minutes)));
			}

			String accountId = adminService.findIdByName(name);
			// 帳號鎖定時也先比對密碼，回應時間才和密碼錯相近
			Admin admin = adminService.login(name, pass);
			boolean accountLocked = attempts.accountLocked(accountId);
			if (admin == null || accountLocked) {
				attempts.recordFailure(accountId, name, Context.current().realIp());
				return new LoginCheck(null, m.get("loginStr.backError2")); // 用户名密码错误
			}

			if (checkTotp) {
				if (Boolean.TRUE.equals(admin.getAuth()) && !acceptTotp(admin, authCode)) {
					attempts.recordFailure(accountId, name, Context.current().realIp());
					return new LoginCheck(null, m.get("loginStr.backError6")); // 身份码不正确
				}
				attempts.reset(accountId, name);
			}
			return new LoginCheck(admin, null);
		}
	}

	/** 兩步驗證碼正確，而且這個帳號沒用過同一或更晚時間窗的碼 */
	private boolean acceptTotp(Admin admin, String authCode) {
		Long window = authUtils.matchedWindow(admin.getKey(), authCode, clock.getAsLong());
		return window != null && totpGuard.accept(admin.getId(), window);
	}

	@Mapping("login")
	public JsonResult submitLogin(String name, String pass, String code, String authCode, String remember) {
		if (testLenth(name) || testLenth(pass) || testLenth(code) || testLenth(authCode)) {
			return renderError(m.get("loginStr.backError7"));
		}

		// 解码
		if (StrUtil.isNotEmpty(name)) {
			name = Base64.decodeStr(Base64.decodeStr(name));
		}
		if (StrUtil.isNotEmpty(pass)) {
			pass = Base64.decodeStr(Base64.decodeStr(pass));
		}
		if (StrUtil.isNotEmpty(code)) {
			code = Base64.decodeStr(Base64.decodeStr(code));
		}
		if (StrUtil.isNotEmpty(authCode)) {
			authCode = Base64.decodeStr(Base64.decodeStr(authCode));
		}

		// 验证码
		String captcha = (String) Context.current().session("captcha");
		if (code == null || !code.equals(captcha)) {
			Context.current().sessionRemove("captcha"); // 销毁验证码
			return renderError(m.get("loginStr.backError1")); // 验证码不正确
		}
		Context.current().sessionRemove("captcha"); // 销毁验证码

		// 锁定、用户名密码、两步验证
		LoginCheck check = checkLogin(name, pass, authCode, true);
		if (check.error() != null) {
			return renderError(check.error());
		}
		Admin admin = check.admin();

		// 登录成功；只回傳前端需要的自動登入 key，不回傳密碼雜湊、TOTP 密鑰與 API token
		Map<String, Object> map = new HashMap<>();
		if ("1".equals(remember)) {
			long now = clock.getAsLong();
			// 期限內沿用同一把，其他裝置的記住我才不會失效
			if (!autoKeyValid(admin, now)) {
				admin.setAutoKey(UUID.randomUUID().toString()); // 生成自动登录code
			}
			admin.setAutoKeyTime(now);
			sqlHelper.updateById(admin);
			map.put("autoKey", admin.getAutoKey());
		}

		startSession(Context.current(), admin);
		return renderSuccess(map);
	}

	@Mapping("autoLogin")
	public JsonResult autoLogin(String autoKey) {
		// 登出後的帳號 autoKey 是空的，空白不查 DB
		if (StrUtil.isBlank(autoKey)) {
			return renderError();
		}

		long now = clock.getAsLong();
		Admin admin = adminService.getByAutoKey(autoKey);
		if (admin == null || !autoKeyValid(admin, now)) {
			return renderError();
		}

		// 登录成功
		admin.setAutoKeyTime(now);
		sqlHelper.updateById(admin);
		startSession(Context.current(), admin);
		return renderSuccess();
	}

	public JsonResult getAuth(String name, String pass, String code, Integer remote) {
		return getAuth(name, pass, code, remote, null);
	}

	@Mapping("getAuth")
	public JsonResult getAuth(String name, String pass, String code, Integer remote, String codeId) {
		boolean isRemote = remote != null;
		boolean scoped = isRemote && RemoteCodeStore.isValidId(codeId);
		if (testLenth(name) || testLenth(pass) || testLenth(code)) {
			if (scoped) {
				remoteCodeStore.remove(codeId);
			}
			return renderError(m.get("loginStr.backError7"));
		}

		// 解码
		if (StrUtil.isNotEmpty(name)) {
			name = Base64.decodeStr(Base64.decodeStr(name));
		}
		if (StrUtil.isNotEmpty(pass)) {
			pass = Base64.decodeStr(Base64.decodeStr(pass));
		}
		if (StrUtil.isNotEmpty(code)) {
			code = Base64.decodeStr(Base64.decodeStr(code));
		}

		// 验证码：远程节点呼叫比对 getRemoteCode 产生的远程验证码，否则比对 session 验证码
		String captcha;
		if (scoped) {
			captcha = remoteCodeStore.get(codeId);
		} else {
			captcha = isRemote ? settingService.get("remoteCode") : (String) Context.current().session("captcha");
		}
		boolean captchaOk = isRemote ? StrUtil.isNotEmpty(captcha) && captcha.equalsIgnoreCase(code) : StrUtil.isNotEmpty(code) && code.equals(captcha);
		if (!captchaOk) {
			destroyCaptcha(isRemote, scoped ? codeId : null);
			return renderError(m.get("loginStr.backError1")); // 验证码不正确
		}

		LoginCheck check = checkLogin(name, pass, null, false);
		if (check.error() != null) {
			destroyCaptcha(isRemote, scoped ? codeId : null);
			return renderError(check.error());
		}

		// 验证码保留给接着的 login／getCredit 使用；只回传是否开启两步验证
		Map<String, Object> map = new HashMap<>();
		map.put("auth", Boolean.TRUE.equals(check.admin().getAuth()));
		return renderSuccess(map);
	}

	private void destroyCaptcha(boolean isRemote, String codeId) {
		if (codeId != null) {
			remoteCodeStore.remove(codeId);
		} else if (isRemote) {
			settingService.remove("remoteCode");
		} else {
			Context.current().sessionRemove("captcha");
		}
	}

	public JsonResult getCredit(String name, String pass, String code, String auth) {
		return getCredit(name, pass, code, auth, null);
	}

	@Mapping("getCredit")
	public JsonResult getCredit(String name, String pass, String code, String auth, String codeId) {
		boolean scoped = RemoteCodeStore.isValidId(codeId);
		String imgCode = scoped ? remoteCodeStore.take(codeId) : null;
		if (testLenth(name) || testLenth(pass) || testLenth(code)) {
			return renderError(m.get("loginStr.backError7"));
		}

		// 解码
		if (StrUtil.isNotEmpty(name)) {
			name = Base64.decodeStr(Base64.decodeStr(name));
		}
		if (StrUtil.isNotEmpty(pass)) {
			pass = Base64.decodeStr(Base64.decodeStr(pass));
		}
		if (StrUtil.isNotEmpty(code)) {
			code = Base64.decodeStr(Base64.decodeStr(code));
		}

		// 远程验证码先于密码检查，任何失败都销毁验证码
		if (!scoped) {
			imgCode = settingService.get("remoteCode");
		}
		if (StrUtil.isEmpty(imgCode) || !imgCode.equalsIgnoreCase(code)) {
			if (!scoped) {
				settingService.remove("remoteCode");
			}
			return renderError(m.get("loginStr.backError1")); // 验证码不正确
		}

		// 锁定、用户名密码、两步验证
		LoginCheck check = checkLogin(name, pass, auth, true);
		if (!scoped) {
			settingService.remove("remoteCode");
		}
		if (check.error() != null) {
			return renderError(check.error());
		}

		Map<String, String> map = new HashMap<String, String>();
		map.put("creditKey", creditService.make(check.admin().getId()));
		map.put("system", SystemTool.getSystem());
		return renderSuccess(map);

	}

	/** 節點以有效的 creditKey 換一把新的；免登入，端點自己驗 key。key 只收 POST 內容，不收網址（會留在存取紀錄） */
	@Mapping("renewCredit")
	public JsonResult renewCredit(String creditKey) {
		Context ctx = Context.current();
		String newKey = null;
		if ("POST".equals(ctx.method()) && !queryHasCreditKey(ctx.queryString())) {
			newKey = creditService.renew(creditKey);
		}
		if (newKey == null) {
			return renderError(m.get("loginStr.creditInvalid"));
		}
		return renderSuccess(Map.of("creditKey", newKey));
	}

	/** 原始查詢字串裡有沒有名稱解碼後等於 creditKey 的參數（有沒有值都算） */
	static boolean queryHasCreditKey(String rawQuery) {
		if (StrUtil.isEmpty(rawQuery)) {
			return false;
		}
		for (String pair : rawQuery.split("&")) {
			try {
				if ("creditKey".equals(URLDecoder.decode(pair.split("=", 2)[0], StandardCharsets.UTF_8))) {
					return true;
				}
			} catch (IllegalArgumentException e) {
				// % 序列解不開的名稱不會是 creditKey，繼續看其他參數
			}
		}
		return false;
	}

	@Mapping("getLocalType")
	public JsonResult getLocalType() {
		keepSessionCookie(Context.current());
		if (!isLoggedIn()) {
			return renderError();
		}
		String localType = (String) Context.current().session("localType");
		if (StrUtil.isNotEmpty(localType)) {
			if ("local".equals(localType)) {
				return renderSuccess(m.get("remoteStr.local"));
			} else {
				Remote remote = (Remote) Context.current().session("remote");
				if (StrUtil.isNotEmpty(remote.getDescr())) {
					return renderSuccess(remote.getDescr());
				}

				return renderSuccess(remote.getIp() + ":" + remote.getPort());
			}
		}

		return renderSuccess("");
	}

	@Mapping("addAdmin")
	public JsonResult addAdmin(String name, String pass, String code) {
		String captcha = (String) Context.current().session("captcha");
		Context.current().sessionRemove("captcha"); // 不論對錯都銷毀
		if (code == null || !code.equals(captcha)) {
			return renderError(m.get("loginStr.backError1")); // 验证码不正确
		}

		// 筆數要在鎖內查，同時送出的請求才不會都看到 0 筆而各建一個超管
		synchronized (adminService) {
			if (sqlHelper.findAllCount(Admin.class) > 0) {
				return renderError(m.get("loginStr.backError4"));
			}

			String adminName = AdminService.normalizeAdminName(name);
			if (adminName == null) {
				return renderError(m.get("adminStr.nameInvalid"));
			}

			if (!(PwdCheckUtil.checkContainUpperCase(pass) && PwdCheckUtil.checkContainLowerCase(pass) && PwdCheckUtil.checkContainDigit(pass) && PwdCheckUtil.checkPasswordLength(pass, "8", "100"))) {
				return renderError(m.get("loginStr.tips"));
			}

			Admin admin = new Admin();
			admin.setName(adminName);
			admin.setPass(EncodePassUtils.encode(pass));
			admin.setAuth(false);
			admin.setType(0);

			sqlHelper.insert(admin);
		}

		return renderSuccess();
	}

	@Inject("${project.testCaptcha:}")
	private String testCaptcha;

	@Mapping("/getCode")
	public void getCode() throws Exception {
		keepSessionCookie(Context.current());
		Context.current().headerAdd("Pragma", "No-cache");
		Context.current().headerAdd("Cache-Control", "no-cache");
		Context.current().headerAdd("Expires", "0");
		Context.current().contentType("image/gif");

		SpecCaptcha specCaptcha = new SpecCaptcha(100, 40, 4);
		specCaptcha.setCharType(Captcha.TYPE_ONLY_NUMBER);

		// 測試模式：使用固定驗證碼（僅在啟動參數指定 --project.testCaptcha=xxxx 時生效）
		if (cn.hutool.core.util.StrUtil.isNotEmpty(testCaptcha)) {
			Context.current().sessionSet("captcha", testCaptcha);
		} else {
			Context.current().sessionSet("captcha", specCaptcha.text().toLowerCase());
		}
		specCaptcha.out(Context.current().outputStream());
	}

	@Mapping("/getRemoteCode")
	public void getRemoteCode() throws Exception {
		Context.current().headerAdd("Pragma", "No-cache");
		Context.current().headerAdd("Cache-Control", "no-cache");
		Context.current().headerAdd("Expires", "0");
		Context.current().contentType("image/gif");

		SpecCaptcha specCaptcha = new SpecCaptcha(100, 40, 4);
		specCaptcha.setCharType(Captcha.TYPE_ONLY_NUMBER);
		// 測試模式：使用固定驗證碼（僅在啟動參數指定 --project.testCaptcha=xxxx 時生效）
		String answer = StrUtil.isNotEmpty(testCaptcha) ? testCaptcha : specCaptcha.text();
		String codeId = Context.current().param("codeId");
		if (RemoteCodeStore.isValidId(codeId)) {
			remoteCodeStore.put(codeId, answer);
		} else {
			settingService.set("remoteCode", answer);
		}
		specCaptcha.out(Context.current().outputStream());
	}

	@Mapping("/changeLang")
	public JsonResult changeLang(String lang) {
		// 只有初始化时 或 超管允许修改
		if (sqlHelper.findAllCount(Admin.class) > 0
				&& !(isLoggedIn() && RemoteService.isSuperAdmin((Admin) Context.current().session("admin")))) {
			return renderError(m.get("loginStr.notPermission"));
		}
		if (lang == null || !Set.of("zh", "", "en_US", "zh_TW").contains(lang)) {
			return renderSuccess();
		}
		if (lang.equals("zh")) {
			lang = "";
		}
		settingService.set("lang", lang);
		return renderSuccess();
	}

}
