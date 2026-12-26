package com.cym.controller.adminPage;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.TreeMap;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.config.AppFilter;
import com.cym.config.VersionConfig;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.RemoteCodeStore;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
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

/**
 * 登录页
 * 
 * @author Administrator
 *
 */
@Mapping("/adminPage/login")
@Controller
public class LoginController extends BaseController {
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

	@Mapping("login")
	public JsonResult submitLogin(String name, String pass, String code, String authCode) {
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
		if (!code.equals(captcha)) {
			Context.current().sessionRemove("captcha"); // 销毁验证码
			return renderError(m.get("loginStr.backError1")); // 验证码不正确
		}
		Context.current().sessionRemove("captcha"); // 销毁验证码

		// 用户名密码
		Admin admin = adminService.login(name, pass);
		if (admin == null) {
			return renderError(m.get("loginStr.backError2")); // 用户名密码错误
		}

		// 两步验证
		if (admin.getAuth() && !authUtils.testKey(admin.getKey(), authCode)) {
			return renderError(m.get("loginStr.backError6")); // 身份码不正确
		}

		// 登录成功
		admin.setAutoKey(UUID.randomUUID().toString()); // 生成自动登录code
		sqlHelper.updateById(admin);

		Context.current().sessionSet("localType", "local");
		Context.current().sessionSet("isLogin", true);
		Context.current().sessionSet("admin", admin);
		Context.current().sessionRemove("imgCode"); // 立刻销毁验证码

		// 只回傳前端需要的自動登入 key，不回傳密碼雜湊、TOTP 密鑰與 API token
		Map<String, Object> map = new HashMap<>();
		map.put("autoKey", admin.getAutoKey());
		return renderSuccess(map);
	}

	@Mapping("autoLogin")
	public JsonResult autoLogin(String autoKey) {

		// 用户名密码
		Admin admin = adminService.getByAutoKey(autoKey);
		if (admin != null) {
			// 登录成功
			Context.current().sessionSet("localType", "local");
			Context.current().sessionSet("isLogin", true);
			Context.current().sessionSet("admin", admin);
			Context.current().sessionRemove("imgCode"); // 立刻销毁验证码

			return renderSuccess();
		} else {
			return renderError();
		}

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

		Admin admin = adminService.login(name, pass);
		if (admin == null) {
			destroyCaptcha(isRemote, scoped ? codeId : null);
			return renderError(m.get("loginStr.backError2")); // 用户名密码错误
		}

		// 验证码保留给接着的 login／getCredit 使用；只回传是否开启两步验证
		Map<String, Object> map = new HashMap<>();
		map.put("auth", Boolean.TRUE.equals(admin.getAuth()));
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

		// 用户名密码
		Admin admin = adminService.login(name, pass);
		if (admin == null) {
			if (!scoped) {
				settingService.remove("remoteCode");
			}
			return renderError(m.get("loginStr.backError2")); // 用户名密码错误
		}

		if (admin.getAuth() && !authUtils.testKey(admin.getKey(), auth)) {
			if (!scoped) {
				settingService.remove("remoteCode");
			}
			return renderError(m.get("loginStr.backError6")); // 身份码不正确
		}

		if (!scoped) {
			settingService.remove("remoteCode");
		}

		Map<String, String> map = new HashMap<String, String>();
		map.put("creditKey", creditService.make(admin.getId()));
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
	public JsonResult addAdmin(String name, String pass) {

		Long adminCount = sqlHelper.findAllCount(Admin.class);
		if (adminCount > 0) {
			return renderError(m.get("loginStr.backError4"));
		}

		if (!(PwdCheckUtil.checkContainUpperCase(pass) && PwdCheckUtil.checkContainLowerCase(pass) && PwdCheckUtil.checkContainDigit(pass) && PwdCheckUtil.checkPasswordLength(pass, "8", "100"))) {
			return renderError(m.get("loginStr.tips"));
		}

		Admin admin = new Admin();
		admin.setName(name);
		admin.setPass(EncodePassUtils.encode(pass));
		admin.setAuth(false);
		admin.setType(0);

		sqlHelper.insert(admin);

		return renderSuccess();
	}

	@Inject("${project.testCaptcha:}")
	private String testCaptcha;

	@Mapping("/getCode")
	public void getCode() throws Exception {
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
